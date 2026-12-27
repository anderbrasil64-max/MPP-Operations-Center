-- Après Wargaming seul. Compatible avec l'ancien client et les fiches existantes.
-- Repli : laisser la colonne facultative en place et rétablir les modules précédents.
begin;
set local search_path = '';
set local lock_timeout = '3s';
set local statement_timeout = '15s';
do $pre$
begin
  if current_user <> 'postgres' or session_user <> current_user
    or not exists(select from pg_catalog.pg_class where oid='mpp_wg.liens'::regclass and relrowsecurity)
    or not exists(select from pg_catalog.pg_constraint where conrelid='public.joueurs'::regclass and conname='mpp_joueurs_wg_seul')
    or exists(select from pg_catalog.pg_roles where rolname in ('anon','authenticated','service_role')
              and has_schema_privilege(oid,'mpp_wg','usage'))
    then raise exception 'La fiche privée Wargaming seule doit être installée et protégée'; end if;
end;
$pre$;

alter table mpp_wg.liens add column couleur text
  constraint mpp_couleur_valide check (couleur is null or couleur ~ '^#[0-9a-f]{6}$');

commit;
