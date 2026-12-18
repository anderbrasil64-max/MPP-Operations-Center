-- Tout est exécuté sur la copie jetable du schéma après la bascule 06.
\set ON_ERROR_STOP on
set client_min_messages = warning;
set statement_timeout = '30s';
begin;
do $test$
declare
  cible regclass;
  col text;
  requete text;
  role_web text;
  compte int:=0;
  ref uuid;
  resultat jsonb;
  code_j text:=encode(extensions.gen_random_bytes(18),'hex');
  code_a text:=encode(extensions.gen_random_bytes(18),'hex');
  sess_j text;
  sess_a text;
  sessions_avant bigint;
  compet bigint;
  fragments jsonb:=jsonb_build_array(jsonb_build_object('sequence',0,'contenu','Essai isolé','mentionsAutorisees','[]'::jsonb));
  payload jsonb;
begin
  foreach role_web in array array['anon','authenticated','service_role'] loop
    if has_schema_privilege(role_web,'mpp_maintenance','usage') or
       has_schema_privilege(role_web,'mpp_maintenance','create') or
       exists(select 1 from pg_proc where pronamespace='mpp_maintenance'::regnamespace
              and has_function_privilege(role_web,oid,'execute')) or
       exists(select 1 from pg_class where relnamespace='mpp_maintenance'::regnamespace and relkind='r'
         and (not relrowsecurity or has_table_privilege(role_web,oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))) then
      raise exception 'Droits de maintenance inattendus pour %',role_web;
    end if;
    begin
      execute format('set local role %I',role_web);
      perform mpp_maintenance.piloter('ouvrir');
      raise exception 'Ouverture indue';
    exception when insufficient_privilege then null;
    end;
  end loop;
  begin
    perform mpp_maintenance.autoriser_intervention(true);
    raise exception 'Intervention hors fermeture';
  exception when sqlstate 'P6206' then null;
  end;
  -- Sessions éphémères produites en mémoire, jamais écrites dans les journaux.
  insert into public.joueurs(pseudo,roles,statut,code_acces_hash,mot_de_passe_hash)
    values ('Pilote_Verrou','Officier','Actif',app_private.credential_hash(code_j),app_private.credential_hash(code_a));
  insert into public.competitions(nom,statut,cree_par,roles_autorises)
    values ('Saison fictive','Ouverte','Fixture','Officier') returning id into compet;
  insert into public.dates_competition(competition_id,date_competition,horaires)
    values(compet,current_date+1,'21:00');
  sess_j:=public.ouvrir_session_joueur_site('Pilote_Verrou',code_j)->>'sessionToken';
  sess_a:=public.ouvrir_session_admin_site(sess_j,code_a)->>'sessionToken';
  if sess_a is null or sess_j is null then raise exception 'Sessions de référence absentes'; end if;
  payload:=jsonb_build_object('idCompetition',compet,'presences',jsonb_build_array(
    jsonb_build_object('dateCompetition',(current_date+1)::text,'statut','Présent')));
  resultat:=public.api_joueur_site(sess_j,'sauvegarder_presences',payload);
  if resultat->>'succes' is distinct from 'true' then raise exception 'Échec témoin avant fermeture'; end if;

  perform mpp_maintenance.piloter('fermer');
  perform mpp_maintenance.piloter('fermer');
  if exists(select from cron.job where active) then raise exception 'Planificateur actif'; end if;
  begin
    perform mpp_maintenance.autoriser_intervention(true);
    raise exception 'Fermeture non validée admise';
  exception when sqlstate 'P6206' then null;
  end;

  foreach cible in array mpp_maintenance.cibles() loop
    select attname into strict col from pg_attribute
    where attrelid=cible and attnum>0 and not attisdropped and attgenerated='' and attidentity=''
    order by attnum limit 1;
    foreach requete in array array[
      format('insert into %s default values',cible),
      format('update %s set %I=%I where false',cible,col,col),
      format('delete from %s where false',cible),
      format('truncate table %s cascade',cible)
    ] loop
      begin
        execute requete;
        raise exception 'Écriture non bloquée sur %',cible;
      exception when sqlstate 'PT503' then
        if sqlerrm<>'MAINTENANCE' then raise; end if;
        compte:=compte+1;
      end;
    end loop;
  end loop;
  if compte<>52 then raise exception 'Couverture incomplète'; end if;
  -- Exercer les points d'entrée réellement utilisés par le site et le bot.
  select count(*) into sessions_avant from app_private.sessions;
  begin
    -- Cette RPC convertit les exceptions en refus JSON pour ne pas divulguer la cause.
    resultat:=public.ouvrir_session_joueur_site('Pilote_Verrou',code_j);
    if resultat->>'succes' is distinct from 'false' or resultat ? 'sessionToken'
       or resultat->>'message' is distinct from 'Identification indisponible.' then
      raise exception 'Connexion non bloquée';
    end if;
  exception when sqlstate 'PT503' then null;
  end;
  if (select count(*) from app_private.sessions)<>sessions_avant
     then raise exception 'Nouvelle session malgré la fermeture'; end if;
  begin
    resultat:=public.api_joueur_site(sess_j,'sauvegarder_presences',
      jsonb_set(payload,'{presences,0,statut}',to_jsonb('Absent'::text)));
    if resultat->>'succes' is distinct from 'false' or resultat->>'message' is distinct from 'Action joueur indisponible.'
    then raise exception 'Session joueur non bloquée'; end if;
  exception when sqlstate 'PT503' then null;
  end;
  begin
    resultat:=public.api_admin_site(sess_a,'ajouter_date',jsonb_build_object(
      'operationId',extensions.gen_random_uuid(),'idCompetition',compet,'dateCompetition',current_date+2,'horaires','21:00'));
    if resultat->>'succes' is distinct from 'false' or resultat->>'message' is distinct from 'Action officier indisponible.'
    then raise exception 'Session officier non bloquée'; end if;
  exception when sqlstate 'PT503' then null;
  end;
  begin
    perform public.edge_creer_code_liaison_site(sess_j,encode(extensions.gen_random_bytes(32),'hex'),now()+interval '10 minutes');
    raise exception 'Liaison non bloquée';
  exception when sqlstate 'PT503' then null;
  end;
  begin
    perform public.reserver_envoi_discord_site('test_reservation',compet,current_date+1,'17:00'::time,
          fragments,app_private.discord_snapshot_hash(fragments),jsonb_array_length(fragments),180);
    raise exception 'Réservation non bloquée';
  exception when sqlstate 'PT503' then null;
  end;
  if (select count(*) from public.presences where competition_id=compet and statut='Présent')<>1
     or (select count(*) from public.dates_competition where competition_id=compet)<>1
     or exists(select from public.rappels_presence_discord where competition_id=compet)
  then raise exception 'Effet secondaire pendant la fermeture'; end if;

  ref:=mpp_maintenance.piloter('debut_maj');
  begin
    perform mpp_maintenance.piloter('debut_maj');
    raise exception 'Deux mises à jour concurrentes acceptées';
  exception when sqlstate 'P6205' then null;
  end;
  begin
    perform mpp_maintenance.piloter('fin_maj_validee',extensions.gen_random_uuid());
    raise exception 'Mauvaise référence acceptée';
  exception when sqlstate 'P6205' then null;
  end;
  perform mpp_maintenance.piloter('fin_maj_validee',ref);
  if not (select manuelle from mpp_maintenance.etat) or exists(select from cron.job where active)
  then raise exception 'La maintenance manuelle a été perdue'; end if;
  ref:=mpp_maintenance.piloter('debut_maj');
  perform mpp_maintenance.piloter('ouvrir');
  if (select operation from mpp_maintenance.etat) is distinct from ref or exists(select from cron.job where active)
  then raise exception 'La maintenance automatique a été perdue'; end if;
  begin
    update cron.job set schedule='0 12 * * *' where jobid=1;
    perform mpp_maintenance.piloter('fin_maj_validee',ref);
    raise exception 'Dérive Cron non détectée';
  exception when sqlstate 'P6203' then null;
  end;
  perform mpp_maintenance.piloter('fin_maj_validee',ref);
  if (select array_agg(jobid order by jobid) from cron.job where active) is distinct from array[1,2,4]::bigint[]
  then raise exception 'Mauvais état des tâches restaurées'; end if;
  begin
    perform mpp_maintenance.piloter('fin_maj_validee',ref);
    raise exception 'Référence déjà consommée';
  exception when sqlstate 'P6205' then null;
  end;
  begin
    delete from mpp_maintenance.etat;
    delete from public.competitions where false;
    raise exception 'Écriture acceptée malgré état absent';
  exception when sqlstate 'PT503' then null;
  end;
  begin
    alter table public.joueurs disable trigger mpp_garde_maintenance;
    perform mpp_maintenance.integrite();
    raise exception 'Déclencheur désactivé non détecté';
  exception when sqlstate 'P6201' then null;
  end;
  begin
    create table public.fixture_nouvelle_table(id int);
    perform mpp_maintenance.integrite();
    raise exception 'Nouvelle table non détectée';
  exception when sqlstate 'P6201' then null;
  end;
  resultat:=public.api_joueur_site(sess_j,'sauvegarder_presences',
    jsonb_set(payload,'{presences,0,statut}',to_jsonb('Absent'::text)));
  if resultat->>'succes' is distinct from 'true' or
     not exists(select from public.presences where competition_id=compet and statut='Absent')
  then raise exception 'Écriture témoin impossible après réouverture'; end if;
  -- Le même lot doit être recevable une fois le verrou levé. Le rollback
  -- efface cette réservation fictive, aucun service externe n'est lancé.
  resultat:=public.reserver_envoi_discord_site('test_reservation',compet,current_date+1,'17:00'::time,
            fragments,app_private.discord_snapshot_hash(fragments),jsonb_array_length(fragments),180);
  if resultat->>'etat' is distinct from 'claimed' then
    raise exception 'Réservation témoin impossible après réouverture';
  end if;
end;
$test$;
rollback;
\echo MPP-62 PASS: 52 DML/TRUNCATE, 3 ACL, 5 RPC, double fermeture, restauration Cron et refus sur derive.
