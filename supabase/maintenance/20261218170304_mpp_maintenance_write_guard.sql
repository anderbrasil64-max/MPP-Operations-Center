-- Proposition isolée 6.2. Hors de supabase/migrations, aucun déploiement implicite.
-- L'installation laisse les deux fermetures inactives. Aucune donnée joueur modifiée.
begin;
set local search_path = '';
set local lock_timeout = '4s';
set local statement_timeout = '25s';

do $pre$
begin
  if current_user <> 'postgres' or session_user <> current_user then
    raise exception 'Installation réservée à la connexion SQL propriétaire directe';
  end if;
  if not exists (
    select 1 from app_private.release_state
    where release_name='alpha_0_13_0' and
      ((phase=6 and phase_name='privileges_rls_cutover') or (phase=7 and phase_name='legacy_cleanup'))
  ) then raise exception 'Phase 06 ou 07 requise'; end if;
  if to_regclass('cron.job') is null or to_regclass('cron.job_run_details') is null
     or not exists(select from pg_catalog.pg_attribute
                   where attrelid=to_regclass('cron.job_run_details') and attname='job_pid'
                     and atttypid='integer'::regtype and not attisdropped)
     or to_regclass('net.http_request_queue') is null
     or to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') is null then
    raise exception 'Vérifier pg_cron et pg_net avant installation';
  end if;
end;
$pre$;

create schema mpp_maintenance;
revoke all on schema mpp_maintenance from public, anon, authenticated, service_role;
create table mpp_maintenance.etat (
  unique_ligne boolean primary key default true check (unique_ligne),
  manuelle boolean not null default false,
  operation uuid,
  transition xid8 not null default pg_current_xact_id(),
  intervention xid8,
  modifie_le timestamptz not null default clock_timestamp()
);
insert into mpp_maintenance.etat default values;

create table mpp_maintenance.planification (
  jobid bigint primary key,
  empreinte bytea not null,
  active_avant boolean not null
);
alter table mpp_maintenance.etat enable row level security;
alter table mpp_maintenance.planification enable row level security;
revoke all on all tables in schema mpp_maintenance from public, anon, authenticated, service_role;

create function mpp_maintenance.cibles() returns regclass[]
language sql stable security invoker set search_path = ''
as $cibles$
  select array[
    'public.joueurs','public.competitions','public.dates_competition','public.presences',
    'public.journal_activite','public.rappels_presence_discord','public.discord_link_requests',
    'app_private.sessions','app_private.auth_attempts','app_private.security_events',
    'app_private.admin_operations','app_private.rappel_fragments','app_private.release_state'
  ]::regclass[];
$cibles$;

-- Un seul contrôle par instruction, même pour une commande qui ne modifie aucune ligne.
-- Seul ce déclencheur s'exécute avec les droits de son propriétaire, car les rôles
-- de l'application ne doivent pouvoir ni lire ni modifier la ligne de fermeture.
create function mpp_maintenance.garder() returns trigger
language plpgsql volatile security definer set search_path = ''
as $garde$
declare
  e mpp_maintenance.etat%rowtype;
begin
  begin
    select * into e from mpp_maintenance.etat where unique_ligne for share nowait;
    if not found then
      raise exception using errcode='PT503', message='MAINTENANCE';
    end if;
  exception when lock_not_available then
    raise exception using errcode='PT503', message='MAINTENANCE';
  end;
  if e.manuelle or e.operation is not null then
    if e.intervention is null
       or e.intervention is distinct from pg_current_xact_id_if_assigned()
       or session_user <> current_user
       or current_setting('role') not in ('none','postgres') then
      raise exception using errcode='PT503', message='MAINTENANCE';
    end if;
  end if;
  return null;
end;
$garde$;
revoke all on function mpp_maintenance.garder() from public, anon, authenticated, service_role;

do $installation$
declare
  cible regclass;
begin
  foreach cible in array mpp_maintenance.cibles() loop
    execute format('create trigger mpp_garde_maintenance before insert or update or delete or truncate on %s for each statement execute function mpp_maintenance.garder()', cible);
    execute format('alter table %s enable always trigger mpp_garde_maintenance', cible);
  end loop;
end;
$installation$;

-- Révision obligatoire en cas de nouvelle table, de déclencheur inactif ou de changement
-- du périmètre des quatre tâches du projet. Aucune commande Cron n'est exportée.
create function mpp_maintenance.integrite() returns void
language plpgsql security invoker set search_path = ''
as $controle$
declare
  noms regclass[] := mpp_maintenance.cibles();
begin
  if current_user <> 'postgres' or session_user <> current_user then
    raise exception 'Canal privé requis' using errcode='42501';
  end if;
  if exists (
    select 1 from pg_catalog.pg_class c
    where c.relnamespace in ('public'::regnamespace,'app_private'::regnamespace)
      and c.relkind in ('r','p','f') and not (c.oid=any(noms))
  ) or (select count(*) from pg_catalog.pg_trigger t
      join pg_catalog.pg_class c on c.oid=t.tgrelid
      where c.oid=any(noms) and c.relkind='r' and c.relowner='postgres'::regrole
        and not t.tgisinternal and t.tgname='mpp_garde_maintenance'
        and t.tgenabled='A' and t.tgtype=62
        and t.tgfoid='mpp_maintenance.garder()'::regprocedure) <> cardinality(noms)
  then raise exception 'Périmètre des tables à revoir' using errcode='P6201'; end if;

  if (select count(*) from cron.job where database=current_database())<>4
     or exists (select 1 from cron.job where database=current_database()
       and (jobname is null or jobname !~* '^mpp[-_]' or username <> current_user or active is null))
  then raise exception 'Périmètre Cron à revoir' using errcode='P6202'; end if;
end;
$controle$;

create function mpp_maintenance.taches()
returns table (ident bigint, resume bytea, actif boolean)
language sql stable security invoker set search_path = ''
as $taches$
  select j.jobid,
         pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_array(
           j.jobid,j.jobname,j.database,j.username,j.schedule,j.nodename,j.nodeport,j.command
         )::text,'UTF8')),
         j.active
  from cron.job j where j.database=current_database() and j.jobname ~* '^mpp[-_]';
$taches$;

create function mpp_maintenance.verifier_pause() returns void
language plpgsql security invoker set search_path = ''
as $pause$
begin
  if (select count(*) from mpp_maintenance.planification)<>4 or exists (
    select 1 from mpp_maintenance.planification p
    full join mpp_maintenance.taches() t on p.jobid=t.ident
    where p.jobid is null or t.ident is null or p.empreinte is distinct from t.resume
       or t.actif is distinct from false
  ) then raise exception 'Pause Cron incohérente' using errcode='P6203'; end if;
end;
$pause$;

-- Un job annulé peut avoir une date de fin avant la déconnexion de son client.
-- Comparer aussi les PID et les dates afin de distinguer la réutilisation d'un PID.
create function mpp_maintenance.verifier_arret_cron() returns void
language plpgsql volatile security invoker set search_path = ''
as $arret$
begin
  if exists(select from pg_catalog.pg_extension where extname='pg_cron')
     and not exists(select from pg_catalog.pg_settings where name='cron.log_run' and setting='on')
  then raise exception 'Suivi Cron indisponible' using errcode='P6207'; end if;
  perform pg_catalog.pg_stat_clear_snapshot();
  if exists (
    select from cron.job_run_details r
    join mpp_maintenance.planification p using(jobid)
    left join pg_catalog.pg_stat_activity a
      on a.pid=r.job_pid and a.datname=current_database()
         and (a.backend_start is null or a.backend_start<=r.end_time)
    where r.end_time is null or a.pid is not null
  ) or exists (
    select from pg_catalog.pg_stat_activity a
    where a.datname=current_database() and a.usename=current_user
      and a.backend_type='client backend' and a.application_name='pg_cron'
  ) then raise exception 'Connexion Cron encore en cours' using errcode='P6207'; end if;
end;
$arret$;

-- Une fermeture automatique porte une référence unique. Sa fin ne libère jamais
-- la fermeture manuelle. Aucune expiration ni ouverture dans une clause de nettoyage.
create function mpp_maintenance.piloter(action text, reference uuid default null)
returns uuid language plpgsql volatile security invoker
set search_path = '' set lock_timeout = '4s'
as $pilote$
declare
  e mpp_maintenance.etat%rowtype;
  avant boolean;
  apres boolean;
  tache bigint;
begin
  perform mpp_maintenance.integrite();
  select * into strict e from mpp_maintenance.etat where unique_ligne for update;
  if e.intervention = pg_current_xact_id_if_assigned() then
    raise exception 'Terminer d’abord la transaction technique' using errcode='P6204';
  end if;
  avant := e.manuelle or e.operation is not null;
  if avant then perform mpp_maintenance.verifier_pause(); end if;

  case
    when action='fermer' and reference is null then e.manuelle:=true;
    when action='ouvrir' and reference is null then e.manuelle:=false;
    when action='debut_maj' and reference is null and e.operation is null then
      e.operation := pg_catalog.gen_random_uuid();
    when action='fin_maj_validee' and reference is not null and e.operation=reference then
      e.operation := null;
    else raise exception 'Commande ou référence invalide' using errcode='P6205';
  end case;
  apres := e.manuelle or e.operation is not null;
  if not avant and apres then
    if exists (select 1 from mpp_maintenance.planification) then
      raise exception 'Planification en attente de vérification' using errcode='P6203';
    end if;
    insert into mpp_maintenance.planification(jobid,empreinte,active_avant)
      select ident,resume,actif from mpp_maintenance.taches();
    for tache in select jobid from mpp_maintenance.planification where active_avant order by jobid loop
      perform cron.alter_job(tache,active=>false);
    end loop;
    perform mpp_maintenance.verifier_pause();
  elsif avant and not apres then
    perform mpp_maintenance.verifier_arret_cron();
    for tache in select jobid from mpp_maintenance.planification where active_avant order by jobid loop
      perform cron.alter_job(tache,active=>true);
    end loop;
    if exists (
      select 1 from mpp_maintenance.planification p
      full join mpp_maintenance.taches() t on p.jobid=t.ident
      where p.empreinte is distinct from t.resume or t.actif is distinct from p.active_avant
    ) then raise exception 'Restauration Cron incomplète' using errcode='P6203'; end if;
    delete from mpp_maintenance.planification;
  end if;
  update mpp_maintenance.etat set manuelle=e.manuelle, operation=e.operation,
    transition=pg_current_xact_id(),intervention=null,modifie_le=clock_timestamp()
    where unique_ligne;
  return e.operation;
end;
$pilote$;

-- Le canal technique n'est jamais fourni au site. La permission est liée à une
-- transaction SQL unique. Aucun paramètre de session modifiable par un client.
create function mpp_maintenance.autoriser_intervention(envois_externes_verifies boolean)
returns void language plpgsql volatile security invoker
set search_path = '' set lock_timeout = '4s'
as $intervention$
declare
  e mpp_maintenance.etat%rowtype;
begin
  perform mpp_maintenance.integrite();
  select * into strict e from mpp_maintenance.etat where unique_ligne for update;
  if not (e.manuelle or e.operation is not null) or e.transition = pg_current_xact_id()
    or envois_externes_verifies is distinct from true then
    raise exception 'Fermeture préalable et contrôle externe requis' using errcode='P6206';
  end if;
  perform mpp_maintenance.verifier_pause();
  perform mpp_maintenance.verifier_arret_cron();
  if exists(select 1 from net.http_request_queue)
     or exists(select 1 from public.rappels_presence_discord where statut='en_cours')
     or exists(select 1 from app_private.rappel_fragments where statut='en_cours') then
    raise exception 'Travaux en attente de vérification' using errcode='P6207';
  end if;
  update mpp_maintenance.etat set intervention=pg_current_xact_id() where unique_ligne;
end;
$intervention$;
revoke all on all functions in schema mpp_maintenance from public, anon, authenticated, service_role;
select mpp_maintenance.integrite();
commit;
