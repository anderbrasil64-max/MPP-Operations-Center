-- Uniquement pour les bases jetables reconstituées par le banc HTTP ou le runner local.
-- Le navigateur ne reçoit ni rôle SQL ni accès direct aux tables.
begin;
set local search_path = '';
do $controle$
begin
  if current_database() !~ '^mpp_comptes_[0-9]+_[a-f0-9]{10}$'
     or current_user <> 'postgres' or session_user <> current_user
     or to_regnamespace('supabase_migrations') is not null
     or exists(select from pg_extension where extname in ('pg_cron','pg_net'))
     or not exists(select from app_private.release_state where release_name='alpha_0_13_0' and phase=6)
     or (to_regnamespace('mpp_socle') is null and
         (to_regnamespace('cron') is not null or to_regnamespace('net') is not null
          or not exists(select from public.joueurs where pseudo='Fixture Player')))
     or (select count(*) from pg_tables where schemaname in ('public','app_private'))<>13
     or (select count(*) from pg_tables where schemaname='mpp_essai')<>17
     or exists(select from mpp_essai.profils)
     or exists(select from pg_roles where rolname='mpp_serveur_essai')
     or exists(select from pg_proc where pronamespace='mpp_essai'::regnamespace and prosecdef)
     or exists(select from pg_class where relnamespace='mpp_essai'::regnamespace
               and relkind='r' and not (relrowsecurity and relforcerowsecurity)) then
    raise exception 'Base de simulation privée attendue';
  end if;
  if to_regnamespace('mpp_socle') is not null then
    perform mpp_maintenance.integrite();
    if (select count(*) from cron.job where command='select 1')<>5
       or exists(select from public.joueurs) or exists(select from mpp_continuite.banc)
       or not exists(select from mpp_socle.continuite)
    then raise exception 'Socle de répétition attendu'; end if;
  end if;
end;
$controle$;

create role mpp_serveur_essai nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
grant usage on schema mpp_essai to mpp_serveur_essai;
grant select on mpp_essai.administration, mpp_essai.horloge, mpp_essai.sessions,
  mpp_essai.profils, mpp_essai.jeux, mpp_essai.preuves, mpp_essai.demandes,
  mpp_essai.decisions_grade, mpp_essai.liaisons, mpp_essai.retours, mpp_essai.cycles,
  mpp_essai.examens, mpp_essai.mp_simules, mpp_essai.disponibilites, mpp_essai.competitions,
  mpp_essai.creneaux, mpp_essai.effectif, mpp_essai.eligibles, mpp_essai.statistiques
  to mpp_serveur_essai;
grant insert on mpp_essai.sessions, mpp_essai.profils, mpp_essai.jeux, mpp_essai.preuves,
  mpp_essai.demandes, mpp_essai.decisions_grade, mpp_essai.liaisons, mpp_essai.retours,
  mpp_essai.examens, mpp_essai.mp_simules, mpp_essai.disponibilites to mpp_serveur_essai;
grant update on mpp_essai.horloge, mpp_essai.profils, mpp_essai.jeux, mpp_essai.preuves,
  mpp_essai.demandes, mpp_essai.retours, mpp_essai.cycles, mpp_essai.disponibilites,
  mpp_essai.competitions to mpp_serveur_essai;
-- SELECT FOR SHARE exige un privilège de mise à jour. La politique refuse
-- toute modification des sessions et de l’administrateur par la couche HTTP.
grant update (unique_ligne) on mpp_essai.administration to mpp_serveur_essai;
grant update (revoquee) on mpp_essai.sessions to mpp_serveur_essai;

do $autoriser_controle$
begin
  if to_regnamespace('mpp_socle') is not null then
    if to_regprocedure('mpp_socle.messages_prives(bytea,boolean,uuid)') is not null then
      grant usage on schema mpp_socle to mpp_serveur_essai;
      grant execute on function mpp_socle.messages_prives(bytea,boolean,uuid) to mpp_serveur_essai;
    end if;
    if to_regprocedure('mpp_socle.session_confirmee(bytea)') is not null then
      grant execute on function mpp_socle.session_confirmee(bytea) to mpp_serveur_essai;
    end if;
  end if;
end;
$autoriser_controle$;

do $politiques$
declare
  t regclass;
  f regprocedure;
begin
  for t in select oid::regclass from pg_class where relnamespace='mpp_essai'::regnamespace
      and relkind='r' and has_table_privilege('mpp_serveur_essai',oid,'SELECT') loop
    execute format('create policy lecture_banc on %s for select to mpp_serveur_essai
      using (session_user = ''postgres'')',t);
    if has_table_privilege('mpp_serveur_essai',t,'INSERT') then
      execute format('create policy ajout_banc on %s for insert to mpp_serveur_essai
        with check (session_user = ''postgres'' %s)',t,
        case when t='mpp_essai.sessions'::regclass then 'and not technique' else '' end);
    end if;
    if has_any_column_privilege('mpp_serveur_essai',t,'UPDATE') then
      execute format('create policy modification_banc on %s for update to mpp_serveur_essai
        using (session_user = ''postgres'') with check (session_user = ''postgres'' and %L)',t,
        has_table_privilege('mpp_serveur_essai',t,'UPDATE'));
    end if;
  end loop;
  -- trancher appelle avancer dans la même transaction. Aucun endpoint
  -- de changement de l'horloge n'est proposé aux clients.
  for f in select oid::regprocedure from pg_proc where pronamespace='mpp_essai'::regnamespace
      and proname in ('identifier','droits','inscrire','demander','decider','statuer_grade','suspendre',
        'cible_confirmation','avancer','proposer','trancher','reconfirmer','conservation','demander_retour',
        'decider_retour','regler_competition','verifier_choix','repondre','feuille','regler_delais') loop
    execute format('grant execute on function %s to mpp_serveur_essai',f);
  end loop;
  if exists(select from pg_class c join pg_namespace n on c.relnamespace=n.oid
    where n.nspname in ('public','app_private') and c.relkind='r'
      and has_table_privilege('mpp_serveur_essai',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')) then
    raise exception 'Accès inattendu au schéma de référence';
  end if;
end;
$politiques$;
commit;
