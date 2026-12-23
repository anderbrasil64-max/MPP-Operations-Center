-- File de remise privée. Aucune adresse de messagerie ni aucun appel externe.
\set ON_ERROR_STOP on
begin;
set local search_path='';
set local lock_timeout='4s';
set local statement_timeout='25s';
do $controle$
begin
  if current_database() !~ '^mpp_comptes_[0-9]+_[a-f0-9]{10}$'
     or session_user<>'postgres' or current_user<>session_user
     or to_regnamespace('supabase_migrations') is not null
     or exists(select from pg_extension where extname in ('pg_cron','pg_net'))
     or to_regrole('mpp_serveur_essai') is not null
     or (select count(*) from cron.job where command='select 1')<>5
     or not exists(select from app_private.release_state where phase=6 and release_name='alpha_0_13_0')
     or exists(select from public.joueurs) or exists(select from mpp_essai.profils)
     or exists(select from mpp_socle.remises) or exists(select from mpp_socle.accords)
     or not exists(select from mpp_socle.proprietaire where etat='actif' and confirme_le is not null)
  then raise exception 'Socle isolé vide requis'; end if;
  perform mpp_maintenance.integrite();
end;
$controle$;

-- Un simple numéro de révision pourrait être réutilisé après une déliaison.
alter table mpp_socle.accords add column version uuid not null default gen_random_uuid();
alter table mpp_socle.remises
  add column version_accord uuid not null,
  add column essai uuid unique,
  add column reserve_le timestamptz,
  add column tentatives integer not null default 0 check(tentatives between 0 and 4),
  add constraint etat_remise check (
    (statut='en_cours')=(essai is not null) and (essai is null)=(reserve_le is null));

-- Uniquement ces déclencheurs et le réglage personnel franchissent la
-- frontière vers le schéma privé. Aucun accès aux tables depuis le rôle HTTP.
create function mpp_socle.sans_accord() returns trigger
language plpgsql security definer set search_path='' as $f$
begin
  insert into mpp_socle.accords(profil,liaison) values(new.profil,new.sujet);
  return new;
end;
$f$;
create trigger sans_accord after insert on mpp_essai.liaisons
  for each row execute function mpp_socle.sans_accord();

-- La version sert uniquement à détecter une vue périmée. Le profil provient
-- toujours de la session, y compris si un autre onglet a révoqué l'accord.
create function mpp_socle.messages_prives(p_session bytea,p_actif boolean,p_version uuid)
returns table(actif boolean,edition uuid)
language plpgsql security definer set search_path='' as $f$
declare
  a mpp_essai.acteur;
  accord mpp_socle.accords%rowtype;
begin
  if (p_actif is null)<>(p_version is null) then
    raise exception 'Choix incomplet' using errcode='22023'; end if;
  if p_actif is not null then
    perform from mpp_essai.horloge where not pause for update;
    if not found then raise exception 'En pause' using errcode='P7401'; end if;
  end if;
  a:=mpp_essai.identifier(p_session);
  if a.technique or a.profil is null then raise insufficient_privilege; end if;
  select * into accord from mpp_socle.accords where profil=a.profil for share;
  if not found then raise insufficient_privilege; end if;
  if p_actif is not null then
    if accord.version<>p_version then raise exception 'Choix périmé' using errcode='P7401'; end if;
    if accord.autorise<>p_actif then
      update mpp_socle.remises set statut='annulee'
        where version_accord=accord.version and statut='attente';
      update mpp_socle.accords set autorise=p_actif,revision=revision+1,version=gen_random_uuid(),
        decide_le=clock_timestamp() where profil=a.profil returning * into strict accord;
    end if;
  end if;
  return query select accord.autorise,accord.version;
end;
$f$;
revoke all on function mpp_socle.messages_prives(bytea,boolean,uuid) from public,anon,authenticated,service_role;

-- L'avis et l'autorisation de remise sont enregistrés atomiquement.
-- Sans accord au moment de l'avis, aucune remise rétroactive.
create function mpp_socle.planifier_mp() returns trigger
language plpgsql security definer set search_path='' as $f$
begin
  insert into mpp_socle.remises(cycle,phase,seuil,liaison,revision_accord,version_accord,disponible_le,echeance)
    select c.id,c.phase,new.seuil,a.liaison,a.revision,a.version,h.utile,c.echeance
    from mpp_essai.cycles c join mpp_socle.accords a using(profil)
    join mpp_essai.profils p on p.id=c.profil cross join mpp_essai.horloge h
    where c.id=new.cycle and c.phase=new.phase and a.autorise and p.etat='actif'
      and not h.pause and h.utile<c.echeance and h.instant=new.emission
    on conflict(cycle,phase,seuil) do nothing;
  return new;
end;
$f$;
create trigger planifier_mp after insert on mpp_essai.mp_simules
  for each row execute function mpp_socle.planifier_mp();

-- Un seul lot court à la fois, sans conserver de transaction pendant le
-- transport. Le temps utile suit la règle de pause des présences.
create function mpp_socle.prelever_mp()
returns table(operation_id uuid,destinataire uuid,nature text,rappel integer,minutes integer)
language plpgsql security invoker set search_path='' as $f$
declare
  h mpp_essai.horloge%rowtype;
  r mpp_socle.remises%rowtype;
begin
  select * into strict h from mpp_essai.horloge for update;
  if h.pause or exists(select from mpp_maintenance.etat where manuelle or operation is not null) then return; end if;
  -- Après un arrêt brutal, la réponse a pu être perdue. Pas de nouvel envoi.
  update mpp_socle.remises set statut='a_verifier',essai=null,reserve_le=null
    where statut='en_cours' and reserve_le<=h.utile-interval '5 minutes';
  for r in select * from mpp_socle.remises where statut='attente'
    order by echeance,disponible_le,cycle,phase,seuil for update loop
    if r.echeance<=h.utile or not exists(
      select from mpp_essai.cycles c join mpp_essai.profils p on p.id=c.profil
      join mpp_socle.accords a on a.profil=c.profil
      where c.id=r.cycle and c.phase=r.phase and c.echeance=r.echeance and p.etat='actif'
        and a.liaison=r.liaison and a.autorise and a.version=r.version_accord and a.revision=r.revision_accord
        and (c.phase='remplacement' or (mpp_essai.cible_confirmation(c.id) is not null
          and exists(select from mpp_essai.eligibles e where e.id=p.id)))
    ) or exists(
      select from mpp_essai.mp_simules m where m.cycle=r.cycle and m.phase=r.phase
        and m.seuil>0 and (r.seuil=0 or m.seuil<r.seuil)
    ) then
      update mpp_socle.remises set statut='annulee'
        where (cycle,phase,seuil)=(r.cycle,r.phase,r.seuil);
      continue;
    end if;
    if r.disponible_le>h.utile or (h.silence and extract(hour from h.instant at time zone 'Europe/Paris')<8)
      then continue; end if;
    update mpp_socle.remises set statut='en_cours',essai=gen_random_uuid(),reserve_le=h.utile,tentatives=tentatives+1
      where (cycle,phase,seuil)=(r.cycle,r.phase,r.seuil) returning essai into operation_id;
    destinataire:=r.liaison;
    nature:=r.phase;
    rappel:=r.seuil;
    minutes:=ceil(extract(epoch from r.echeance-h.utile)/60)::integer;
    return next;
    return;
  end loop;
end;
$f$;

-- Seule une limitation explicite avant acceptation autorise une reprise.
-- Le retour périmé d'un ancien essai ne peut acquitter un nouvel envoi.
create function mpp_socle.acquitter_mp(p_essai uuid,p_resultat text,p_secondes integer default null)
returns boolean language plpgsql security invoker set search_path='' as $f$
declare
  h mpp_essai.horloge%rowtype;
  r mpp_socle.remises%rowtype;
  suite text;
  prochaine timestamptz;
begin
  if p_essai is null or p_resultat is null or p_resultat not in ('recu','refus','incertain','limite')
    or (p_resultat='limite')<>(p_secondes is not null)
    or (p_secondes is not null and p_secondes not between 1 and 86400)
    then raise exception 'Résultat non reconnu' using errcode='22023'; end if;
  select * into strict h from mpp_essai.horloge for update;
  select * into r from mpp_socle.remises where essai=p_essai and statut='en_cours' for update;
  if not found then return false; end if;
  prochaine:=h.utile+make_interval(secs=>coalesce(p_secondes,0));
  suite:=case p_resultat
    when 'recu' then 'confirmee'
    when 'refus' then 'refusee'
    when 'incertain' then 'a_verifier'
    else case when prochaine<r.echeance and r.tentatives<4 and exists(
        select from mpp_socle.accords a where a.liaison=r.liaison and a.version=r.version_accord and a.autorise)
      then 'attente' else 'annulee' end end;
  update mpp_socle.remises set statut=suite,essai=null,reserve_le=null,disponible_le=prochaine
    where essai=p_essai;
  return true;
end;
$f$;

-- Arbitrage du pilote après contrôle hors bande. L'absence de preuve de
-- réception clôt sans renvoi et ne relance jamais une ancienne échéance.
create function mpp_socle.arbitrer_mp(p_cycle uuid,p_phase text,p_seuil integer,p_recu boolean)
returns boolean language plpgsql security invoker set search_path='' as $f$
begin
  if p_recu is null or p_cycle is null or p_phase is null or p_seuil is null then
    raise exception 'Conclusion incomplète' using errcode='22023'; end if;
  update mpp_socle.remises set statut=case when p_recu then 'confirmee' else 'annulee' end
    where cycle=p_cycle and phase=p_phase and seuil=p_seuil and statut='a_verifier';
  return found;
end;
$f$;
revoke all on all functions in schema mpp_socle from public,anon,authenticated,service_role;
select mpp_maintenance.integrite();
commit;
