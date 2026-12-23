-- Après la phase 06 et le verrou de maintenance, dans une fenêtre fermée.
-- Aucun rattachement, attribution ou changement de compte à l'installation.
begin;
set local search_path = '';
set local lock_timeout = '4s';
set local statement_timeout = '25s';

do $pre$
begin
  if current_user <> 'postgres' or session_user <> current_user
    or not exists(select from app_private.release_state where release_name='alpha_0_13_0' and phase=6)
    or not exists(select from mpp_maintenance.etat where manuelle and operation is null)
    or cardinality(mpp_maintenance.cibles()) <> 13
    or exists(select from app_private.sessions where revoque_a is null
              and expire_a>clock_timestamp() and inactivite_expire_a>clock_timestamp())
    then raise exception 'Installation sous maintenance et sans session active requise'; end if;
  perform mpp_maintenance.integrite();
  perform mpp_maintenance.verifier_pause();
  perform mpp_maintenance.verifier_arret_cron();
end;
$pre$;

create schema mpp_wg;
revoke all on schema mpp_wg from public, anon, authenticated, service_role;
create table mpp_wg.liens (
  joueur bigint primary key references public.joueurs(id) on delete restrict,
  compte bigint not null unique check(compte between 1 and 9999999999),
  clan bigint not null check(clan between 1 and 9999999999),
  dossier uuid not null unique default gen_random_uuid(),
  etat text not null check(etat in ('attente','actif','refuse','absent')),
  wot smallint not null check(wot between 1 and 11),
  grade smallint not null default 11 check(grade between 1 and 11),
  revision integer not null default 1 check(revision>0),
  controle timestamptz not null,
  emission uuid,
  promotion_refusee boolean not null default false,
  check(grade>=wot and (etat='actif' or grade=11))
);
-- Les tickets à usage unique sont reliés au retour signé et à l'onglet
-- qui a ouvert la connexion. Les valeurs en clair ne sont jamais écrites.
create table mpp_wg.preuves (
  empreinte bytea primary key check(octet_length(empreinte)=32),
  onglet bytea not null check(octet_length(onglet)=32),
  defi bytea not null unique check(octet_length(defi)=32),
  reponse bytea not null unique check(octet_length(reponse)=32),
  compte bigint not null check(compte between 1 and 9999999999),
  pseudo text not null check(pseudo ~ '^[A-Za-z0-9_]{3,24}$'),
  clan bigint not null check(clan between 1 and 9999999999),
  rang smallint not null check(rang between 1 and 11),
  revision integer not null check(revision>=0),
  cree timestamptz not null default clock_timestamp(),
  utilise boolean not null default false
);
create index preuves_expiration on mpp_wg.preuves(cree);
create table mpp_wg.decisions (
  dossier uuid primary key,
  joueur bigint not null references mpp_wg.liens(joueur),
  officier bigint references mpp_wg.liens(joueur),
  motif text not null check(motif in ('validation','refus_dossier','promotion','rejet_promotion','sortie','retrogradation','retour')),
  avant smallint not null check(avant between 1 and 11),
  apres smallint not null check(apres between 1 and 11),
  decide timestamptz not null default clock_timestamp(),
  check(officier is distinct from joueur)
);
create index decisions_joueur on mpp_wg.decisions(joueur,decide);
alter table mpp_wg.liens enable row level security;
alter table mpp_wg.preuves enable row level security;
alter table mpp_wg.decisions enable row level security;
revoke all on all tables in schema mpp_wg from public, anon, authenticated, service_role;

-- Le garde existant vérifie aussi tout le nouveau périmètre à chaque transition.
create or replace function mpp_maintenance.cibles() returns regclass[]
language sql stable security invoker set search_path = '' as $liste$
 select array[
   'public.joueurs','public.competitions','public.dates_competition','public.presences',
   'public.journal_activite','public.rappels_presence_discord','public.discord_link_requests',
   'app_private.sessions','app_private.auth_attempts','app_private.security_events',
   'app_private.admin_operations','app_private.rappel_fragments','app_private.release_state',
   'mpp_wg.liens','mpp_wg.preuves','mpp_wg.decisions'
 ]::regclass[];
$liste$;
do $garde$
declare cible regclass;
begin
  foreach cible in array array['mpp_wg.liens','mpp_wg.preuves','mpp_wg.decisions']::regclass[] loop
    execute format('create trigger mpp_garde_maintenance before insert or update or delete or truncate on %s for each statement execute function mpp_maintenance.garder()',cible);
    execute format('alter table %s enable always trigger mpp_garde_maintenance',cible);
  end loop;
end;
$garde$;

create function mpp_wg.disponible() returns boolean language sql volatile security invoker set search_path='' as $f$
  select exists(select from mpp_maintenance.etat where not manuelle and operation is null);
$f$;

-- Un rôle de compatibilité n'est jamais une autorisation de cette API.
create function mpp_wg.role_site(r integer) returns text language sql immutable security invoker set search_path='' as $f$
  select case when r between 1 and 3 then 'Officier' when r=4 then 'Strateur'
    when r between 5 and 9 then 'Soldat' when r=10 then 'Recrue' else 'Réserviste' end;
$f$;

create function mpp_wg.invalider(cible bigint, raison text) returns void
language plpgsql security invoker set search_path='' as $f$
begin
  perform app_private.verrou_auth_joueur(cible);
  update app_private.sessions set revoque_a=clock_timestamp(),raison_revocation=raison
    where joueur_id=cible and revoque_a is null;
  update public.joueurs set auth_version=auth_version+1,derniere_modification=clock_timestamp()
    where id=cible;
end;
$f$;

-- Une absence confirmée vaut zéro. Une panne n'est jamais un grade.
-- Toute modification de l'autorité d'un joueur change sa révision.
create function mpp_wg.observer(numero bigint, cible_clan bigint, rang integer, attendu integer, date_lecture bigint)
returns text language plpgsql security invoker set search_path='' as $f$
declare
  l mpp_wg.liens%rowtype;
  nouveau integer;
  instant timestamptz:=to_timestamp(date_lecture/1000.0);
begin
  if rang is null or rang not between 0 and 11 or instant is null or
     instant not between clock_timestamp()-interval '30 seconds' and clock_timestamp()+interval '5 seconds'
    then return 'indisponible'; end if;
  select * into l from mpp_wg.liens where compte=numero and clan=cible_clan;
  if not found then return 'inconnu'; end if;
  perform app_private.verrou_auth_joueur(l.joueur);
  select * into strict l from mpp_wg.liens where compte=numero and clan=cible_clan for update;
  if attendu is distinct from l.revision or instant<l.controle then return 'conflit'; end if;
  if l.etat='absent' then return 'absent'; end if;
  if rang=0 then
    perform mpp_wg.invalider(l.joueur,'depart_clan');
    update public.joueurs set statut='Inactif',roles='Réserviste' where id=l.joueur;
    update mpp_wg.liens set etat='absent',grade=11,revision=revision+1,controle=instant,
        dossier=gen_random_uuid() where joueur=l.joueur;
    insert into mpp_wg.decisions(dossier,joueur,motif,avant,apres)
        values(l.dossier,l.joueur,'sortie',l.grade,11);
    return 'absent';
  end if;
  if l.wot=rang then
    update mpp_wg.liens set controle=instant where joueur=l.joueur;
    return l.etat;
  end if;
  nouveau:=greatest(rang,l.grade);
  perform mpp_wg.invalider(l.joueur,'changement_grade');
  update mpp_wg.liens set wot=rang,grade=nouveau,promotion_refusee=false,revision=revision+1,controle=instant,
      dossier=gen_random_uuid() where joueur=l.joueur;
  if nouveau<>l.grade then
    update public.joueurs set roles=mpp_wg.role_site(nouveau) where id=l.joueur;
    insert into mpp_wg.decisions(dossier,joueur,motif,avant,apres)
        values(l.dossier,l.joueur,'retrogradation',l.grade,nouveau);
  end if;
  return 'modifie';
end;
$f$;

-- Un code ou mot de passe historique ne suffit plus après le rattachement.
-- Seule l'insertion privée de la session réservée dans cette transaction passe.
create function mpp_wg.proteger_session() returns trigger
language plpgsql security invoker set search_path='' as $f$
begin
  if new.niveau<>'joueur' or not exists(select from mpp_wg.liens where joueur=new.joueur_id
       and emission=new.id and etat='actif')
    then raise exception 'Connexion Wargaming requise' using errcode='42501'; end if;
  return new;
end;
$f$;
create trigger mpp_session_wg before insert on app_private.sessions
  for each row execute function mpp_wg.proteger_session();

-- Lecture strictement interne. Un appelant ne peut choisir l'identité
-- de l'officier, ni fabriquer sa session via le rôle historique.
create function mpp_wg.acteur(empreinte_session bytea)
returns setof mpp_wg.liens language sql volatile security invoker set search_path='' as $f$
  select l.* from app_private.sessions s join public.joueurs j on j.id=s.joueur_id
    join mpp_wg.liens l on l.joueur=j.id
    where s.token_hash=empreinte_session and s.revoque_a is null and s.niveau='joueur'
      and s.expire_a>clock_timestamp() and s.inactivite_expire_a>clock_timestamp()
      and s.auth_version=j.auth_version and l.etat='actif' and j.statut='Actif'
      and j.roles=mpp_wg.role_site(l.grade);
$f$;

-- Ouverture uniquement après une seconde lecture signée, jamais sur le pseudo.
-- L'ancien code est vérifié ici, sans ouvrir de session historique.
create function mpp_wg.ouvrir(ticket bytea, navigateur bytea, ancien_code text, nouvelle bytea,
  lecture integer, date_lecture bigint)
returns text language plpgsql security invoker set search_path='' as $f$
declare
  p mpp_wg.preuves%rowtype;
  l mpp_wg.liens%rowtype;
  j public.joueurs%rowtype;
  issue uuid:=gen_random_uuid();
  instant timestamptz:=to_timestamp(date_lecture/1000.0);
  reponse text;
begin
  if not mpp_wg.disponible() then return 'maintenance'; end if;
  update mpp_wg.preuves set utilise=true where empreinte=ticket and onglet=navigateur and not utilise
    and cree>clock_timestamp()-interval '90 seconds' returning * into p;
  if not found or octet_length(nouvelle) is distinct from 32 then return 'refus'; end if;
  if instant is null or instant not between clock_timestamp()-interval '30 seconds' and clock_timestamp()+interval '5 seconds'
     or lecture is null or lecture not between 0 and 11 then return 'indisponible'; end if;
  perform pg_advisory_xact_lock(hashtextextended('identite-wg:'||p.compte::text,0));
  select * into l from mpp_wg.liens where compte=p.compte;
  if found then
    if l.clan<>p.clan or l.revision<>p.revision then return 'refus'; end if;
    reponse:=mpp_wg.observer(p.compte,p.clan,lecture,l.revision,date_lecture);
    if reponse='absent' and lecture>0 and lecture=p.rang and instant>=l.controle then
      update mpp_wg.liens set etat='attente',wot=lecture,grade=11,dossier=gen_random_uuid(),
        promotion_refusee=false,controle=instant,revision=revision+1 where joueur=l.joueur;
      insert into mpp_wg.decisions(dossier,joueur,motif,avant,apres) values(l.dossier,l.joueur,'retour',11,11);
      return 'attente';
    end if;
    if reponse<>'actif' then return reponse; end if;
    if lecture<>p.rang then return 'refus'; end if;
    select * into strict j from public.joueurs where id=l.joueur for update;
    if j.statut<>'Actif' or j.roles<>mpp_wg.role_site(l.grade) then return 'refus'; end if;
    update mpp_wg.liens set emission=issue where joueur=l.joueur;
    insert into app_private.sessions(id,token_hash,joueur_id,niveau,auth_version,expire_a,inactivite_expire_a)
      values(issue,nouvelle,l.joueur,'joueur',j.auth_version,clock_timestamp()+interval '2 hours',
          clock_timestamp()+interval '10 minutes');
    update mpp_wg.liens set emission=null where joueur=l.joueur;
    update public.joueurs set derniere_connexion=clock_timestamp() where id=l.joueur;
    return 'actif';
  end if;
  if lecture<>p.rang or p.revision<>0 then return 'refus'; end if;
  perform pg_advisory_xact_lock(hashtextextended('pseudo-wg:'||lower(p.pseudo),0));
  select * into j from public.joueurs where lower(btrim(pseudo))=lower(p.pseudo);
  if found then
    if ancien_code is null then return 'preuve_requise'; end if;
    perform app_private.verrou_auth_joueur(j.id);
    select * into strict j from public.joueurs where id=j.id for update;
    if lower(btrim(j.pseudo))<>lower(p.pseudo) or j.statut<>'Actif' or
      (select count(*) from public.joueurs where lower(btrim(pseudo))=lower(p.pseudo))<>1 or
      exists(select from mpp_wg.liens where joueur=j.id) or
      app_private.auth_verrouillee('joueur',j.id::text)
      then return 'refus'; end if;
    if octet_length(ancien_code) not between 1 and 256 or
      app_private.credential_valide(ancien_code,j.code_acces_hash) is not true then
      perform app_private.auth_echec('joueur',j.id::text);
      return 'refus';
    end if;
    perform app_private.auth_succes('joueur',j.id::text);
    perform mpp_wg.invalider(j.id,'reprise_wargaming');
    update public.joueurs set statut='Inactif',roles='Réserviste' where id=j.id;
  else
    if ancien_code is not null then return 'refus'; end if;
    insert into public.joueurs(pseudo,roles,statut) values(p.pseudo,'Réserviste','Inactif') returning * into j;
  end if;
  insert into mpp_wg.liens(joueur,compte,clan,etat,wot,controle)
    values(j.id,p.compte,p.clan,'attente',lecture,instant);
  return 'attente';
end;
$f$;

-- Un officier ne peut instruire que le dossier d'un subordonné, y compris
-- lorsque le rang proposé est plus élevé que le grade provisoire.
create function mpp_wg.file(empreinte_session bytea)
returns table(dossier uuid,pseudo text,grade smallint,wot smallint,revision integer)
language sql volatile security invoker set search_path='' as $f$
  select c.dossier,j.pseudo,c.grade,c.wot,c.revision from mpp_wg.acteur(empreinte_session) a
    join mpp_wg.liens c on a.clan=c.clan and a.joueur<>c.joueur
    join public.joueurs j on j.id=c.joueur
    where a.grade<=3 and a.grade<c.wot and a.grade<c.grade
      and a.controle>clock_timestamp()-interval '30 seconds'
      and (c.etat='attente' or (c.etat='actif' and c.wot<c.grade and not c.promotion_refusee))
    order by c.dossier;
$f$;

create function mpp_wg.decider(empreinte_session bytea, demande uuid, version_cible integer, accord boolean)
returns text language plpgsql security invoker set search_path='' as $f$
declare
  a mpp_wg.liens%rowtype;
  c mpp_wg.liens%rowtype;
  cible bigint;
  ident bigint;
  resultat text;
begin
  if accord is null or not mpp_wg.disponible() then return 'refus'; end if;
  select * into a from mpp_wg.acteur(empreinte_session);
  if not found or a.grade>3 then return 'refus'; end if;
  select joueur into cible from mpp_wg.liens where dossier=demande;
  if not found or a.joueur=cible then return 'refus'; end if;
  for ident in select unnest(array[a.joueur,cible]) order by 1 loop
    perform app_private.verrou_auth_joueur(ident);
  end loop;
  perform from mpp_wg.liens where joueur in (a.joueur,cible) order by joueur for update;
  select * into a from mpp_wg.acteur(empreinte_session);
  if not found then return 'refus'; end if;
  select * into c from mpp_wg.liens where joueur=cible and dossier=demande
     and revision=version_cible and controle>clock_timestamp()-interval '30 seconds';
  if not found or not exists(select from mpp_wg.file(empreinte_session) f where f.dossier=demande)
     then return 'refus'; end if;
  resultat:=case when c.etat='attente' then case when accord then 'validation' else 'refus_dossier' end
       else case when accord then 'promotion' else 'rejet_promotion' end end;
  if c.etat='attente' or accord then
    perform mpp_wg.invalider(c.joueur,'decision_officier');
    update public.joueurs set roles=mpp_wg.role_site(case when accord then c.wot else 11 end),
      statut=case when accord then 'Actif' else 'Inactif' end where id=c.joueur;
  end if;
  update mpp_wg.liens set grade=case when accord then c.wot else c.grade end,
      etat=case when accord then 'actif' when c.etat='attente' then 'refuse' else 'actif' end,
      promotion_refusee=not accord,revision=revision+1,dossier=gen_random_uuid() where joueur=c.joueur;
  insert into mpp_wg.decisions(dossier,joueur,officier,motif,avant,apres)
    values(c.dossier,c.joueur,a.joueur,resultat,c.grade,case when accord then c.wot else c.grade end);
  return resultat;
end;
$f$;
revoke all on all functions in schema mpp_wg from public, anon, authenticated, service_role;
select mpp_maintenance.integrite();
commit;
