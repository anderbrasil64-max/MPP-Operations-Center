-- Prototype privé, uniquement dans la base jetable du runner de tests.
-- Les preuves d’identité et les sessions proviennent d’un serveur simulé.
\set ON_ERROR_STOP on
begin;
set local search_path = '';
set local statement_timeout = '15s';

do $isolation$
begin
  if current_database() !~ '^mpp_comptes_[0-9]+_[0-9a-f]{10}$'
     or session_user <> 'postgres' or current_user <> session_user
     or to_regnamespace('supabase_migrations') is not null
     or to_regnamespace('cron') is not null or to_regnamespace('net') is not null
     or exists (select from pg_extension where extname in ('pg_cron','pg_net'))
     or not exists (select from app_private.release_state
                    where release_name='alpha_0_13_0' and phase=6)
     or not exists (select from public.joueurs where pseudo='Fixture Player') then
    raise exception 'Scénario de comptes réservé au runner local après la phase 06';
  end if;
end;
$isolation$;

create schema mpp_essai;
revoke all on schema mpp_essai from public, anon, authenticated, service_role;

-- Le rang 1 est le plus élevé.
create table mpp_essai.grades (
  rang smallint primary key check (rang between 1 and 11),
  libelle text not null unique
);
insert into mpp_essai.grades values
  (1,'Commandant'),(2,'Commandant en second'),(3,'Officier du personnel'),
  (4,'Officier de combat'),(5,'Officier du renseignement'),(6,'Quartier-maître'),
  (7,'Recruteur'),(8,'Officier subalterne'),(9,'Soldat'),(10,'Recrue'),(11,'Réserviste');

-- Le compte technique n'est jamais un profil joueur. Aucune inscription
-- ne peut le créer et aucun identifiant de connexion n'est initialisé ici.
create table mpp_essai.administration (
  unique_ligne boolean primary key default true check (unique_ligne),
  active boolean not null default true,
  revision bigint not null default 1 check (revision>0)
);
insert into mpp_essai.administration default values;

create function mpp_essai.invalider_administration() returns trigger
language plpgsql security invoker set search_path = ''
as $fonction$
begin
  new.revision:=old.revision+1;
  return new;
end;
$fonction$;
create trigger fin_sessions_techniques before update of active on mpp_essai.administration
  for each row when (new.active<>old.active)
  execute function mpp_essai.invalider_administration();

create table mpp_essai.profils (
  id uuid primary key default gen_random_uuid(),
  etat text not null default 'attente' check (etat in ('attente','actif','refuse','suspendu')),
  grade smallint not null default 11 references mpp_essai.grades,
  strateur boolean not null default false,
  revision bigint not null default 1 check (revision>0),
  check (etat not in ('attente','refuse') or grade=11),
  check (not strateur or grade=4)
);

-- Preuves émises par le simulateur de vérification, jamais par un rôle du site.
-- Une preuve secondaire ou Discord est liée au profil qui a initié le parcours.
create table mpp_essai.preuves (
  id uuid primary key default gen_random_uuid(),
  nature text not null check (nature in ('compte','secondaire','discord','titulaire','retour')),
  sujet uuid not null,
  profil uuid references mpp_essai.profils,
  grade_wot smallint references mpp_essai.grades,
  expire_a timestamptz not null default clock_timestamp()+interval '10 minutes',
  utilisee_a timestamptz,
  check ((nature='compte')=(profil is null)),
  check ((nature='discord')=(grade_wot is null))
);
create table mpp_essai.jeux (
  sujet uuid primary key,
  profil uuid not null references mpp_essai.profils,
  principal boolean not null,
  dans_clan boolean not null default true,
  grade_wot smallint not null references mpp_essai.grades
);
create unique index un_principal on mpp_essai.jeux(profil) where principal;

-- Horloge commune aux dérogations, aux changements de principal et aux présences.
-- Seul le banc de tests peut faire avancer cette horloge.
create table mpp_essai.horloge (
  singleton boolean primary key default true check(singleton),
  instant timestamptz not null default '2030-01-02 08:00:00+01',
  utile timestamptz not null default '2030-01-02 08:00:00+01',
  pause boolean not null default false,
  geler boolean not null default true,
  silence boolean not null default true,
  jours_conservation integer not null default 90 check(jours_conservation between 1 and 3650),
  rappels integer[] not null default array[24,4,12,2]
    check (rappels <@ array[24,4,12,2] and array_position(rappels,null) is null),
  heures_remplacement integer not null default 48 check (heures_remplacement between 1 and 720),
  heures_confirmation integer not null default 24 check (heures_confirmation between 1 and 720)
);
insert into mpp_essai.horloge default values;

-- Chaque décision porte sur une révision précise du profil. Le grade normal
-- est conservé pendant une dérogation et redevient applicable dès son terme.
create table mpp_essai.decisions_grade (
  profil uuid not null references mpp_essai.profils,
  revision bigint not null check (revision>0),
  primary key (profil,revision),
  nature text not null check (nature in ('promotion','temporaire','permanente','retrait')),
  grade_wot smallint not null references mpp_essai.grades,
  grade smallint not null references mpp_essai.grades,
  strateur boolean not null check (not strateur or grade=4),
  par_admin boolean not null,
  par_joueur uuid references mpp_essai.profils,
  motif text not null check (motif ~ '[^[:space:]]' and char_length(motif)<=300),
  decidee_a timestamptz not null default clock_timestamp(),
  debut_simule timestamptz not null,
  fin timestamptz,
  check (par_joueur is distinct from profil),
  check (par_admin=(par_joueur is null)),
  check (nature='promotion' or par_admin),
  check (case when nature='promotion' then grade=grade_wot
              when nature='retrait' then grade>=grade_wot else grade<grade_wot end),
  check ((nature='temporaire')=(fin is not null)),
  check (fin is null or (isfinite(fin) and fin>decidee_a))
);

-- Une baisse du rang principal fait aussi baisser le plafond déjà validé.
-- Son retour ultérieur au grade précédent ne rétablit pas les anciens droits.
-- Toute variation du principal exige aussi de réexaminer une dérogation.
create function mpp_essai.retrograder() returns trigger
language plpgsql security invoker set search_path = ''
as $fonction$
begin
  update mpp_essai.profils p
    set grade=greatest(p.grade,new.grade_wot),
        strateur=p.strateur and p.grade>=new.grade_wot, revision=p.revision+1
    where p.id=new.profil and (p.grade<new.grade_wot or exists (
      select from mpp_essai.decisions_grade d where d.profil=p.id and d.revision=p.revision
        and d.nature in ('temporaire','permanente')));
  return new;
end;
$fonction$;
create trigger reduction_grade after update of grade_wot on mpp_essai.jeux
  for each row when (new.principal and new.grade_wot<>old.grade_wot)
  execute function mpp_essai.retrograder();

create table mpp_essai.liaisons (
  profil uuid primary key references mpp_essai.profils,
  sujet uuid not null unique
);
create table mpp_essai.demandes (
  id uuid primary key default gen_random_uuid(),
  profil uuid not null references mpp_essai.profils,
  preuve uuid not null unique references mpp_essai.preuves,
  nature text not null check (nature in ('compte','secondaire','discord')),
  etat text not null default 'attente' check (etat in ('attente','validee','refusee','annulee')),
  creee_a timestamptz not null default clock_timestamp(),
  traitee_a timestamptz,
  par_admin boolean not null default false,
  par_joueur uuid references mpp_essai.profils,
  motif text check (motif ~ '[^[:space:]]' and char_length(btrim(motif)) between 1 and 300),
  check (par_joueur is distinct from profil),
  check (etat<>'refusee' or motif is not null),
  check ((etat='attente')=(traitee_a is null)),
  check (case when etat in ('validee','refusee') then par_admin<>(par_joueur is not null)
              else not par_admin and par_joueur is null end)
);
create unique index une_demande_en_attente on mpp_essai.demandes(profil,nature)
  where etat='attente';

create table mpp_essai.sessions (
  empreinte bytea primary key check (octet_length(empreinte)=32),
  profil uuid references mpp_essai.profils,
  technique boolean not null default false,
  revision bigint not null check (revision>0),
  expire_a timestamptz not null,
  revoquee boolean not null default false,
  check (technique=(profil is null))
);

-- Une seule ligne par joueur validé, uniquement grâce au principal.
-- Une baisse du grade WoT réduit les droits. Une promotion ne les élargit pas.
create view mpp_essai.effectif with (security_invoker=true) as
select p.id, case when j.dans_clan then coalesce(d.grade,greatest(p.grade,j.grade_wot))
                  else 11::smallint end as grade,
       j.dans_clan and coalesce(d.strateur,p.strateur and greatest(p.grade,j.grade_wot)=4) as strateur,
       l.profil is not null as discord_lie
from mpp_essai.profils p
join mpp_essai.jeux j on j.profil=p.id and j.principal
left join mpp_essai.decisions_grade d on d.profil=p.id and d.revision=p.revision
  and d.grade_wot=j.grade_wot and d.nature in ('temporaire','permanente')
  -- Le temps simulé peut raccourcir les droits, jamais prolonger la limite réelle.
  -- Le gel des délais de réponse des joueurs ne prolonge pas un privilège.
  and (d.fin is null or (d.fin>clock_timestamp() and
    (select instant from mpp_essai.horloge)-d.debut_simule < d.fin-d.decidee_a))
left join mpp_essai.liaisons l on l.profil=p.id
where p.etat='actif';

create view mpp_essai.promotions with (security_invoker=true) as
select e.id,p.revision,e.grade as grade_actuel,j.grade_wot as proposition
from mpp_essai.effectif e join mpp_essai.profils p on p.id=e.id
join mpp_essai.jeux j on j.profil=e.id and j.principal
where j.dans_clan and j.grade_wot<e.grade;

create view mpp_essai.eligibles with (security_invoker=true) as
select id,grade,strateur from mpp_essai.effectif where grade<11;

create view mpp_essai.statistiques with (security_invoker=true) as
select count(*) as membres, count(*) filter (where grade<11) as presences,
       count(*) filter (where discord_lie) as lies
from mpp_essai.effectif;

create type mpp_essai.acteur as (technique boolean, profil uuid, grade smallint);

-- Les verrous sont gardés jusqu'à la fin de la décision.
create function mpp_essai.identifier(p_session bytea) returns mpp_essai.acteur
language plpgsql volatile security invoker set search_path = ''
as $fonction$
declare
  s mpp_essai.sessions%rowtype;
  a mpp_essai.acteur;
begin
  if octet_length(p_session) is distinct from 32 then
    raise exception 'Session invalide' using errcode='P7101';
  end if;
  select * into s from mpp_essai.sessions where empreinte=sha256(p_session) for share;
  if not found or s.revoquee then
    raise exception 'Session invalide' using errcode='P7101';
  end if;
  if s.technique then
    perform from mpp_essai.administration where active and revision=s.revision for share;
    if not found then raise exception 'Session invalide' using errcode='P7101'; end if;
    a.technique:=true;
  else
    perform from mpp_essai.profils p join mpp_essai.jeux j on j.profil=p.id and j.principal
    where p.id=s.profil and p.etat='actif' and p.revision=s.revision
    for share of p,j;
    if not found then raise exception 'Session invalide' using errcode='P7101'; end if;
    select false,e.id,e.grade into strict a from mpp_essai.effectif e where e.id=s.profil;
  end if;
  if s.expire_a<=clock_timestamp() then
    raise exception 'Session expirée' using errcode='P7101';
  end if;
  return a;
end;
$fonction$;

create function mpp_essai.droits(p_session bytea) returns jsonb
language plpgsql volatile security invoker set search_path = ''
as $fonction$
declare a mpp_essai.acteur:=mpp_essai.identifier(p_session);
begin
  return jsonb_build_object(
    'administrer',a.technique,
    'valider',a.technique or a.grade<=3,
    'competitions',a.technique or a.grade<=4,
    'presences_generales',a.technique or a.grade<=4,
    'presence_personnelle',not a.technique and a.grade<11,
    'demander_discord',not a.technique,
    'secondaire',not a.technique and a.grade<11,
    'strateur',not a.technique and a.grade=4 and
      exists(select from mpp_essai.effectif where id=a.profil and strateur)
  );
end;
$fonction$;

-- Aucun grade n'est fourni par le demandeur. Une nouvelle preuve est nécessaire
-- pour redéposer une inscription refusée, et conserve le même profil.
create function mpp_essai.inscrire(p_preuve uuid) returns uuid
language plpgsql volatile security invoker set search_path = ''
as $fonction$
declare
  preuve_jeu mpp_essai.preuves%rowtype;
  cible uuid;
  demande uuid;
begin
  update mpp_essai.preuves set utilisee_a=clock_timestamp()
    where id=p_preuve and nature='compte' and utilisee_a is null and expire_a>clock_timestamp()
    returning * into preuve_jeu;
  if not found then raise exception 'Preuve invalide' using errcode='P7102'; end if;

  select p.id into cible from mpp_essai.profils p
    join mpp_essai.jeux j on j.profil=p.id and j.principal
    where j.sujet=preuve_jeu.sujet and p.etat='refuse' for update of p,j;
  if found then
    update mpp_essai.profils set etat='attente', revision=revision+1 where id=cible;
    update mpp_essai.jeux set grade_wot=preuve_jeu.grade_wot where profil=cible and principal;
  else
    insert into mpp_essai.profils default values returning id into cible;
    insert into mpp_essai.jeux(sujet,profil,principal,grade_wot)
      values (preuve_jeu.sujet,cible,true,preuve_jeu.grade_wot);
  end if;
  insert into mpp_essai.demandes(profil,preuve,nature)
    values (cible,p_preuve,'compte') returning id into demande;
  return demande;
exception when unique_violation then
  raise exception 'Compte déjà réservé' using errcode='P7104';
end;
$fonction$;

create function mpp_essai.demander(p_session bytea,p_preuve uuid) returns uuid
language plpgsql volatile security invoker set search_path = ''
as $fonction$
declare
  a mpp_essai.acteur:=mpp_essai.identifier(p_session);
  attestation mpp_essai.preuves%rowtype;
  demande uuid;
begin
  if a.technique then raise exception 'Profil joueur requis' using errcode='42501'; end if;
  update mpp_essai.preuves set utilisee_a=clock_timestamp()
    where id=p_preuve and profil=a.profil and nature in ('discord','secondaire')
      and utilisee_a is null and expire_a>clock_timestamp()
    returning * into attestation;
  if not found then raise exception 'Preuve invalide' using errcode='P7102'; end if;
  if attestation.nature='secondaire' and a.grade=11 then
    raise exception 'Réserviste' using errcode='42501';
  end if;
  if (attestation.nature='discord' and exists (
        select from mpp_essai.liaisons where profil=a.profil or sujet=attestation.sujet))
    or (attestation.nature='secondaire' and exists (
        select from mpp_essai.jeux where sujet=attestation.sujet)) then
    raise exception 'Association indisponible' using errcode='P7104';
  end if;
  insert into mpp_essai.demandes(profil,preuve,nature)
    values (a.profil,p_preuve,attestation.nature) returning id into demande;
  return demande;
exception when unique_violation then
  raise exception 'Demande déjà en attente' using errcode='P7104';
end;
$fonction$;

-- Un seul décideur peut sortir une demande de l'état attente. La session,
-- les statuts et la hiérarchie sont relus après les attentes sur les verrous.
create function mpp_essai.decider(
  p_session bytea, p_demande uuid, p_accepter boolean,
  p_grade integer default null, p_strateur boolean default false, p_motif text default null
) returns void
language plpgsql volatile security invoker set search_path = ''
as $fonction$
declare
  a mpp_essai.acteur;
  d mpp_essai.demandes%rowtype;
  p mpp_essai.profils%rowtype;
  j mpp_essai.jeux%rowtype;
  preuve_cible mpp_essai.preuves%rowtype;
  rang_cible integer;
  rang_accorde integer;
begin
  if p_accepter is null or p_strateur is null
     or (not p_accepter and nullif(btrim(p_motif),'') is null)
     or (p_motif is not null and (p_motif !~ '[^[:space:]]'
         or char_length(btrim(p_motif)) not between 1 and 300))
     or octet_length(p_motif)>1200 then
    raise exception 'Décision ou motif invalide' using errcode='22023';
  end if;
  if octet_length(p_session) is distinct from 32 then
    raise exception 'Session invalide' using errcode='P7101';
  end if;
  select * into d from mpp_essai.demandes where id=p_demande for update;
  if not found then raise exception 'Demande indisponible' using errcode='P7103'; end if;

  -- Ordre commun même si deux officiers instruisent des demandes réciproques.
  perform from mpp_essai.profils
    where id=d.profil or id=(select profil from mpp_essai.sessions where empreinte=sha256(p_session))
    order by id for update;
  select * into strict p from mpp_essai.profils where id=d.profil;
  select * into strict j from mpp_essai.jeux where profil=d.profil and principal for share;
  select * into strict preuve_cible from mpp_essai.preuves
    where id=d.preuve and nature=d.nature and utilisee_a is not null for share;
  a:=mpp_essai.identifier(p_session);

  -- Protéger le plus élevé des grades actuel, vérifié et demandé. Le rang
  -- provisoire Réserviste ne donne aucun droit de validation supplémentaire.
  rang_cible:=least(p.grade,j.grade_wot,preuve_cible.grade_wot,
                    (select grade from mpp_essai.effectif where id=p.id));
  if not a.technique and (a.profil=p.id or a.grade>3 or a.grade>=rang_cible) then
    raise exception 'Décision interdite' using errcode='42501';
  end if;
  if d.etat<>'attente' or
     (d.nature='compte' and (p.etat<>'attente' or j.sujet<>preuve_cible.sujet)) or
     (d.nature<>'compte' and (p.etat<>'actif' or preuve_cible.profil is distinct from p.id)) then
    raise exception 'Demande indisponible' using errcode='P7103';
  end if;
  if (d.nature<>'compte' or not p_accepter) and (p_grade is not null or p_strateur) then
    raise exception 'Modification de grade hors inscription' using errcode='22023';
  end if;

  if d.nature='compte' then
    if p_accepter then
      rang_accorde:=coalesce(p_grade,j.grade_wot);
      if rang_accorde not between greatest(j.grade_wot,preuve_cible.grade_wot) and 11
         or (p_strateur and rang_accorde<>4) then
        raise exception 'Grade ou fonction non autorisé' using errcode='22023';
      end if;
      update mpp_essai.profils set etat='actif',grade=rang_accorde,
        strateur=p_strateur,revision=revision+1 where id=p.id;
    else
      update mpp_essai.profils set etat='refuse',revision=revision+1 where id=p.id;
    end if;
  elsif p_accepter and d.nature='discord' then
    insert into mpp_essai.liaisons(profil,sujet) values (p.id,preuve_cible.sujet);
  elsif p_accepter and d.nature='secondaire' then
    if not exists (select from mpp_essai.effectif where id=p.id and grade<11) then
      raise exception 'Réserviste' using errcode='42501';
    end if;
    insert into mpp_essai.jeux(sujet,profil,principal,grade_wot)
      values (preuve_cible.sujet,p.id,false,preuve_cible.grade_wot);
  end if;
  update mpp_essai.demandes
    set etat=case when p_accepter then 'validee' else 'refusee' end,
        traitee_a=clock_timestamp(), par_admin=a.technique, par_joueur=a.profil,
        motif=btrim(p_motif)
    where id=d.id;
exception when unique_violation then
  raise exception 'Association indisponible' using errcode='P7104';
end;
$fonction$;

-- Une promotion doit confirmer le rang exact observé sur le principal.
-- Déroger au-delà de ce rang exige une action distincte de l'administration.
create function mpp_essai.statuer_grade(
  p_session bytea, p_profil uuid, p_revision bigint, p_wot_lu integer,
  p_nature text, p_grade integer, p_motif text,
  p_fin timestamptz default null, p_strateur boolean default false
) returns void
language plpgsql volatile security invoker set search_path = ''
as $fonction$
declare
  a mpp_essai.acteur;
  cible mpp_essai.profils%rowtype;
  wot smallint;
  actuel smallint;
  accorde smallint;
  fonction_strateur boolean;
  instant timestamptz;
  debut_simule timestamptz;
begin
  if octet_length(p_session) is distinct from 32 then
    raise exception 'Session invalide' using errcode='P7101';
  end if;
  if p_nature is null or p_nature not in ('promotion','temporaire','permanente','retrait')
     or p_motif is null or p_motif !~ '[^[:space:]]' or char_length(p_motif)>300
     or p_strateur is null or (p_strateur and p_grade is distinct from 4)
     or (p_nature='temporaire')<>(p_fin is not null)
     or (p_nature='retrait')<>(p_grade is null) or p_grade not between 1 and 11 then
    raise exception 'Décision de grade invalide' using errcode='22023';
  end if;
  select h.instant into strict debut_simule from mpp_essai.horloge h for share;
  perform from mpp_essai.profils
    where id=p_profil or id=(select profil from mpp_essai.sessions where empreinte=sha256(p_session))
    order by id for update;
  select * into cible from mpp_essai.profils where id=p_profil and etat='actif';
  if not found or cible.revision is distinct from p_revision then
    raise exception 'Profil à réexaminer' using errcode='P7103';
  end if;
  select grade_wot into wot from mpp_essai.jeux where profil=p_profil and principal and dans_clan for share;
  if not found or wot is distinct from p_wot_lu then
    raise exception 'Grade à réexaminer' using errcode='P7103';
  end if;
  select grade into strict actuel from mpp_essai.effectif where id=p_profil;
  a:=mpp_essai.identifier(p_session);
  if not a.technique and (p_nature<>'promotion' or a.profil=p_profil
     or a.grade>3 or a.grade>=least(wot,actuel)) then
    raise exception 'Décision interdite' using errcode='42501';
  end if;
  instant:=clock_timestamp();
  if p_fin is not null and (not isfinite(p_fin) or p_fin<=instant) then
    raise exception 'Échéance invalide' using errcode='22023';
  end if;
  if p_nature='retrait' then
    if actuel>=wot then raise exception 'Aucune dérogation active' using errcode='P7103'; end if;
    accorde:=greatest(cible.grade,wot);
    fonction_strateur:=cible.strateur and accorde=4;
  else
    if actuel<wot or (p_nature='promotion' and (p_grade<>wot or p_grade>=actuel))
       or (p_nature<>'promotion' and p_grade>=wot) then
      raise exception 'Grade non autorisé' using errcode='22023';
    end if;
    accorde:=p_grade;
    fonction_strateur:=p_strateur;
  end if;
  update mpp_essai.profils
    set grade=case when p_nature='promotion' then accorde else grade end,
        strateur=case when p_nature='promotion' then fonction_strateur else strateur end,
        revision=revision+1 where id=p_profil;
  insert into mpp_essai.decisions_grade(profil,revision,nature,grade_wot,grade,strateur,
                                         par_admin,par_joueur,motif,decidee_a,debut_simule,fin)
    values(p_profil,cible.revision+1,p_nature,wot,accorde,fonction_strateur,
           a.technique,a.profil,btrim(p_motif),instant,debut_simule,p_fin);
end;
$fonction$;

-- Une suspension invalide toutes les sessions antérieures, y compris après
-- réactivation. Une demande annulée doit être recréée avec une nouvelle preuve.
create function mpp_essai.suspendre(p_session bytea,p_profil uuid) returns void
language plpgsql volatile security invoker set search_path = ''
as $fonction$
declare a mpp_essai.acteur;
begin
  perform from mpp_essai.demandes where profil=p_profil and etat='attente' order by id for update;
  perform from mpp_essai.profils where id=p_profil for update;
  a:=mpp_essai.identifier(p_session);
  if not a.technique then raise exception 'Administration requise' using errcode='42501'; end if;
  update mpp_essai.profils set etat='suspendu',revision=revision+1
    where id=p_profil and etat='actif';
  if not found then raise exception 'Profil indisponible' using errcode='P7103'; end if;
  update mpp_essai.demandes set etat='annulee',traitee_a=clock_timestamp()
    where profil=p_profil and etat='attente';
end;
$fonction$;

do $protection$
declare t regclass;
begin
  for t in select oid::regclass from pg_class
    where relnamespace='mpp_essai'::regnamespace and relkind='r'
  loop
    execute format('alter table %s enable row level security',t);
    execute format('alter table %s force row level security',t);
  end loop;
end;
$protection$;
revoke all on all tables in schema mpp_essai from public, anon, authenticated, service_role;
revoke all on all functions in schema mpp_essai from public, anon, authenticated, service_role;
revoke all on type mpp_essai.acteur from public, anon, authenticated, service_role;
commit;
