-- Compensation conservatrice. Ne pas supprimer les liens ou les preuves de décision.
-- Aucune relance des tâches, réactivation de code historique ou ouverture implicite.
begin;
set local search_path = '';
set local lock_timeout = '4s';
do $pre$
begin
  perform mpp_maintenance.integrite();
  perform mpp_maintenance.verifier_pause();
  perform mpp_maintenance.verifier_arret_cron();
  if not exists (select from mpp_maintenance.etat where manuelle and operation is null for update)
    then raise exception 'Maintenance manuelle requise'; end if;
end;
$pre$;
create or replace function mpp_wg.disponible() returns boolean language sql volatile security invoker
  set search_path='' as $f$ select false; $f$;
revoke all on function mpp_wg.disponible() from public, anon, authenticated, service_role;
select mpp_maintenance.integrite();
commit;
