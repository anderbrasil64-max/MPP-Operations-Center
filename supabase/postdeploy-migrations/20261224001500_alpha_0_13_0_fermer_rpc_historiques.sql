-- Phase 06, immédiatement après la liaison Wargaming. Aucune suppression.
-- En cas de retour arrière applicatif, conserver ces refus et la maintenance.
begin;
set local search_path = '';
set local lock_timeout = '4s';
set local statement_timeout = '25s';

do $pre$
begin
  if current_user <> 'postgres' or session_user <> current_user
    or not exists(select from app_private.release_state where release_name='alpha_0_13_0' and phase=6)
    or not exists(select from mpp_maintenance.etat where manuelle and operation is null for update)
    or cardinality(mpp_maintenance.cibles()) <> 16 or mpp_wg.disponible()
    or exists(select from app_private.sessions where revoque_a is null
              and expire_a>clock_timestamp() and inactivite_expire_a>clock_timestamp())
    then raise exception 'Maintenance manuelle sans session active requise'; end if;
  perform mpp_maintenance.integrite();
  perform mpp_maintenance.verifier_pause();
  perform mpp_maintenance.verifier_arret_cron();
end;
$pre$;

-- Ne pas toucher aux droits du service ni aux fonctions privées de reprise.
revoke execute on function
  public.api_admin_site(text,text,jsonb),
  public.api_joueur_site(text,text,jsonb),
  public.changer_credential_session_site(text,text),
  public.fermer_session_site(text),
  public.ouvrir_session_admin_site(text,text),
  public.ouvrir_session_joueur_site(text,text),
  public.restaurer_session_site(text)
from public, anon, authenticated;

do $post$
begin
  if exists (
    select from pg_proc p
    where p.pronamespace='public'::regnamespace and p.prosecdef
    and (has_function_privilege('anon',p.oid,'execute')
      or has_function_privilege('authenticated',p.oid,'execute'))
  ) then raise exception 'Accès historique résiduel, transaction annulée'; end if;
  if exists (
    select from unnest(mpp_maintenance.cibles()) as t(id)
      cross join (values ('anon'),('authenticated')) as u(nom)
    where has_table_privilege(u.nom,t.id,'select, insert, update, delete, truncate')
      or has_any_column_privilege(u.nom,t.id,'select, insert, update')
  ) then raise exception 'Accès de table résiduel, transaction annulée'; end if;
  perform mpp_maintenance.integrite();
  perform mpp_maintenance.verifier_pause();
  perform mpp_maintenance.verifier_arret_cron();
end;
$post$;
commit;
