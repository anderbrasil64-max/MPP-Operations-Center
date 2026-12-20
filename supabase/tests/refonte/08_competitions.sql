-- Compétitions sur la base de scénarios uniquement. Les créneaux existants
-- sans compétition restent couverts par le parcours de reconfirmation.
\set ON_ERROR_STOP on
begin;
set local search_path = '';
set local statement_timeout = '15s';
do $controle$
begin
  if current_database() !~ '^mpp_comptes_[0-9]+_[0-9a-f]{10}$'
     or session_user <> 'postgres' or current_user <> session_user
     or to_regnamespace('supabase_migrations') is not null
     or to_regnamespace('cron') is not null or to_regnamespace('net') is not null
     or to_regnamespace('mpp_essai') is null
     or exists(select from mpp_essai.profils) then
    raise exception 'Base de tests vide et dédiée attendue';
  end if;
end;
$controle$;

create table mpp_essai.competitions (
  id uuid primary key default gen_random_uuid(),
  nom text not null check(length(nom) between 1 and 80 and nom ~ '[^[:space:]]'),
  ouverte boolean not null default false,
  discord boolean not null default false,
  portee text not null default 'competition' check(portee in ('competition','journee','creneau')),
  revision integer not null default 1 check(revision>0)
);
create table mpp_essai.creneaux (
  competition uuid references mpp_essai.competitions,
  debut timestamptz not null check(isfinite(debut)),
  primary key (competition,debut)
);
alter table mpp_essai.disponibilites add foreign key(competition,debut)
  references mpp_essai.creneaux;
create index inscrits on mpp_essai.disponibilites(competition,debut) where etat<>'annulee';

create function mpp_essai.creer_competition(p_session bytea,p_nom text,p_dates timestamptz[])
returns uuid language plpgsql security invoker set search_path='' as $f$
declare
  h mpp_essai.horloge%rowtype;
  evenement uuid;
begin
  select * into strict h from mpp_essai.horloge for update;
  if h.pause then raise exception 'Pause' using errcode='P7201'; end if;
  if not (mpp_essai.droits(p_session)->>'competitions')::boolean then
    raise exception 'Gestion interdite' using errcode='42501';
  end if;
  if p_nom is null or length(p_nom)>80 or p_nom !~ '[^[:space:]]'
    or p_dates is null or cardinality(p_dates) not between 1 and 200 or array_ndims(p_dates)<>1
    or exists(select from unnest(p_dates) d where d is null or not isfinite(d) or d<=h.instant)
    or cardinality(p_dates)<>(select count(distinct d) from unnest(p_dates) d) then
    raise exception 'Calendrier invalide' using errcode='22023';
  end if;
  insert into mpp_essai.competitions(nom) values(btrim(p_nom)) returning id into evenement;
  insert into mpp_essai.creneaux(competition,debut) select evenement,d from unnest(p_dates) d;
  return evenement;
end;
$f$;

-- Un seul compte par personne sur la période choisie, y compris si une
-- journée locale traverse minuit UTC. Un changement de règle ne réécrit rien.
create function mpp_essai.verifier_choix(p_evenement uuid,p_portee text) returns void
language plpgsql security invoker set search_path='' as $f$
begin
  if exists(select from mpp_essai.disponibilites d join mpp_essai.jeux j on j.sujet=d.jeu
    where d.competition=p_evenement and d.etat<>'annulee'
      and (j.dans_clan or d.debut>(select instant from mpp_essai.horloge))
    group by j.profil,case when p_portee='journee' then (d.debut at time zone 'Europe/Paris')::date end,
      case when p_portee='creneau' then d.debut end
    having count(distinct d.jeu)>1) then
    raise exception 'Plusieurs comptes pour la période choisie' using errcode='P7301';
  end if;
end;
$f$;

create function mpp_essai.regler_competition(p_session bytea,p_evenement uuid,p_revision integer,
  p_ouverte boolean,p_discord boolean,p_portee text) returns void
language plpgsql security invoker set search_path='' as $f$
declare
  h mpp_essai.horloge%rowtype;
begin
  select * into strict h from mpp_essai.horloge for update;
  if h.pause then raise exception 'Pause' using errcode='P7201'; end if;
  if not (mpp_essai.droits(p_session)->>'competitions')::boolean then
    raise exception 'Gestion interdite' using errcode='42501';
  end if;
  if p_ouverte is null or p_discord is null or p_portee is null or
     p_portee not in ('competition','journee','creneau') then
    raise exception 'Règles invalides' using errcode='22023';
  end if;
  perform from mpp_essai.competitions where id=p_evenement and revision=p_revision for update;
  if not found then raise exception 'Compétition modifiée' using errcode='P7302'; end if;
  perform mpp_essai.verifier_choix(p_evenement,p_portee);
  update mpp_essai.competitions set portee=p_portee,ouverte=p_ouverte,discord=p_discord,
    revision=revision+1 where id=p_evenement;
end;
$f$;

-- La demande inclut l'ancien choix affiché pour refuser une écriture périmée.
-- Seuls les comptes déjà approuvés et liés au titulaire sont sélectionnables.
create function mpp_essai.repondre(p_session bytea,p_evenement uuid,p_revision integer,
  p_debut timestamptz,p_ancien uuid,p_jeu uuid) returns void
language plpgsql security invoker set search_path='' as $f$
declare
  h mpp_essai.horloge%rowtype;
  a mpp_essai.acteur;
  e mpp_essai.competitions%rowtype;
  ancien uuid;
begin
  select * into strict h from mpp_essai.horloge for update;
  if h.pause then raise exception 'Pause' using errcode='P7201'; end if;
  a:=mpp_essai.identifier(p_session);
  if a.technique or a.grade=11 then raise exception 'Présences interdites' using errcode='42501'; end if;
  select * into e from mpp_essai.competitions where id=p_evenement and revision=p_revision and ouverte
    and exists(select from mpp_essai.creneaux where competition=p_evenement and debut=p_debut and debut>h.instant)
    for share;
  if not found then raise exception 'Créneau indisponible' using errcode='P7302'; end if;
  if p_jeu is not null then
    perform from mpp_essai.jeux where sujet=p_jeu and profil=a.profil and dans_clan for share;
    if not found then raise exception 'Compte interdit' using errcode='42501'; end if;
  end if;
  if exists(select from mpp_essai.cycles where profil=a.profil and phase='confirmation') then
    raise exception 'Reconfirmation nécessaire' using errcode='P7303';
  end if;
  if exists(select from mpp_essai.disponibilites d join mpp_essai.jeux j on j.sujet=d.jeu
      where j.profil=a.profil and d.debut=p_debut and d.etat<>'annulee'
        and d.competition is distinct from p_evenement) then
    raise exception 'Autre engagement sur ce créneau' using errcode='P7304';
  end if;
  select d.jeu into ancien from mpp_essai.disponibilites d join mpp_essai.jeux j on j.sujet=d.jeu
    where j.profil=a.profil and d.debut=p_debut and d.competition=p_evenement and d.etat<>'annulee'
    for update of d;
  if ancien is distinct from p_ancien or ancien is not distinct from p_jeu then
    raise exception 'Choix périmé ou identique' using errcode='P7302';
  end if;
  update mpp_essai.disponibilites set etat='annulee' where jeu=ancien and debut=p_debut;
  if p_jeu is not null then
    insert into mpp_essai.disponibilites(jeu,debut,competition) values(p_jeu,p_debut,p_evenement);
  end if;
  perform mpp_essai.verifier_choix(p_evenement,e.portee);
end;
$f$;

-- La liaison obligatoire est un signalement pour les officiers. Les
-- personnes suspendues et les réservistes ne comptent pas dans le résultat.
create function mpp_essai.feuille(p_session bytea,p_evenement uuid)
returns table (debut timestamptz,personne uuid,jeu uuid,discord_manquant boolean,a_confirmer boolean)
language plpgsql security invoker set search_path='' as $f$
begin
  if not (mpp_essai.droits(p_session)->>'presences_generales')::boolean then
    raise exception 'Consultation interdite' using errcode='42501';
  end if;
  return query select d.debut,p.id,d.jeu,e.discord and not p.discord_lie,
      coalesce(c.phase='confirmation' and c.ancien=d.jeu,false)
    from mpp_essai.disponibilites d join mpp_essai.jeux j on j.sujet=d.jeu
    join mpp_essai.effectif p on p.id=j.profil and p.grade<11
    join mpp_essai.competitions e on e.id=d.competition
    left join mpp_essai.cycles c on c.id=d.cycle
    where d.competition=p_evenement and d.etat<>'annulee'
      and (j.dans_clan or (c.phase='confirmation' and c.ancien=d.jeu));
end;
$f$;

do $protection$
declare t regclass;
begin
  for t in select oid::regclass from pg_class where relnamespace='mpp_essai'::regnamespace
    and relkind='r' and not relforcerowsecurity loop
    execute format('alter table %s enable row level security',t);
    execute format('alter table %s force row level security',t);
  end loop;
end;
$protection$;
revoke all on all tables in schema mpp_essai from public, anon, authenticated, service_role;
revoke all on all sequences in schema mpp_essai from public, anon, authenticated, service_role;
revoke all on all functions in schema mpp_essai from public, anon, authenticated, service_role;
commit;
