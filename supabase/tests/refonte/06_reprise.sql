-- Réactivation et retour sans secondaire. Émetteur WoT simulé, aucun droit
-- d'émettre les preuves accordé au navigateur. Les deux preuves sont distinctes.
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

alter table mpp_essai.profils
  add column suspendu_le timestamptz,
  add column reexamen_le timestamptz,
  add check (case when etat='suspendu' then suspendu_le is not null
    and reexamen_le is not null and reexamen_le>suspendu_le
    else suspendu_le is null and reexamen_le is null end);
create table mpp_essai.retours (
  id uuid primary key default gen_random_uuid(),
  ordre bigint generated always as identity unique,
  profil uuid not null references mpp_essai.profils,
  revision bigint not null,
  titulaire uuid not null unique references mpp_essai.preuves,
  preuve uuid not null unique references mpp_essai.preuves,
  cycle uuid references mpp_essai.cycles,
  phase_origine text,
  etat text not null default 'attente' check(etat in ('attente','accepte','refuse','annule')),
  motif text,
  par_admin boolean not null default false,
  officier uuid references mpp_essai.profils,
  decision timestamptz,
  check (titulaire<>preuve and officier is distinct from profil),
  check (etat<>'refuse' or (motif is not null and length(motif)<=300 and motif ~ '[^[:space:]]')),
  check ((etat in ('accepte','refuse'))=(decision is not null)),
  check (case when decision is null then not par_admin and officier is null
              else par_admin=(officier is null) end)
);
create unique index retour_unique on mpp_essai.retours(profil) where etat='attente';

create function mpp_essai.historiser_suspension() returns trigger
language plpgsql security invoker set search_path='' as $f$
begin
  if new.etat='suspendu' then
    -- Fixer le réexamen lors de la suspension, y compris si la durée change ensuite.
    select instant, instant+make_interval(hours=>24*jours_conservation)
      into strict new.suspendu_le,new.reexamen_le from mpp_essai.horloge;
    update mpp_essai.retours set etat='annule' where profil=new.id and etat='attente';
    update mpp_essai.cycles set phase='interrompu',reste=null
      where profil=new.id and phase in ('remplacement','examen','recours');
  else
    new.suspendu_le:=null;
    new.reexamen_le:=null;
  end if;
  return new;
end;
$f$;
create trigger noter_suspension before update of etat on mpp_essai.profils
  for each row when (new.etat<>old.etat) execute function mpp_essai.historiser_suspension();

-- Le dépassement du délai marque les dossiers à examiner, sans effacement.
create function mpp_essai.conservation(p_session bytea)
returns table (profil uuid,depuis timestamptz,reexaminer_le timestamptz,a_revoir boolean)
language plpgsql security invoker set search_path='' set timezone='UTC' as $f$
begin
  if not (mpp_essai.identifier(p_session)).technique then
    raise exception 'Administration requise' using errcode='42501';
  end if;
  return query select p.id,p.suspendu_le,p.reexamen_le,h.instant>=p.reexamen_le
    from mpp_essai.profils p cross join mpp_essai.horloge h where p.etat='suspendu';
end;
$f$;

create function mpp_essai.demander_retour(p_titulaire uuid,p_preuve uuid) returns uuid
language plpgsql security invoker set search_path='' as $f$
declare
  h mpp_essai.horloge%rowtype;
  p mpp_essai.profils%rowtype;
  j mpp_essai.jeux%rowtype;
  c mpp_essai.cycles%rowtype;
  source_jeu mpp_essai.preuves%rowtype;
  cible mpp_essai.preuves%rowtype;
  resultat uuid;
begin
  select * into strict h from mpp_essai.horloge for update;
  if h.pause then raise exception 'Pause' using errcode='P7201'; end if;
  update mpp_essai.preuves set utilisee_a=clock_timestamp()
    where id=p_titulaire and nature='titulaire' and utilisee_a is null and expire_a>clock_timestamp()
    returning * into source_jeu;
  if not found then raise exception 'Titulaire à vérifier' using errcode='P7102'; end if;
  update mpp_essai.preuves set utilisee_a=clock_timestamp()
    where id=p_preuve and nature='retour' and profil=source_jeu.profil
      and utilisee_a is null and expire_a>clock_timestamp() returning * into cible;
  if not found then raise exception 'Preuve à renouveler' using errcode='P7102'; end if;
  select * into p from mpp_essai.profils where id=cible.profil and etat in ('actif','suspendu') for update;
  select * into j from mpp_essai.jeux where sujet=source_jeu.sujet and profil=p.id and principal for share;
  if not found or (p.etat='actif' and j.dans_clan) then
    raise exception 'Retour indisponible' using errcode='42501';
  end if;
  if j.dans_clan and cible.sujet<>j.sujet then
    raise exception 'Identité originale requise' using errcode='42501';
  end if;
  if exists(select from mpp_essai.jeux where sujet=cible.sujet and profil<>p.id) then
    raise exception 'Identité indisponible' using errcode='P7104';
  end if;
  if not j.dans_clan then
    select * into c from mpp_essai.cycles where profil=p.id and ancien=j.sujet
      order by ordre desc limit 1 for update;
    if not found or c.phase not in ('remplacement','hors_delai','interrompu') then
      raise exception 'Dossier indisponible' using errcode='P7202';
    end if;
    update mpp_essai.cycles set phase='recours',reste=greatest(interval '0',echeance-h.utile)
      where id=c.id;
  end if;
  insert into mpp_essai.retours(profil,revision,titulaire,preuve,cycle,phase_origine)
    values(p.id,p.revision,p_titulaire,p_preuve,c.id,c.phase) returning id into resultat;
  return resultat;
exception when unique_violation then
  raise exception 'Retour déjà demandé' using errcode='P7104';
end;
$f$;

create function mpp_essai.decider_retour(p_session bytea,p_id uuid,p_accepter boolean,p_motif text default null)
returns void language plpgsql security invoker set search_path='' as $f$
declare
  a mpp_essai.acteur;
  h mpp_essai.horloge%rowtype;
  r mpp_essai.retours%rowtype;
  p mpp_essai.profils%rowtype;
  j mpp_essai.jeux%rowtype;
  candidat mpp_essai.preuves%rowtype;
  meme boolean;
begin
  if p_accepter is null or (p_accepter and p_motif is not null)
    or (not p_accepter and (p_motif is null or p_motif !~ '[^[:space:]]' or length(p_motif)>300)) then
    raise exception 'Décision invalide' using errcode='22023';
  end if;
  select * into strict h from mpp_essai.horloge for update;
  if h.pause then raise exception 'Pause' using errcode='P7201'; end if;
  select * into r from mpp_essai.retours where id=p_id and etat='attente' for update;
  if not found then raise exception 'Demande indisponible' using errcode='P7103'; end if;
  perform from mpp_essai.profils where id=r.profil or
    id=(select profil from mpp_essai.sessions where empreinte=sha256(p_session)) order by id for update;
  select * into p from mpp_essai.profils where id=r.profil and revision=r.revision and etat in ('actif','suspendu');
  if not found then raise exception 'Profil à réexaminer' using errcode='P7103'; end if;
  select * into strict j from mpp_essai.jeux where profil=p.id and principal for update;
  select * into strict candidat from mpp_essai.preuves where id=r.preuve and profil=p.id and nature='retour';
  meme:=candidat.sujet=j.sujet;
  if (r.cycle is null and (not meme or p.etat<>'suspendu')) or
    (r.cycle is not null and not exists(select from mpp_essai.cycles
      where id=r.cycle and ancien=j.sujet and profil=p.id and phase='recours')) then
    raise exception 'Demande caduque' using errcode='P7103';
  end if;
  a:=mpp_essai.identifier(p_session);
  if not a.technique and (a.profil=p.id or a.grade>3 or
      a.grade>=least(p.grade,j.grade_wot,candidat.grade_wot,
        (select grade_wot from mpp_essai.jeux where sujet=candidat.sujet))) then
    raise exception 'Décision interdite' using errcode='42501';
  end if;
  if p_accepter then
    if meme then
      update mpp_essai.jeux set dans_clan=true,grade_wot=candidat.grade_wot where sujet=j.sujet;
    else
      -- Le nouveau jeu ne devient que secondaire. La décision sur le
      -- changement du principal demeure une opération distincte.
      insert into mpp_essai.jeux(sujet,profil,principal,grade_wot)
        values(candidat.sujet,p.id,false,candidat.grade_wot)
        on conflict(sujet) do update set dans_clan=true,grade_wot=excluded.grade_wot
          where mpp_essai.jeux.profil=p.id and not mpp_essai.jeux.principal;
      if not found then raise exception 'Identité indisponible' using errcode='P7104'; end if;
    end if;
    update mpp_essai.profils set etat='actif',revision=revision+1,
      grade=case when meme then greatest(grade,candidat.grade_wot) else grade end,
      strateur=strateur and (not meme or candidat.grade_wot<=4) where id=p.id;
  end if;
  if r.cycle is not null then
    update mpp_essai.cycles set
      phase=case when p_accepter and meme then 'termine' when p_accepter then 'remplacement' else r.phase_origine end,
      debut_delai=h.utile,echeance=h.utile+case when p_accepter and r.phase_origine<>'remplacement'
        then make_interval(hours=>h.heures_remplacement) else greatest(reste,interval '12 hours') end,
      candidat=null,reste=null where id=r.cycle;
  end if;
  update mpp_essai.retours set etat=case when p_accepter then 'accepte' else 'refuse' end,
    motif=btrim(p_motif),decision=h.instant,officier=a.profil,par_admin=a.technique where id=r.id;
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
