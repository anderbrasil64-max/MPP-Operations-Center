-- Répétition sur la seule base jetable du runner, après le test de concurrence.
-- La transaction est toujours annulée. Ne jamais utiliser ce test comme migration.
\set ON_ERROR_STOP on
begin;
set local statement_timeout = '15s';
set local lock_timeout = '2s';
set local search_path = pg_catalog, pg_temp;

do $isolation$
begin
  if current_database() !~ '^mpp_maintenance_[0-9]+_[0-9a-f]{10}$'
     or session_user <> 'postgres' or current_user <> session_user
     or to_regnamespace('supabase_migrations') is not null
     or exists (select from pg_extension where extname in ('pg_cron','pg_net'))
     or (select array_agg(jobname order by jobid) from cron.job)
          is distinct from array['mpp-a','mpp-b','mpp-c','mpp-d']::text[]
     or exists (select from cron.job where active is distinct from false
                  or command is distinct from 'select 1' or database<>current_database())
     or not exists (select from mpp_maintenance.etat
                     where manuelle and operation is null and intervention is null)
     or not exists (select from app_private.release_state
                     where release_name='alpha_0_13_0' and phase=6)
     or not exists (select from public.joueurs where pseudo='Fixture Player')
     or not exists (select from public.journal_activite where action='Avant fermeture')
  then raise exception 'Exercice limité au scénario local de maintenance'; end if;
  perform mpp_maintenance.integrite();
  perform mpp_maintenance.verifier_pause();
  perform mpp_maintenance.verifier_arret_cron();
end;
$isolation$;

-- Pas de services externes dans ce scénario. Toute autorisation expire au rollback.
select mpp_maintenance.autoriser_intervention(true);

-- Chaque table cible doit contenir au moins une ligne avant la répétition.
do $donnees$
declare
  joueur bigint;
  session_test uuid;
begin
  select id into strict joueur from public.joueurs where pseudo='Fixture Player';
  insert into app_private.sessions
    (token_hash,joueur_id,niveau,auth_version,expire_a,inactivite_expire_a)
    values (extensions.gen_random_bytes(32),joueur,'joueur',1,now()+interval '2 hours',
            now()+interval '1 hour') returning id into session_test;
  insert into app_private.auth_attempts(categorie,identifiant_hash,echecs)
    values ('fixture',extensions.gen_random_bytes(32),1);
  insert into app_private.security_events(id,joueur_id,categorie,resultat)
    values (-610,joueur,'fixture','succes');
  insert into app_private.admin_operations(operation_id,joueur_id,session_id,action,request_digest)
    values (gen_random_uuid(),joueur,session_test,'ajouter_date',extensions.gen_random_bytes(32));
  insert into app_private.rappel_fragments(rappel_id,sequence,execution_id,contenu,contenu_hash)
    select id,610,gen_random_uuid(),'Essai isolé',extensions.gen_random_bytes(32)
    from public.rappels_presence_discord order by id limit 1;
  insert into public.discord_link_requests(joueur_id,pseudo,expires_at)
    values (joueur,'Fixture Player',now()+interval '1 hour');
end;
$donnees$;

-- Empreintes internes uniquement. Les lignes ne sont jamais affichées.
create function pg_temp.bilan_repetition() returns jsonb
language plpgsql security invoker set search_path = ''
as $bilan$
declare
  objet regclass;
  contenu jsonb;
  bilan jsonb := '{}'::jsonb;
begin
  foreach objet in array mpp_maintenance.cibles() || array[
    'mpp_maintenance.etat','mpp_maintenance.planification','cron.job'
  ]::regclass[] loop
    execute format(
      'select jsonb_build_array(count(*),sha256(convert_to(
        coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text collate "C"),''[]'')::text,''UTF8'')))
       from %s t',objet) into contenu;
    bilan := bilan || jsonb_build_object(objet::text,contenu);
  end loop;
  for objet in select c.oid::regclass from pg_class c
    where c.relkind='S' and c.relnamespace in ('public'::regnamespace,'app_private'::regnamespace)
  loop
    execute format('select jsonb_build_array(last_value,is_called) from %s',objet) into contenu;
    bilan := bilan || jsonb_build_object(objet::text,contenu);
  end loop;
  return bilan;
end;
$bilan$;

do $exercice$
declare
  avant jsonb := pg_temp.bilan_repetition();
  apres jsonb;
  cible regclass;
  sequence_test record;
  intact boolean;
  nb int := 0;
  ids int := 0;
begin
  if current_database() !~ '^mpp_maintenance_[0-9]+_[0-9a-f]{10}$'
     or to_regnamespace('supabase_migrations') is not null
     or exists(select from pg_extension where extname in ('pg_cron','pg_net'))
     or not exists(select from mpp_maintenance.etat where manuelle and operation is null
                   and intervention=pg_current_xact_id())
     or not exists(select from app_private.security_events where id=-610 and categorie='fixture')
  then raise exception 'Environnement de répétition non reconnu'; end if;
  foreach cible in array mpp_maintenance.cibles() loop
    if coalesce((avant->cible::text->>0)::int,0)<1 then
      raise exception 'Jeu synthétique insuffisant pour %',cible;
    end if;
  end loop;
  -- Sous-transaction forcée au retour arrière. RESTRICT refuse une dépendance imprévue.
  begin
    truncate table
      app_private.sessions, app_private.auth_attempts, app_private.security_events,
      app_private.admin_operations, app_private.rappel_fragments,
      public.discord_link_requests, public.rappels_presence_discord, public.presences,
      public.dates_competition, public.competitions, public.journal_activite, public.joueurs
      restart identity restrict;
    apres := pg_temp.bilan_repetition();
    foreach cible in array mpp_maintenance.cibles() loop
      if cible='app_private.release_state'::regclass then continue; end if;
      if (apres->cible::text->>0)::int is distinct from 0 then
        raise exception 'Table non vide dans la simulation';
      end if;
      nb:=nb+1;
    end loop;
    foreach cible in array array['app_private.release_state','mpp_maintenance.etat',
      'mpp_maintenance.planification','cron.job']::regclass[] loop
      if (avant->cible::text) is distinct from (apres->cible::text) then
        raise exception 'Dérive du socle technique';
      end if;
    end loop;
    for sequence_test in select s.seqrelid::regclass as nom,s.seqstart from pg_sequence s
      join pg_class c on c.oid=s.seqrelid
      where c.relnamespace in ('public'::regnamespace,'app_private'::regnamespace)
    loop
      execute format('select not is_called and last_value=$1 from %s',sequence_test.nom)
        into intact using sequence_test.seqstart;
      if intact is not true then raise exception 'Identité non réinitialisée'; end if;
      ids:=ids+1;
    end loop;
    if ids<>7 or nb<>12 then raise exception 'Périmètre inattendu'; end if;
    perform mpp_maintenance.integrite();
    perform mpp_maintenance.verifier_pause();
    raise exception 'Annulation voulue de la répétition' using errcode='P6100';
  exception when sqlstate 'P6100' then null;
  end;
  if ids<>7 or nb<>12 or avant is distinct from pg_temp.bilan_repetition() then
    raise exception 'Échec de la restitution des données fictives ou des séquences';
  end if;
end;
$exercice$;
rollback;

-- La transaction entière est annulée, y compris les témoins et le droit d’intervention.
do $apres$
begin
  if not exists (select from mpp_maintenance.etat where manuelle and intervention is null)
     or exists (select from app_private.security_events where id=-610)
  then raise exception 'État fermé initial non rétabli'; end if;
  perform mpp_maintenance.verifier_pause();
  begin
    delete from public.joueurs where false;
    raise exception 'Permission technique encore active';
  exception when sqlstate 'PT503' then null;
  end;
end;
$apres$;
\echo MPP-610 PASS 12 tables de test, 7 sequences, socle conserve, double annulation et refus hors transaction.
