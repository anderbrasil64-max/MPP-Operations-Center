-- Cadre de la démonstration exclusivement. Toutes les tables applicatives
-- privées utilisent l'horloge de test, sans accès à un ordonnanceur.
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

alter table mpp_essai.horloge add column version_regles integer not null default 1 check(version_regles>0);

create function mpp_essai.regler_delais(p_session bytea,p_revision integer,
  p_changement integer,p_confirmation integer,p_conservation integer,
  p_gel boolean,p_silence boolean,p_rappels integer[]) returns void
language plpgsql security invoker set search_path='' as $f$
declare
  h mpp_essai.horloge%rowtype;
begin
  select * into strict h from mpp_essai.horloge for update;
  if h.pause then raise exception 'Pause' using errcode='P7201'; end if;
  if not (mpp_essai.identifier(p_session)).technique then
    raise exception 'Administration requise' using errcode='42501';
  end if;
  if p_revision is distinct from h.version_regles then
    raise exception 'Réglages modifiés' using errcode='P7103';
  end if;
  if p_changement is null or p_changement not between 1 and 720
    or p_confirmation is null or p_confirmation not between 1 and 720
    or p_conservation is null or p_conservation not between 1 and 3650
    or p_silence is null or p_gel is null or p_rappels is null or array_ndims(p_rappels)>1
    or not (p_rappels <@ array[24,4,12,2])
    or cardinality(p_rappels)<>(select count(distinct n) from unnest(p_rappels) n) then
    raise exception 'Réglages invalides' using errcode='22023';
  end if;
  -- Les échéances déjà attribuées ne sont jamais recalculées.
  update mpp_essai.horloge set heures_remplacement=p_changement,heures_confirmation=p_confirmation,
    jours_conservation=p_conservation,geler=p_gel,silence=p_silence,rappels=p_rappels,
    version_regles=version_regles+1;
end;
$f$;

-- Un onglet ouvert avant la pause ne doit pas pouvoir modifier les données.
-- Le verrou partagé accompagne chaque écriture jusqu'à la fin de sa transaction.
-- Seul le pilote du banc peut faire avancer l'horloge et en sortir.
create function mpp_essai.verifier_pause() returns trigger
language plpgsql security invoker set search_path='' as $f$
declare
  arretee boolean;
begin
  select pause into strict arretee from mpp_essai.horloge for share;
  if arretee then raise exception 'Pause' using errcode='P7201'; end if;
  return null;
end;
$f$;

do $proteger$
declare t regclass;
begin
  for t in select oid::regclass from pg_class where relnamespace='mpp_essai'::regnamespace
    and relkind='r' and relname<>'horloge' loop
    execute format('create trigger pause_essai before insert or update or delete or truncate on %s
      for each statement execute function mpp_essai.verifier_pause()',t);
  end loop;
end;
$proteger$;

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
