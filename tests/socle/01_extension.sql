-- Transition du modèle expérimental uniquement sur la base de test de la phase 06.
-- Toute la transition se fait sous fermeture manuelle déjà validée.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '4s';
set local statement_timeout = '25s';
set local search_path = '';

do $isolement$
begin
  if current_database() !~ '^mpp_comptes_[0-9]+_[0-9a-f]{10}$'
     or session_user <> 'postgres' or current_user <> session_user
     or current_setting('server_version_num')::integer / 10000 <> 17
     or to_regnamespace('supabase_migrations') is not null
     or exists(select from pg_extension where extname in ('pg_cron','pg_net'))
     or to_regrole('mpp_serveur_essai') is not null
     or (select array_agg(jobname order by jobid) from cron.job)
          is distinct from array['mpp-a','mpp-b','mpp-c','mpp-d']::text[]
     or exists(select from cron.job where active is distinct from false or command is distinct from 'select 1')
     or not exists(select from app_private.release_state where phase=6 and release_name='alpha_0_13_0')
     or not exists(select from public.joueurs where pseudo='Fixture Player')
     or not exists(select from mpp_maintenance.etat where manuelle and operation is null)
     or not exists(select from mpp_continuite.banc where repetition and etat='actif')
     or (select count(*) from mpp_essai.profils where etat='actif')<>6
     or exists(select from mpp_essai.sessions where not revoquee)
     or exists(select from mpp_essai.horloge where pause)
  then raise exception 'Répétition isolée fermée requise'; end if;
  perform mpp_maintenance.autoriser_intervention(true);
end;
$isolement$;

-- Tables ordinaires, privées et journalisées. Le propriétaire n'a aucune
-- référence à un joueur. Les empreintes proviennent du pilote de vérification.
create schema mpp_socle;
revoke all on schema mpp_socle from public, anon, authenticated, service_role;
create table mpp_socle.proprietaire (
  unique_ligne boolean primary key default true check (unique_ligne),
  titulaire bytea not null check(octet_length(titulaire)=32),
  facteur bytea not null check(octet_length(facteur)=32 and facteur<>titulaire),
  secours bytea not null check(octet_length(secours)=32 and secours not in (titulaire,facteur)),
  reserve_hors_ligne bytea check(octet_length(reserve_hors_ligne)=32
    and reserve_hors_ligne not in (titulaire,facteur,secours)),
  etat text not null default 'actif' check(etat in ('actif','perte','double_perte','confirmation')),
  confirme_le timestamptz check(isfinite(confirme_le))
);
-- Liaison privée avec le protocole de récupération. La vue ne contient ni
-- données du clan ni profil joueur. Les écritures restent soumises au verrou.
create view mpp_socle.continuite with (security_invoker=true) as
  select unique_ligne as singleton,titulaire as proprietaire,facteur,secours,reserve_hors_ligne,etat
  from mpp_socle.proprietaire where confirme_le is not null with local check option;
create table mpp_socle.defis (
  empreinte bytea primary key check(octet_length(empreinte)=32),
  unique_ligne boolean not null default true references mpp_socle.proprietaire,
  revision bigint not null check(revision>0),
  debut timestamptz not null default clock_timestamp() check(isfinite(debut)),
  fin timestamptz not null,
  session_emise bytea unique check(octet_length(session_emise)=32),
  consomme_par xid8,
  check((consomme_par is null)=(session_emise is null)),
  check(fin>debut and fin<=debut+interval '60 seconds')
);
create table mpp_socle.identites_wot (
  jeu uuid primary key references mpp_essai.jeux(sujet),
  region text not null check(region='EU'),
  sujet_externe text not null check(sujet_externe ~ '^[1-9][0-9]{0,18}$'),
  verifie_le timestamptz not null default clock_timestamp() check(isfinite(verifie_le)),
  unique(region,sujet_externe)
);
-- Une liaison remplacée ne peut hériter de l'accord de la précédente.
alter table mpp_essai.liaisons add constraint paire_liaison unique(profil,sujet);
create table mpp_socle.accords (
  profil uuid primary key,
  liaison uuid not null,
  autorise boolean not null default false,
  revision bigint not null default 1 check(revision>0),
  decide_le timestamptz not null default clock_timestamp() check(isfinite(decide_le)),
  foreign key(profil,liaison) references mpp_essai.liaisons(profil,sujet) on delete cascade
);
create table mpp_socle.remises (
  cycle uuid references mpp_essai.cycles,
  phase text not null check(phase in ('remplacement','confirmation')),
  seuil integer not null,
  liaison uuid not null,
  revision_accord bigint not null check(revision_accord>0),
  statut text not null default 'attente' check(statut in
    ('attente','en_cours','confirmee','a_verifier','annulee','refusee')),
  disponible_le timestamptz not null default clock_timestamp() check(isfinite(disponible_le)),
  echeance timestamptz not null check(isfinite(echeance)),
  primary key(cycle,phase,seuil),
  check(case when phase='remplacement' then seuil in (0,24,4) else seuil in (0,12,2) end)
);
create index remises_a_traiter on mpp_socle.remises(disponible_le) where statut='attente';

-- Désactiver l'ancien moyen d'entrée avant tout enrôlement privé.
update mpp_essai.administration set active=false;
create function mpp_socle.reserver_proprietaire(p_titulaire bytea,p_facteur bytea,p_secours bytea,p_reserve bytea)
returns void language plpgsql security invoker set search_path='' as $f$
begin
  if session_user<>'postgres' or current_user<>session_user
    or not exists(select from mpp_maintenance.etat where manuelle and operation is null
       and intervention=pg_current_xact_id_if_assigned())
    or exists(select from public.joueurs) or exists(select from mpp_essai.profils)
    or exists(select from mpp_essai.sessions) or exists(select from mpp_continuite.banc)
    or not exists(select from mpp_essai.administration where not active)
  then raise exception 'Enrôlement privé indisponible' using errcode='42501'; end if;
  insert into mpp_socle.proprietaire(titulaire,facteur,secours,reserve_hors_ligne)
    values(p_titulaire,p_facteur,p_secours,p_reserve);
end;
$f$;

-- La double vérification incombe au serveur privé. Aucun de ces appels
-- n'est une RPC cliente. Le défi et la session sont conservés par empreinte.
create function mpp_socle.ouvrir_proprietaire(p_defi bytea,p_titulaire bytea,p_facteur bytea,p_session bytea)
returns void language plpgsql security invoker set search_path='' as $f$
declare
  p mpp_socle.proprietaire%rowtype;
  a mpp_essai.administration%rowtype;
begin
  select * into p from mpp_socle.proprietaire
    where titulaire=p_titulaire and facteur=p_facteur and etat='actif' for update;
  if not found or p_session is null or octet_length(p_session)<>32
     or p_session in (p_titulaire,p_facteur,p_defi)
  then raise exception 'Accès privé refusé' using errcode='42501'; end if;
  select * into strict a from mpp_essai.administration for update;
  if a.active is distinct from (p.confirme_le is not null) then
    raise exception 'Compte privé indisponible' using errcode='42501';
  end if;
  update mpp_socle.defis set session_emise=p_session,consomme_par=pg_current_xact_id()
    where empreinte=p_defi and revision=a.revision and consomme_par is null
      and debut<=clock_timestamp() and fin>clock_timestamp();
  if not found then raise exception 'Défi indisponible' using errcode='42501'; end if;
  if p.confirme_le is null then
    update mpp_socle.proprietaire set confirme_le=clock_timestamp();
    update mpp_essai.administration set active=true returning * into strict a;
  end if;
  update mpp_essai.sessions set revoquee=true where technique and not revoquee;
  insert into mpp_essai.sessions(empreinte,profil,technique,revision,expire_a)
    values(p_session,null,true,a.revision,clock_timestamp()+interval '15 minutes');
end;
$f$;

create function mpp_socle.verifier_session() returns trigger
language plpgsql security invoker set search_path='' as $f$
begin
  if tg_op='UPDATE' and old.revoquee and not new.revoquee then
    raise exception 'Révocation définitive' using errcode='42501';
  end if;
  if not new.technique then return new; end if;
  if (tg_op='INSERT' or new.empreinte is distinct from old.empreinte
      or not old.technique or new.revision<>old.revision or new.expire_a>old.expire_a)
    and not exists(
    select from mpp_socle.defis d join mpp_socle.proprietaire p using(unique_ligne)
      cross join mpp_essai.administration a
      where d.session_emise=new.empreinte and d.consomme_par=pg_current_xact_id_if_assigned()
        and p.confirme_le is not null and p.etat='actif' and a.active and a.revision=new.revision
        and new.expire_a<=clock_timestamp()+interval '15 minutes'
  ) then raise exception 'Défi privé requis' using errcode='42501'; end if;
  return new;
end;
$f$;
create trigger defier_proprietaire before insert or update of technique,empreinte,profil,revision,expire_a,revoquee
  on mpp_essai.sessions for each row execute function mpp_socle.verifier_session();

do $politiques$
declare t regclass;
begin
  for t in select oid::regclass from pg_class where relnamespace='mpp_socle'::regnamespace and relkind='r' loop
    execute format('alter table %s enable row level security',t);
    execute format('alter table %s force row level security',t);
  end loop;
end;
$politiques$;
revoke all on all tables in schema mpp_socle from public, anon, authenticated, service_role;
revoke all on all functions in schema mpp_socle from public, anon, authenticated, service_role;

-- Inventaire fermé. Le banc de continuité est protégé lui aussi, tant qu’il
-- existe dans la base de répétition. Aucun inventaire découvert à la volée.
create or replace function mpp_maintenance.cibles() returns regclass[]
language sql stable security invoker set search_path='' as $f$
  select array[
    'public.joueurs', 'public.competitions', 'public.dates_competition',
    'public.presences', 'public.journal_activite', 'public.rappels_presence_discord',
    'public.discord_link_requests', 'app_private.sessions', 'app_private.auth_attempts',
    'app_private.security_events', 'app_private.admin_operations', 'app_private.rappel_fragments',
    'app_private.release_state', 'mpp_essai.grades', 'mpp_essai.administration',
    'mpp_essai.profils', 'mpp_essai.preuves', 'mpp_essai.jeux',
    'mpp_essai.horloge', 'mpp_essai.decisions_grade', 'mpp_essai.liaisons',
    'mpp_essai.demandes', 'mpp_essai.sessions', 'mpp_essai.cycles',
    'mpp_essai.examens', 'mpp_essai.disponibilites', 'mpp_essai.mp_simules',
    'mpp_essai.retours', 'mpp_essai.competitions', 'mpp_essai.creneaux',
    'mpp_continuite.banc', 'mpp_socle.proprietaire', 'mpp_socle.defis',
    'mpp_socle.identites_wot', 'mpp_socle.accords', 'mpp_socle.remises'
  ]::regclass[];
$f$;

do $gardes$
declare cible regclass;
begin
  foreach cible in array (mpp_maintenance.cibles())[14:36] loop
    execute format('create trigger mpp_garde_maintenance before insert or update or delete or truncate
      on %s for each statement execute function mpp_maintenance.garder()', cible);
    execute format('alter table %s enable always trigger mpp_garde_maintenance', cible);
  end loop;
end;
$gardes$;

-- Un cinquième producteur fictif est enregistré à l’arrêt. Les quatre
-- empreintes et états d’avant fermeture restent intacts.
insert into cron.job(jobid,jobname,active) values(5,'mpp-e',false);
insert into mpp_maintenance.planification(jobid,empreinte,active_avant)
  select ident,resume,false from mpp_maintenance.taches() where ident=5;

create or replace function mpp_maintenance.integrite() returns void
language plpgsql security invoker set search_path='' as $f$
declare noms regclass[] := mpp_maintenance.cibles();
begin
  if current_user<>'postgres' or session_user<>current_user then
    raise exception 'Canal privé requis' using errcode='42501';
  end if;
  if cardinality(noms)<>36 or exists (
    select from pg_class c where c.relkind in ('r','p','f') and c.relnamespace in
      ('public'::regnamespace,'app_private'::regnamespace,'mpp_essai'::regnamespace,
       'mpp_continuite'::regnamespace,'mpp_socle'::regnamespace)
      and not (c.oid=any(noms))
  ) or (select count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid
      where c.oid=any(noms) and c.relkind='r' and c.relpersistence='p' and c.relowner='postgres'::regrole
        and (c.oid=any(noms[1:13]) or (c.relrowsecurity and c.relforcerowsecurity))
        and not t.tgisinternal and t.tgname='mpp_garde_maintenance' and t.tgqual is null
        and t.tgenabled='A' and t.tgtype=62 and t.tgfoid='mpp_maintenance.garder()'::regprocedure)<>36
  then raise exception 'Périmètre des tables à revoir' using errcode='P6201'; end if;
  if (select array_agg(jobname order by jobid) from cron.job)
      is distinct from array['mpp-a','mpp-b','mpp-c','mpp-d','mpp-e']::text[]
    or exists(select from cron.job where jobid not between 1 and 5 or active is null
       or database is distinct from current_database() or username is distinct from current_user
       or command is distinct from 'select 1')
  then raise exception 'Périmètre du simulateur à revoir' using errcode='P6202'; end if;
end;
$f$;

create or replace function mpp_maintenance.verifier_pause() returns void
language plpgsql security invoker set search_path='' as $f$
begin
  if (select count(*) from mpp_maintenance.planification)<>5 or exists (
    select from mpp_maintenance.planification p full join mpp_maintenance.taches() t on p.jobid=t.ident
    where p.jobid is null or t.ident is null or p.empreinte is distinct from t.resume
       or t.actif is distinct from false
  ) then raise exception 'Pause incohérente' using errcode='P6203'; end if;
end;
$f$;

-- Une intervention reste possible pour résoudre une remise incertaine.
-- Ni le vidage ni la dernière levée de fermeture ne peuvent l’ignorer.
create function mpp_socle.verifier_files() returns void
language plpgsql security invoker set search_path='' as $f$
begin
  if exists(select from net.http_request_queue)
    or exists(select from public.rappels_presence_discord where statut='en_cours')
    or exists(select from app_private.rappel_fragments where statut='en_cours')
    or exists(select from mpp_socle.remises where statut in ('en_cours','a_verifier'))
  then raise exception 'Travaux en attente de vérification' using errcode='P6207'; end if;
end;
$f$;

create function mpp_socle.controler_reprise() returns trigger
language plpgsql security invoker set search_path='' as $f$
begin
  if (old.manuelle or old.operation is not null) and not new.manuelle and new.operation is null then
    perform mpp_socle.verifier_files();
    if not exists(select from mpp_socle.proprietaire p
        join mpp_essai.administration a using(unique_ligne) where confirme_le is not null and p.etat='actif' and a.active)
    then raise exception 'Premier accès privé non confirmé' using errcode='P6210'; end if;
  end if;
  return new;
end;
$f$;
create trigger controler_reprise before update on mpp_maintenance.etat
  for each row execute function mpp_socle.controler_reprise();
alter table mpp_maintenance.etat enable always trigger controler_reprise;
revoke all on all functions in schema mpp_socle from public, anon, authenticated, service_role;
revoke all on all functions in schema mpp_maintenance from public, anon, authenticated, service_role;
select mpp_maintenance.integrite();
select mpp_maintenance.verifier_pause();
commit;
