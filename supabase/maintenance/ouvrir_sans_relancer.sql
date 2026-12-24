-- Opération manuelle réservée à une future ouverture approuvée.
-- Ne jamais inclure dans les migrations ni dans un déploiement automatique.
-- Les tâches attendront chacune leur propre validation. Aucun appel réseau.
begin;
set local search_path = '';
set local lock_timeout = '4s';
set local statement_timeout = '25s';
do $verification$
declare
  avant bigint[];
  actuel bigint[];
begin
  if current_user <> 'postgres' or session_user <> current_user
    or not exists(select from mpp_maintenance.etat where manuelle and operation is null for update)
    or not exists(select from app_private.release_state where release_name='alpha_0_13_0' and phase=6)
    or mpp_wg.disponible() or cardinality(mpp_maintenance.cibles()) <>
      (case when to_regclass('mpp_wg.remises') is null then 16 else 19 end)
    or exists(select from app_private.sessions where revoque_a is null
              and expire_a>clock_timestamp() and inactivite_expire_a>clock_timestamp())
    then raise exception 'État de départ incompatible avec la mise en service'; end if;
  if to_regclass('mpp_wg.remises') is not null then
    if not (array['mpp_wg.preferences','mpp_wg.suivis','mpp_wg.remises']::regclass[] <@ mpp_maintenance.cibles())
       or exists(select from mpp_wg.remises where etat in ('reserve','incertain'))
    then raise exception 'Vérifier les remises privées avant la reprise'; end if;
  end if;
  perform mpp_maintenance.integrite();
  perform mpp_maintenance.verifier_pause();
  perform mpp_maintenance.verifier_arret_cron();
  if exists(select from net.http_request_queue)
    or exists(select from public.rappels_presence_discord where statut='en_cours')
    or exists(select from app_private.rappel_fragments where statut='en_cours')
    then raise exception 'Une remise reste en cours'; end if;
  if exists (
    select from pg_proc p where p.pronamespace='public'::regnamespace and p.prosecdef
      and (has_function_privilege('anon',p.oid,'execute')
           or has_function_privilege('authenticated',p.oid,'execute'))
  ) or exists (
    select from unnest(mpp_maintenance.cibles()) t(id)
      cross join (values('anon'),('authenticated')) u(nom)
    where has_table_privilege(u.nom,t.id,'select, insert, update, delete, truncate')
       or has_any_column_privilege(u.nom,t.id,'select, insert, update')
  ) then raise exception 'Anciennes permissions encore présentes'; end if;
  select array_agg(jobid order by jobid) into avant from mpp_maintenance.planification;
  if cardinality(avant) is distinct from 4 then raise exception 'Plan incomplet'; end if;
  -- La politique de reprise de cette transition est explicite. Le pilote
  -- vérifie toujours les empreintes des tâches. Aucune activation transitoire.
  update mpp_maintenance.planification set active_avant=false where active_avant;
  perform mpp_maintenance.piloter('ouvrir');
  select array_agg(ident order by ident) into actuel from mpp_maintenance.taches();
  if not mpp_wg.disponible() or actuel is distinct from avant
    or exists(select from cron.job where active is distinct from false)
    or exists(select from mpp_maintenance.planification)
    then raise exception 'La sortie de maintenance a été annulée'; end if;
  perform mpp_maintenance.integrite();
end;
$verification$;
commit;
