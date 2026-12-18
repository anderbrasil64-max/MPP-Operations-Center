#!/usr/bin/env bash
# Ne fonctionne que dans le conteneur éphémère sans réseau du lanceur.
set -euo pipefail
export LC_ALL=C LANG=C HOME=/tmp PGDATA=/tmp/cluster PGHOST=/tmp PGUSER=postgres PGDATABASE=postgres
unset PGPORT PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD PGHOSTADDR PGURI DATABASE_URL
[[ -f /.dockerenv && ! -e "$PGDATA" && -x /essai/recepteur && $(id -u) != 0 ]]
[[ "$(ls /sys/class/net)" = lo ]]
cd /tmp
[[ "$1" == off || "$1" == on ]]
umask 077
/essai/recepteur &
listener=$!
finish() {
  kill "$listener" 2>/dev/null || true
  if [[ -f "$PGDATA/postmaster.pid" ]]; then pg_ctl -D "$PGDATA" -m fast -w stop >/dev/null; fi
}
trap finish EXIT
initdb -U labo --auth-local=trust --auth-host=reject -E UTF8 --locale=C --no-sync --no-instructions -D "$PGDATA" >/dev/null
cat >>"$PGDATA/postgresql.conf" <<'CONFIG'
listen_addresses = ''
unix_socket_directories = '/tmp'
timezone = 'UTC'
shared_buffers = '32MB'
max_connections = 25
max_worker_processes = 18
shared_preload_libraries = 'pg_cron,pg_net'
cron.database_name = 'postgres'
cron.host = '/tmp'
cron.log_run = on
cron.log_statement = off
pg_net.database_name = 'postgres'
pg_net.username = 'labo'
log_statement = 'none'
log_min_error_statement = 'panic'
log_min_messages = 'warning'
CONFIG
echo "cron.use_background_workers = $1" >>"$PGDATA/postgresql.conf"
pg_ctl -D "$PGDATA" -l /tmp/serveur.log -w -t 45 start >/dev/null || {
  grep -E 'FATAL|PANIC' /tmp/serveur.log | head -5 >&2 || true
  exit 1
}
ps() { psql -X -w -qAt -v ON_ERROR_STOP=1 -v VERBOSITY=terse "$@"; }
query() { ps -c "$1"; }
assert_sql() { if [[ $(query "select ($1)") != t ]]; then echo "Échec du contrôle $2" >&2; exit 1; fi; }
wait_sql() {
  local end=$((SECONDS+35))
  while [[ $(query "select ($1)") != t ]]; do
    if (( SECONDS > end )); then echo "Délai dépassé pour $2" >&2; exit 1; fi
    sleep .2
  done
}
PGUSER=labo ps <<'SQL'
set client_min_messages=warning;
select version();
select name,default_version from pg_available_extensions where name in ('pg_cron','pg_net');
do $$begin
 if current_setting('server_version_num')::int/10000<>17 or inet_server_addr() is not null
    or current_user<>'labo' or to_regclass('public.joueurs') is not null then
   raise exception 'Le cluster local vide attendu est absent';
 end if;
end$$;
create role postgres login nosuperuser bypassrls;
-- Même rôle de supervision que sur la plateforme. cron.log_run est masqué sans lui.
grant pg_monitor to postgres;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
grant anon, authenticated, service_role to postgres with inherit false, set true;
alter database postgres owner to postgres;
alter schema public owner to postgres;
create schema extensions authorization postgres;
create extension pgcrypto with schema extensions;
create extension pg_cron version '1.6.4';
create extension pg_net version '0.20.3';
grant usage on schema cron,net to postgres;
grant execute on all functions in schema cron,net to postgres;
grant select on cron.job,cron.job_run_details,net._http_response,net.http_request_queue to postgres;
grant insert on net.http_request_queue to postgres;
grant usage,select on all sequences in schema net to postgres;
select extname,extversion from pg_extension where extname in ('pg_cron','pg_net');
SQL
export PGOPTIONS="-c client_min_messages=warning -c statement_timeout=60s"
assert_sql "current_user='postgres' and session_user=current_user and not (select rolsuper from pg_roles where rolname=current_user) and not has_table_privilege('cron.job','UPDATE')" proprietaire
assert_sql "exists(select from pg_settings where name='cron.log_run' and setting='on') and current_setting('cron.use_background_workers')='$1'" supervision
for f in /essai/00.sql /essai/legacy.sql /essai/202607140*.sql /essai/seed.sql /essai/20260714100000_*.sql; do
  ps -f "$f" >/dev/null
done
# Les droits effectifs du rôle de service incluent l'écriture directe, même avec RLS.
ps <<'SQL' >/dev/null
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;
do $$
declare suffix text;
begin
 foreach suffix in array array['a','b','c','d'] loop
   perform cron.schedule('mpp-'||suffix,'0 1 1 1 *',format(
     'with tick as (insert into public.journal_activite(utilisateur,action) values(''Fixture'',%L) returning id) select net.http_post(url:=%L, body:=''{}''::jsonb) from tick',
     'tick-'||suffix,'http://127.0.0.1:18087/'||suffix));
 end loop;
 perform cron.alter_job(3,active=>false);
end$$;
SQL
lock=/essai/20261218170304_mpp_maintenance_write_guard.sql
ps -f "$lock" >/dev/null
# Sur l'extension réelle, seul alter_job peut changer un horaire sous ce rôle.
sed "/update cron.job set schedule=/c\\    perform cron.alter_job(1,schedule=>'0 12 * * *');" /essai/01_contrats.sql >/tmp/contrats.sql
grep -q 'perform cron.alter_job(1,schedule' /tmp/contrats.sql
ps -f /tmp/contrats.sql
echo 'MPP-65 PASS 1 - rôles, 52 écritures, sessions, bot et retour sélectif'

assert_sql "(select count(*)=31 from pg_proc where pronamespace='public'::regnamespace and has_function_privilege('service_role',oid,'execute')) and (select count(*)=7 from pg_proc where pronamespace='public'::regnamespace and has_function_privilege('anon',oid,'execute'))" fonctions
assert_sql "(select count(*)=7 from pg_class where relnamespace='public'::regnamespace and relkind='r' and relrowsecurity and has_table_privilege('service_role',oid,'INSERT'))" acces
query "select cron.alter_job(jobid,schedule=>'1 second',active=>true) from cron.job" >/dev/null
ticks="select count(*) from public.journal_activite where action like 'tick-%'"
responses="select count(*) from net._http_response where status_code=200 and content in ('/a','/b','/c','/d')"
idle="not exists(select from cron.job_run_details where end_time is null) and not exists(select from net.http_request_queue)"
wait_sql "(select count(distinct content)=4 from net._http_response where status_code=200 and content in ('/a','/b','/c','/d'))" quatre_appels
query "set role service_role;insert into public.journal_activite(utilisateur,action) values('Fixture','service-avant')"
echo 'MPP-65 PASS 2 - quatre vraies tâches et quatre destinations HTTP en boucle locale'
pending=$(query "select net.http_post(url:='http://127.0.0.1:18087/attente',body:='{}'::jsonb,timeout_milliseconds:=30000)")
[[ "$pending" =~ ^[0-9]+$ ]]
for i in {1..100}; do if [[ -f /tmp/recu ]]; then break; fi; sleep .05; done
test -f /tmp/recu
query "select mpp_maintenance.piloter('fermer')" >/dev/null
assert_sql "not exists(select from cron.job where active) and (select count(*)=4 from mpp_maintenance.planification where active_avant)" pause
assert_sql "not exists(select from net._http_response where id=$pending)" reponse_en_attente
ps <<'SQL'
do $$begin
 begin
   perform mpp_maintenance.autoriser_intervention(false);
   raise exception 'Contrôle distant ignoré';
 exception when sqlstate 'P6206' then null;
 end;
 begin
   set local role service_role;
   insert into public.journal_activite(utilisateur,action) values('Fixture','service-interdit');
   raise exception 'Service non bloqué';
 exception when sqlstate 'PT503' then null;
 end;
end$$;
SQL
touch /tmp/liberer
wait_sql "exists(select from net._http_response where id=$pending and status_code=200 and content='/attente')" fin_externe
wait_sql "$idle and ($ticks)=($responses)" vidage
before=$(query "$ticks")
runs=$(query 'select count(*) from cron.job_run_details')
sleep 3
assert_sql "($ticks)=$before and ($responses)=$before and (select count(*)=$runs from cron.job_run_details) and not exists (select from public.journal_activite where action='service-interdit')" aucune_reprise
# Ligne réelle en file, testée avant commit et annulée sans l'envoyer.
ps <<'SQL'
begin;
do $$begin
 perform net.http_post(url:='http://127.0.0.1:18087/a',body:='{}'::jsonb);
 if not exists (select from net.http_request_queue) then raise exception 'File attendue'; end if;
 begin
   perform mpp_maintenance.autoriser_intervention(true);
   raise exception 'File ignorée';
 exception when sqlstate 'P6207' then null;
 end;
end$$;
rollback;
begin;
select mpp_maintenance.autoriser_intervention(true);
insert into public.journal_activite(utilisateur,action) values('Fixture','technique');
commit;
do $$begin
 begin
   delete from public.journal_activite where action='technique';
   raise exception 'Autorisation technique persistante';
 exception when sqlstate 'PT503' then null;
 end;
end$$;
SQL
echo 'MPP-65 PASS 3 - arrêt des cycles, écriture de service refusée, requête en vol et file réelle'
query "select mpp_maintenance.piloter('ouvrir')" >/dev/null
query "set role service_role;insert into public.journal_activite(utilisateur,action) values('Fixture','service-apres')"
wait_sql "(select count(distinct action)=4 from public.journal_activite where action like 'tick-%' and id > (select id from public.journal_activite where action='technique')) and ($responses)>=$before+4" reprise_http
echo 'MPP-65 PASS 4 - nouvelles écritures et reprise des quatre tâches et des appels HTTP'
# Une exécution lancée avant la pause tente son écriture après la fermeture.
query "select cron.alter_job(jobid,active=>false) from cron.job" >/dev/null
wait_sql "$idle and ($ticks)=($responses)" arret_second_cycle
ps <<'SQL' >/dev/null
select cron.alter_job(4,active=>true,command=>$$select pg_sleep(8); insert into public.journal_activite(utilisateur,action) values('Fixture','tardif')$$);
SQL
# Deuxième session déjà ouverte avant la pause, indépendante de l'annulation Cron.
PGAPPNAME=essai-retarde ps <<'SQL' >/dev/null &
select pg_sleep(6);
do $$begin
 begin
   insert into public.journal_activite(utilisateur,action) values('Fixture','tardif');
   raise exception 'Écriture différée autorisée';
 exception when sqlstate 'PT503' then
   if sqlerrm<>'MAINTENANCE' then raise; end if;
 end;
end$$;
SQL
later=$!
# Attendre que la tâche et le second client soient entrés dans leur attente SQL.
wait_sql "exists (select from cron.job_run_details r join pg_stat_activity a on a.pid=r.job_pid
  where r.jobid=4 and r.status='running' and r.end_time is null and a.wait_event='PgSleep')
  and exists(select from pg_stat_activity where application_name='essai-retarde' and wait_event='PgSleep')" lancement_long
runid=$(query "select max(runid) from cron.job_run_details where jobid=4 and end_time is null")
[[ "$runid" =~ ^[0-9]+$ ]]
query "select mpp_maintenance.piloter('fermer')" >/dev/null
assert_sql "not exists(select from cron.job where active) and not exists(select from net.http_request_queue)" pause_tardive
# L'ordonnanceur peut annuler avant l'essai d'écriture. Examiner à la fois
# son historique et l'état de la connexion qui exécutait la commande.
ps <<'SQL'
begin isolation level repeatable read;
do $$begin
 if exists(select from cron.job_run_details where end_time is null) then
   begin
     perform mpp_maintenance.autoriser_intervention(true);
     raise exception 'Intervention acceptée pendant une tâche';
   exception when sqlstate 'P6207' then null;
   end;
 end if;
end$$;
rollback;
SQL
wait_sql "exists(select from cron.job_run_details where runid=$runid and end_time is not null)" fin_tache
why=$(query "select case when status='failed' and return_message='job canceled' then 'annulation' when status='failed' and return_message like '%MAINTENANCE%' then 'verrou' else 'inattendu' end from cron.job_run_details where runid=$runid")
echo "MPP-65 statut de la tâche arrêtée = $why"
[[ "$why" == annulation || "$why" == verrou ]]
busy="exists(select from cron.job_run_details r join pg_stat_activity a on a.pid=r.job_pid where r.runid=$runid and a.backend_start<=r.end_time and a.state='active')"
residual=$(query "select $busy")
echo "MPP-65 connexion toujours active après clôture dans le journal = $residual"
# Dans le mode client testé, l'absence de reproduction ne doit jamais compter
# comme un succès. Un worker interne peut au contraire être déjà arrêté.
if [[ "$1" == off && "$residual" != t ]]; then
  echo 'MPP-65 cas résiduel non reproduit en mode client' >&2
  exit 1
fi
refus_cron() {
  ps <<'SQL'
begin;
do $$begin
 begin
   perform mpp_maintenance.autoriser_intervention(true);
   raise exception 'Intervention admise avec une connexion Cron résiduelle';
 exception when sqlstate 'P6207' then
   if sqlerrm <> 'Connexion Cron encore en cours' then raise; end if;
 end;
 begin
   perform mpp_maintenance.piloter('ouvrir');
   raise exception 'Reprise admise avec une connexion Cron résiduelle';
 exception when sqlstate 'P6207' then
   if sqlerrm <> 'Connexion Cron encore en cours' then raise; end if;
 end;
 if (select manuelle from mpp_maintenance.etat) is distinct from true
    or exists(select from cron.job where active) then
   raise exception 'La fermeture a changé après un refus';
 end if;
end$$;
rollback;
SQL
}
if [[ "$residual" == t ]]; then
  refus_cron
  echo 'MPP-65 REFUS - intervention et réouverture bloquées après annulation'
fi
wait "$later"
wait_sql "not $busy and $idle" arret_backend
# Vérifier la disparition de la connexion sans écarter un état de session inactif.
wait_sql "not exists (select from pg_stat_activity a join cron.job_run_details r on r.job_pid=a.pid
  where r.runid=$runid and a.backend_start<=r.end_time)" deconnexion
ps -c "begin; select mpp_maintenance.autoriser_intervention(true); rollback" >/dev/null

# Isoler le second contrôle de sécurité. Ce client local est identifié par son
# nom d'application et n'a aucune exécution correspondante dans le journal.
# L'entrée reste ouverte jusqu'à la fin des deux contrôles, sans temporisation fixe.
mkfifo /tmp/client-cron
PGAPPNAME=pg_cron ps </tmp/client-cron >/dev/null &
client=$!
exec 9>/tmp/client-cron
printf '%s\n' 'select 1;' >&9
sans_trace="exists(select from pg_stat_activity a where a.datname=current_database()
  and a.usename=current_user and a.application_name='pg_cron' and a.backend_type='client backend'
  and a.state='idle' and not exists(select from cron.job_run_details r
    where r.job_pid=a.pid and (r.end_time is null or a.backend_start<=r.end_time)))"
wait_sql "$sans_trace" client_sans_trace
refus_cron
assert_sql "$sans_trace" client_encore_connecte
exec 9>&-
wait "$client"
wait_sql "not $sans_trace" fin_client_sans_trace
ps -c "begin; select mpp_maintenance.autoriser_intervention(true); rollback" >/dev/null
echo 'MPP-65 REFUS - client sans trace bloqué, intervention possible après déconnexion'
assert_sql "not exists (select from public.journal_activite where action='tardif')" blocage_cron
query "begin;select mpp_maintenance.piloter('ouvrir');select cron.alter_job(4,active=>false);commit" >/dev/null
ps -f /essai/retirer_garde.sql >/dev/null
assert_sql "to_regnamespace('mpp_maintenance') is null and not exists (select from pg_trigger where tgname='mpp_garde_maintenance')" compensation
echo 'MPP-65 PASS 5 - tâche en cours détectée, écriture différée refusée et compensation validée'
