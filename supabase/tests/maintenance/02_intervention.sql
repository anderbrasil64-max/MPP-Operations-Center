-- L'essai de concurrence a déjà validé la fermeture dans une autre transaction.
\set ON_ERROR_STOP on
set statement_timeout = '15s';
begin;
do $controle$
begin
  if not (select manuelle from mpp_maintenance.etat) then raise exception 'État non fermé'; end if;
  begin
    perform mpp_maintenance.autoriser_intervention(false);
    raise exception 'Contrôle externe ignoré';
  exception when sqlstate 'P6206' then null;
  end;
  begin
    insert into net.http_request_queue values(1);
    perform mpp_maintenance.autoriser_intervention(true);
    raise exception 'File HTTP ignorée';
  exception when sqlstate 'P6207' then null;
  end;
  begin
    insert into cron.job_run_details(jobid,end_time) values(1,null);
    perform mpp_maintenance.autoriser_intervention(true);
    raise exception 'Tâche déjà en cours ignorée';
  exception when sqlstate 'P6207' then null;
  end;
  -- Fin déjà enregistrée, mais notre connexion d'essai existe encore.
  insert into cron.job_run_details(jobid,end_time,job_pid)
  values(1,clock_timestamp(),pg_backend_pid());
  begin
    perform mpp_maintenance.autoriser_intervention(true);
    raise exception 'Connexion résiduelle ignorée';
  exception when sqlstate 'P6207' then null;
  end;
  begin
    perform mpp_maintenance.piloter('ouvrir');
    raise exception 'Reprise prématurée';
  exception when sqlstate 'P6207' then null;
  end;
  -- Un ancien PID déjà réattribué ne doit pas interdire une intervention.
  update cron.job_run_details set end_time='2000-01-01 00:00+00' where jobid=1;
end;
$controle$;
select mpp_maintenance.autoriser_intervention(true);
insert into public.journal_activite(utilisateur,action) values('Fixture','Intervention limitée');
do $meme_transaction$
begin
  begin
    perform mpp_maintenance.piloter('ouvrir');
    raise exception 'Ouverture pendant la transaction technique';
  exception when sqlstate 'P6204' then null;
  end;
end;
$meme_transaction$;
commit;

do $suite$
begin
  if (select count(*) from public.journal_activite where action='Intervention limitée')<>1 then
    raise exception 'Intervention non enregistrée';
  end if;
  begin
    insert into public.journal_activite(utilisateur,action) values('Fixture','Hors intervention');
    raise exception 'La permission technique a survécu au commit';
  exception when sqlstate 'PT503' then null;
  end;
end;
$suite$;
select mpp_maintenance.piloter('ouvrir');
insert into public.journal_activite(utilisateur,action) values('Fixture','Après réouverture');
\echo MPP-62 PASS: canaux techniques, travaux en vol et expiration au commit.
