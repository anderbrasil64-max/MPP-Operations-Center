-- Ce bloc unique exige une transaction technique déjà autorisée sur le
-- scénario exact de six profils. Aucun nom de cible n'est fourni par l'appelant.
do $repetition$
declare
  t regclass;
  identite record;
  intact boolean;
  nb int := 0;
  ids int := 0;
begin
  if current_database() !~ '^mpp_comptes_[0-9]+_[0-9a-f]{10}$'
     or session_user <> 'postgres' or current_user <> session_user
     or current_setting('server_version_num')::integer / 10000 <> 17
     or to_regnamespace('supabase_migrations') is not null
     or exists(select from pg_extension where extname in ('pg_cron','pg_net'))
     or to_regrole('mpp_serveur_essai') is not null
     or not exists(select from mpp_maintenance.etat where manuelle and operation is null
                   and intervention=pg_current_xact_id_if_assigned())
     or not exists(select from app_private.release_state where phase=6 and release_name='alpha_0_13_0')
     or not exists(select from public.joueurs where pseudo='Fixture Player')
     or not exists(select from mpp_continuite.banc where repetition and etat='actif')
     or (select count(*) from mpp_essai.profils)<>6
     or (select count(*) from mpp_socle.identites_wot)<>8
     or (select count(*) from mpp_socle.accords)<>6
     or (select count(*) from mpp_socle.remises)<>12
     or exists(select from mpp_essai.sessions where not revoquee)
     or exists(select from mpp_socle.proprietaire)
     or not exists(select from mpp_essai.administration where not active)
  then raise exception 'Répétition privée non reconnue' using errcode='P6211'; end if;
  perform mpp_maintenance.integrite();
  perform mpp_maintenance.verifier_pause();
  perform mpp_maintenance.verifier_arret_cron();
  perform mpp_socle.verifier_files();

  -- RESTRICT refuse une dépendance imprévue. L’inventaire du verrou ne
  -- détermine jamais les objets à vider. Le propriétaire est exclu.
  truncate table
    public.joueurs, public.competitions, public.dates_competition,
    public.presences, public.journal_activite, public.rappels_presence_discord,
    public.discord_link_requests, app_private.sessions, app_private.auth_attempts,
    app_private.security_events, app_private.admin_operations, app_private.rappel_fragments,
    mpp_essai.profils, mpp_essai.preuves, mpp_essai.jeux,
    mpp_essai.decisions_grade, mpp_essai.liaisons, mpp_essai.demandes,
    mpp_essai.sessions, mpp_essai.cycles, mpp_essai.examens,
    mpp_essai.disponibilites, mpp_essai.mp_simules, mpp_essai.retours,
    mpp_essai.competitions, mpp_essai.creneaux, mpp_continuite.banc,
    mpp_socle.defis, mpp_socle.identites_wot, mpp_socle.accords,
    mpp_socle.remises
    restart identity restrict;

  foreach t in array mpp_maintenance.cibles() loop
    if t=any(array['app_private.release_state','mpp_essai.grades','mpp_essai.administration',
                   'mpp_essai.horloge','mpp_socle.proprietaire']::regclass[]) then continue; end if;
    execute format('select not exists(select from %s)',t) into intact;
    if intact is not true then raise exception 'Données résiduelles'; end if;
    nb:=nb+1;
  end loop;
  for identite in select s.seqrelid::regclass as nom,s.seqstart from pg_sequence s
      join pg_class c on c.oid=s.seqrelid
      where c.relnamespace in ('public'::regnamespace,'app_private'::regnamespace,
        'mpp_essai'::regnamespace,'mpp_socle'::regnamespace,'mpp_continuite'::regnamespace)
  loop
    execute format('select not is_called and last_value=$1 from %s',identite.nom)
      into intact using identite.seqstart;
    if intact is not true then raise exception 'Identité non réinitialisée'; end if;
    ids:=ids+1;
  end loop;
  if ids<>10 or nb<>31 then raise exception 'Périmètre inattendu'; end if;
  perform mpp_maintenance.integrite();
  perform mpp_maintenance.verifier_pause();
end;
$repetition$;
