-- Compensation volontaire, après réouverture et contrôle du planificateur.
-- Aucune réouverture ni reprise de tâche implicite.
begin;
set local search_path = '';
set local lock_timeout = '4s';
set local statement_timeout = '25s';
do $retrait$
declare
  e mpp_maintenance.etat%rowtype;
  cible regclass;
begin
  perform mpp_maintenance.integrite();
  select * into strict e from mpp_maintenance.etat where unique_ligne for update;
  if e.manuelle or e.operation is not null or exists(select 1 from mpp_maintenance.planification) then
    raise exception 'Retrait impossible pendant une fermeture';
  end if;
  foreach cible in array mpp_maintenance.cibles() loop
    execute format('drop trigger mpp_garde_maintenance on %s',cible);
  end loop;
end;
$retrait$;
drop function mpp_maintenance.autoriser_intervention(boolean);
drop function mpp_maintenance.piloter(text,uuid);
drop function mpp_maintenance.verifier_arret_cron();
drop function mpp_maintenance.verifier_pause();
drop function mpp_maintenance.taches();
drop function mpp_maintenance.integrite();
drop function mpp_maintenance.garder();
drop function mpp_maintenance.cibles();
drop table mpp_maintenance.etat, mpp_maintenance.planification;
drop schema mpp_maintenance;
commit;
