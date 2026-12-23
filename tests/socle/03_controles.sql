-- Contrats sur la copie fermée. Même en cas de régression, la transaction
-- de vérification ne conserve ni les essais d'écriture ni les altérations.
\set ON_ERROR_STOP on
begin;
set local search_path='';
set local lock_timeout='4s';
set local statement_timeout='25s';
do $contrats$
declare
  cible regclass;
  colonne name;
  dependances text;
  requete text;
  refus int := 0;
  acteur name;
begin
  if current_database() !~ '^mpp_comptes_[0-9]+_[0-9a-f]{10}$'
     or to_regnamespace('supabase_migrations') is not null
     or exists(select from pg_extension where extname in ('pg_cron','pg_net'))
     or not exists(select from public.joueurs where pseudo='Fixture Player')
     or not exists(select from mpp_continuite.banc where repetition)
     or not exists(select from mpp_maintenance.etat where manuelle and operation is null)
  then raise exception 'Répétition isolée requise'; end if;
  perform mpp_maintenance.integrite();
  perform mpp_maintenance.verifier_pause();

  foreach acteur in array array['anon','authenticated','service_role']::name[] loop
    if exists(select from pg_namespace n where n.nspname in ('mpp_socle','mpp_essai','mpp_continuite')
         and has_schema_privilege(acteur,n.oid,'USAGE,CREATE'))
       or exists(select from pg_class c where c.oid=any((mpp_maintenance.cibles())[14:36])
         and has_table_privilege(acteur,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
       or exists(select from pg_proc p where p.pronamespace='mpp_socle'::regnamespace
         and has_function_privilege(acteur,p.oid,'EXECUTE'))
    then raise exception 'Accès client inattendu'; end if;
  end loop;

  foreach cible in array mpp_maintenance.cibles() loop
    select attname into strict colonne from pg_attribute where attrelid=cible and attnum>0
      and not attisdropped and attidentity='' and attgenerated='' order by attnum limit 1;
    -- Inclure explicitement les seules dépendances pour que PostgreSQL
    -- puisse évaluer le déclencheur TRUNCATE, y compris sur les parents.
    with recursive liees(id) as (
      select cible::oid union
      select conrelid from pg_constraint join liees on confrelid=id where contype='f'
    ) select string_agg(id::regclass::text,',' order by id<>cible::oid,id) into dependances from liees;
    foreach requete in array array[
      format('insert into %1$s(%2$I) select %2$I from %1$s where false',cible,colonne),
      format('update %1$s set %2$I=%2$I where false',cible,colonne),
      format('delete from %s where false',cible),
      format('truncate table %s restrict',dependances)
    ] loop
      begin
        execute requete;
        raise exception 'Écriture admise sous fermeture';
      exception when sqlstate 'PT503' then refus:=refus+1;
      end;
    end loop;
  end loop;
  if refus<>144 then raise exception 'Contrôle des 36 tables incomplet'; end if;

  begin
    create table mpp_socle.imprevue(id int);
    perform mpp_maintenance.piloter('ouvrir');
    raise exception 'Table supplémentaire acceptée';
  exception when sqlstate 'P6201' then null;
  end;
  begin
    alter table mpp_socle.accords disable trigger mpp_garde_maintenance;
    perform mpp_maintenance.autoriser_intervention(true);
    raise exception 'Déclencheur désactivé accepté';
  exception when sqlstate 'P6201' then null;
  end;
  begin
    alter table mpp_socle.remises no force row level security;
    perform mpp_maintenance.integrite();
    raise exception 'Désactivation de la protection par ligne acceptée';
  exception when sqlstate 'P6201' then null;
  end;
  begin
    insert into cron.job(jobid,jobname,active) values(6,'mpp-f',false);
    perform mpp_maintenance.piloter('ouvrir');
    raise exception 'Sixième tâche admise';
  exception when sqlstate 'P6202' then null;
  end;
  begin
    update cron.job set jobname='mpp-f' where jobid=5;
    perform mpp_maintenance.integrite();
    raise exception 'Substitution de tâche admise';
  exception when sqlstate 'P6202' then null;
  end;
  begin
    update cron.job set schedule='0 18 * * *' where jobid=3;
    perform mpp_maintenance.piloter('ouvrir');
    raise exception 'Planification modifiée admise';
  exception when sqlstate 'P6203' then null;
  end;
  begin
    insert into net.http_request_queue values(1);
    perform mpp_maintenance.autoriser_intervention(true);
    raise exception 'File non vide ignorée';
  exception when sqlstate 'P6207' then null;
  end;
  begin
    insert into cron.job_run_details values(5,null,null);
    perform mpp_maintenance.piloter('ouvrir');
    raise exception 'Tâche en cours ignorée';
  exception when sqlstate 'P6207' then null;
  end;
  perform mpp_maintenance.integrite();
  perform mpp_maintenance.verifier_pause();
end;
$contrats$;
rollback;
