-- Uniquement pour la base jetable du runner. Aucune connexion externe.
begin;
do $isolated$
begin
  if current_database() !~ '^mpp_maintenance_[0-9]+_[0-9a-f]{10}$'
     or to_regnamespace('cron') is not null or to_regnamespace('net') is not null then
    raise exception 'Base de tests vide attendue';
  end if;
end;
$isolated$;
create schema cron;
create schema net;
create table cron.job (
  jobid bigint primary key, jobname text, active boolean, schedule text default '0 17 * * *',
  command text default 'select 1', database text default current_database(),
  username text default current_user, nodename text default 'localhost', nodeport int default 5432
);
create table cron.job_run_details(jobid bigint,end_time timestamptz,job_pid integer);
create table net.http_request_queue(id bigint);
insert into cron.job(jobid,jobname,active) values
 (1,'mpp-a',true),(2,'mpp-b',true),(3,'mpp-c',false),(4,'mpp-d',true);
create function cron.alter_job(job_id bigint, schedule text default null,
  command text default null, database text default null, username text default null,
  active boolean default null)
returns void language sql set search_path = ''
as $cron$ update cron.job as j set active=$6 where j.jobid=$1; $cron$;
commit;
