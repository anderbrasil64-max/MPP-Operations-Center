-- Prototype privé, sans ordonnanceur externe. L'horloge n'est modifiable
-- que par le banc de tests. Les échéances utilisent le temps hors pause.
\set ON_ERROR_STOP on
begin;
set local search_path = '';
set local statement_timeout = '15s';
do $controle$
begin
  if current_database() !~ '^mpp_comptes_[0-9]+_[0-9a-f]{10}$'
     or session_user<>'postgres' or current_user<>session_user
     or to_regnamespace('supabase_migrations') is not null
     or to_regnamespace('cron') is not null or to_regnamespace('net') is not null
     or to_regnamespace('mpp_essai') is null
     or exists(select from mpp_essai.profils) then
    raise exception 'Base jetable initialisée et vide attendue';
  end if;
end;
$controle$;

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

create table mpp_essai.cycles (
  id uuid primary key default gen_random_uuid(),
  profil uuid not null references mpp_essai.profils,
  ordre bigint generated always as identity unique,
  ancien uuid not null references mpp_essai.jeux,
  candidat uuid references mpp_essai.jeux check (candidat<>ancien),
  phase text not null default 'remplacement' check (phase in
    ('remplacement','examen','recours','confirmation','termine','expire','hors_delai','interrompu')),
  echeance timestamptz not null,
  reste interval,
  tentative integer not null default 0,
  check ((phase in ('examen','recours'))=(reste is not null)),
  check (phase not in ('examen','confirmation') or candidat is not null)
);
create unique index un_examen on mpp_essai.cycles(profil) where phase in ('remplacement','examen','recours');

create table mpp_essai.examens (
  cycle uuid references mpp_essai.cycles,
  tentative integer not null,
  candidat uuid not null references mpp_essai.jeux,
  accepte boolean not null,
  par_admin boolean not null,
  officier uuid references mpp_essai.profils,
  motif text,
  primary key (cycle,tentative),
  check (par_admin=(officier is null)),
  check (accepte or (motif is not null and motif ~ '[^[:space:]]' and length(motif)<=300))
);

create table mpp_essai.disponibilites (
  jeu uuid not null references mpp_essai.jeux,
  competition uuid, -- clé étrangère ajoutée par le modèle des compétitions
  debut timestamptz not null,
  cycle uuid references mpp_essai.cycles,
  etat text not null default 'prevue' check(etat in ('prevue','confirmee','annulee')),
  id bigint generated always as identity primary key
);
create unique index occupation on mpp_essai.disponibilites(jeu,debut) where etat<>'annulee';
-- Les messages sont des observations de test. Aucune adresse Discord n'est copiée.
create table mpp_essai.mp_simules (
  cycle uuid references mpp_essai.cycles,
  phase text not null check(phase in ('remplacement','confirmation')),
  seuil integer not null,
  emission timestamptz not null,
  texte text not null,
  primary key(cycle,phase,seuil)
);

-- Le verrou sur l'horloge sérialise les traitements dans ce petit banc
-- d'essai. Les dates de compétition restent en temps civil, même en pause.
-- Un deuxième changement approuvé n'efface ni la première demande ni son
-- échéance. Seul un principal validé pour le même titulaire peut la reprendre.
create function mpp_essai.cible_confirmation(p_cycle uuid) returns uuid
language sql stable security invoker set search_path='' as $f$
  select j.sujet from mpp_essai.cycles c join mpp_essai.jeux j on j.profil=c.profil
    and j.principal and j.dans_clan
  where c.id=p_cycle and c.phase='confirmation'
    and (j.sujet=c.candidat or exists(select from mpp_essai.cycles suivant
      join mpp_essai.examens x on x.cycle=suivant.id and x.accepte and x.candidat=j.sujet
      where suivant.profil=c.profil and suivant.ordre>c.ordre));
$f$;

create function mpp_essai.avancer(p_instant timestamptz,p_pause boolean default false)
returns void language plpgsql security invoker set search_path='' set timezone='UTC'
as $f$
declare
  h mpp_essai.horloge%rowtype;
  c mpp_essai.cycles%rowtype;
  seuil_mp integer;
  minutes_mp integer;
  contenu text;
begin
  select * into strict h from mpp_essai.horloge for update;
  if p_instant is null or not isfinite(p_instant) or p_instant<h.instant or p_pause is null then
    raise exception 'Horloge incohérente' using errcode='22023';
  end if;
  update mpp_essai.horloge
    set utile=utile+case when pause and geler then interval '0' else p_instant-instant end,
        instant=p_instant,pause=p_pause returning * into h;
  if h.pause then return; end if;
  for c in select * from mpp_essai.cycles where phase in ('remplacement','confirmation','examen')
           order by id for update loop
    perform from mpp_essai.profils where id=c.profil and etat='actif' for share;
    if not found and c.phase<>'confirmation' then
      update mpp_essai.cycles set phase='interrompu',reste=null where id=c.id;
      continue;
    end if;
    if c.phase='examen' then continue; end if;
    if c.echeance<=h.utile then
      if c.phase='confirmation' then
        update mpp_essai.disponibilites set etat='annulee'
          where cycle=c.id and jeu=c.ancien and debut>h.instant and etat<>'annulee';
      end if;
      update mpp_essai.cycles set phase=case when c.phase='confirmation' then 'expire' else 'hors_delai' end
        where id=c.id;
      continue;
    end if;
    if c.phase='confirmation' then
      if not exists(select from mpp_essai.disponibilites where cycle=c.id and jeu=c.ancien
        and debut>h.instant and etat<>'annulee') then
        update mpp_essai.cycles set phase='termine' where id=c.id;
        continue;
      end if;
      -- En cas de suspension ou de nouveau départ, l'échéance demeure,
      -- mais ne pas inciter à une action désormais interdite.
      if not exists(select from mpp_essai.eligibles e where e.id=c.profil)
        or mpp_essai.cible_confirmation(c.id) is null then continue; end if;
    end if;
    if (h.silence and extract(hour from h.instant at time zone 'Europe/Paris')<8)
       or not exists(select from mpp_essai.liaisons where profil=c.profil) then
      continue;
    end if;
    -- Si plusieurs seuils ont été franchis, retenir uniquement le plus urgent.
    -- Un refus peut rallonger le délai sans réarmer les anciens rappels.
    if c.phase='remplacement' then
      seuil_mp:=case when c.echeance-h.utile<=interval '4 hours' then 4
                     when c.echeance-h.utile<=interval '24 hours' then 24 else 0 end;
      contenu:='Ton principal a quitté le clan. Demande son remplacement dans MPP.';
    else
      seuil_mp:=case when c.echeance-h.utile<=interval '2 hours' then 2
                     when c.echeance-h.utile<=interval '12 hours' then 12 else 0 end;
      contenu:='Ton principal a changé. Reconfirme tes disponibilités dans MPP avant leur annulation.';
    end if;
    if seuil_mp>0 and not (seuil_mp=any(h.rappels)) then
      if exists(select from mpp_essai.mp_simules where cycle=c.id and phase=c.phase) then continue; end if;
      seuil_mp:=0;
    end if;
    if exists(select from mpp_essai.mp_simules m where m.cycle=c.id and m.phase=c.phase
      and (seuil_mp=0 or m.seuil between 1 and seuil_mp)) then continue; end if;
    minutes_mp:=ceil(extract(epoch from c.echeance-h.utile)/60)::integer;
    insert into mpp_essai.mp_simules(cycle,phase,seuil,emission,texte)
      values(c.id,c.phase,seuil_mp,h.instant,
        case when seuil_mp=0 then '' else 'Rappel · ' end || contenu ||
        ' Délai restant hors pause · ' ||
        case when minutes_mp>=60 then (minutes_mp/60)::text || ' h' else '' end ||
        case when minutes_mp>=60 and minutes_mp%60<>0 then ' ' else '' end ||
        case when minutes_mp%60<>0 then (minutes_mp%60)::text || ' min' else '' end || '.')
      on conflict do nothing;
  end loop;
end;
$f$;

-- Entrée du simulateur de registre WoT, non exposée aux joueurs.
create function mpp_essai.depart(p_jeu uuid) returns uuid
language plpgsql security invoker set search_path=''
as $f$
declare
  h mpp_essai.horloge%rowtype;
  j mpp_essai.jeux%rowtype;
  resultat uuid;
begin
  select * into strict h from mpp_essai.horloge for update;
  if h.pause then raise exception 'Pause' using errcode='P7201'; end if;
  select c.id into resultat from mpp_essai.cycles c join mpp_essai.jeux g on g.sujet=c.ancien
    where c.ancien=p_jeu and (not g.dans_clan or not g.principal) order by c.ordre desc limit 1;
  if found then return resultat; end if;
  perform from mpp_essai.profils where id=(select profil from mpp_essai.jeux where sujet=p_jeu)
    and etat='actif' for update;
  if not found then raise exception 'Profil indisponible' using errcode='P7202'; end if;
  update mpp_essai.jeux set dans_clan=false where sujet=p_jeu and principal and dans_clan returning * into j;
  if not found then raise exception 'Principal indisponible' using errcode='P7202'; end if;
  update mpp_essai.profils set revision=revision+1 where id=j.profil;
  insert into mpp_essai.cycles(profil,ancien,echeance)
    values(j.profil,p_jeu,h.utile+make_interval(hours=>h.heures_remplacement)) returning id into resultat;
  perform mpp_essai.avancer(h.instant);
  return resultat;
end;
$f$;

create function mpp_essai.proposer(p_session bytea,p_cycle uuid,p_jeu uuid,p_version integer)
returns integer language plpgsql security invoker set search_path=''
as $f$
declare
  h mpp_essai.horloge%rowtype;
  a mpp_essai.acteur;
  n integer;
begin
  select * into strict h from mpp_essai.horloge for update;
  if h.pause then raise exception 'Pause' using errcode='P7201'; end if;
  a:=mpp_essai.identifier(p_session);
  if a.technique then raise exception 'Profil joueur requis' using errcode='42501'; end if;
  perform from mpp_essai.jeux where sujet=p_jeu and profil=a.profil and not principal and dans_clan for share;
  if not found then raise exception 'Secondaire non autorisé' using errcode='42501'; end if;
  update mpp_essai.cycles set phase='examen',candidat=p_jeu,reste=echeance-h.utile,tentative=tentative+1
    where id=p_cycle and profil=a.profil and phase='remplacement' and echeance>h.utile
      and tentative=p_version returning tentative into n;
  if not found then raise exception 'Dossier indisponible' using errcode='P7202'; end if;
  return n;
end;
$f$;

create function mpp_essai.trancher(p_session bytea,p_cycle uuid,p_tentative integer,
  p_accepter boolean,p_motif text default null)
returns void language plpgsql security invoker set search_path='' set timezone='UTC'
as $f$
declare
  h mpp_essai.horloge%rowtype;
  c mpp_essai.cycles%rowtype;
  p mpp_essai.profils%rowtype;
  a mpp_essai.acteur;
  ancien_rang smallint;
  nouveau_rang smallint;
  concerne boolean;
begin
  if p_accepter is null or (not p_accepter and (p_motif is null or p_motif !~ '[^[:space:]]'
     or length(p_motif)>300)) or (p_accepter and p_motif is not null) then
    raise exception 'Décision invalide' using errcode='22023';
  end if;
  select * into strict h from mpp_essai.horloge for update;
  if h.pause then raise exception 'Pause' using errcode='P7201'; end if;
  select * into c from mpp_essai.cycles where id=p_cycle and phase='examen' and tentative=p_tentative for update;
  if not found then raise exception 'Dossier indisponible' using errcode='P7202'; end if;
  perform from mpp_essai.profils where id=c.profil
    or id=(select profil from mpp_essai.sessions where empreinte=sha256(p_session)) order by id for update;
  select * into p from mpp_essai.profils where id=c.profil and etat='actif';
  if not found then raise exception 'Profil indisponible' using errcode='P7202'; end if;
  select grade_wot into ancien_rang from mpp_essai.jeux
    where profil=p.id and sujet=c.ancien and principal and not dans_clan for update;
  select grade_wot into nouveau_rang from mpp_essai.jeux
    where profil=p.id and sujet=c.candidat and not principal and (dans_clan or not p_accepter) for update;
  if ancien_rang is null or nouveau_rang is null then
    raise exception 'Compte à réexaminer' using errcode='P7202';
  end if;
  a:=mpp_essai.identifier(p_session);
  if not a.technique and (a.profil=p.id or a.grade>3 or a.grade>=least(p.grade,ancien_rang,nouveau_rang)) then
    raise exception 'Décision interdite' using errcode='42501';
  end if;
  insert into mpp_essai.examens(cycle,tentative,candidat,accepte,par_admin,officier,motif)
    values(c.id,c.tentative,c.candidat,p_accepter,a.technique,a.profil,btrim(p_motif));
  if not p_accepter then
    update mpp_essai.cycles set phase='remplacement',candidat=null,
      echeance=h.utile+greatest(c.reste,interval '12 hours'),reste=null where id=c.id;
    return;
  end if;

  update mpp_essai.jeux set principal=false where sujet=c.ancien;
  update mpp_essai.jeux set principal=true where sujet=c.candidat;
  -- Jamais de promotion automatique. Une session antérieure ne peut pas
  -- confirmer les présences une fois le nouveau principal mis en place.
  update mpp_essai.profils set grade=greatest(grade,nouveau_rang),
    strateur=strateur and greatest(grade,nouveau_rang)=4,revision=revision+1 where id=p.id;
  update mpp_essai.disponibilites d set cycle=c.id
    where d.jeu=c.ancien and d.debut>h.instant and d.etat<>'annulee'
      and not exists(select from mpp_essai.cycles en_cours
        where en_cours.id=d.cycle and en_cours.phase='confirmation');
  concerne:=found;
  update mpp_essai.cycles set phase=case when concerne then 'confirmation' else 'termine' end,
    echeance=h.utile+make_interval(hours=>h.heures_confirmation),reste=null where id=c.id;
  perform mpp_essai.avancer(h.instant);
end;
$f$;

create function mpp_essai.reconfirmer(p_session bytea,p_cycle uuid,p_conserver boolean default false)
returns integer language plpgsql security invoker set search_path=''
as $f$
declare
  h mpp_essai.horloge%rowtype;
  a mpp_essai.acteur;
  c mpp_essai.cycles%rowtype;
  nombre integer;
  cible uuid;
begin
  select * into strict h from mpp_essai.horloge for update;
  if h.pause then raise exception 'Pause' using errcode='P7201'; end if;
  a:=mpp_essai.identifier(p_session);
  if a.technique or a.grade=11 then raise exception 'Présences interdites' using errcode='42501'; end if;
  select * into c from mpp_essai.cycles where id=p_cycle and phase='confirmation'
    and profil=a.profil and echeance>h.utile for update;
  cible:=mpp_essai.cible_confirmation(c.id);
  if cible is null then
    raise exception 'Confirmation indisponible' using errcode='P7202';
  end if;
  -- En cas de doublon historique, le joueur peut explicitement conserver
  -- son choix sur le nouveau principal. Une autre compétition reste bloquante.
  if p_conserver and cible<>c.ancien then
    update mpp_essai.disponibilites d set etat='annulee'
      where d.cycle=c.id and d.jeu=c.ancien and d.debut>h.instant and d.etat<>'annulee'
      and exists(select from mpp_essai.disponibilites b where b.jeu=cible and b.debut=d.debut
        and b.etat<>'annulee' and b.competition is not distinct from d.competition
        and not exists(select from mpp_essai.cycles autre where autre.id=b.cycle and autre.phase='confirmation'));
  end if;
  -- Sans choix explicite, un conflit laisse tout le lot inchangé.
  update mpp_essai.disponibilites set jeu=cible,etat='confirmee'
    where cycle=c.id and jeu=c.ancien and debut>h.instant and etat<>'annulee';
  get diagnostics nombre=row_count;
  update mpp_essai.cycles set phase='termine' where id=c.id;
  return nombre;
exception when unique_violation then
  raise exception 'Créneau déjà occupé sur le nouveau principal' using errcode='P7203';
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
revoke all on all functions in schema mpp_essai from public, anon, authenticated, service_role;
commit;
