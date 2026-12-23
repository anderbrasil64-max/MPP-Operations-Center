-- Uniquement pour la base jetable du serveur de démonstration.
\set ON_ERROR_STOP on
begin;
set local search_path = '';
set local statement_timeout = '15s';

do $controle$
begin
  if current_database() !~ '^mpp_comptes_[0-9]+_[a-f0-9]{10}$'
     or session_user <> 'postgres' or current_user <> session_user
     or to_regnamespace('supabase_migrations') is not null
     or to_regnamespace('cron') is not null or to_regnamespace('net') is not null
     or exists (select from pg_extension where extname in ('pg_cron','pg_net'))
     or not exists (select from app_private.release_state
                    where release_name='alpha_0_13_0' and phase=6)
     or not exists (select from public.joueurs where pseudo='Fixture Player')
     or exists (select from mpp_essai.profils)
     or exists (select from mpp_essai.sessions)
     or (select count(*) from mpp_essai.administration)<>1 then
    raise exception 'Installation réservée au modèle de test vide après la phase 06';
  end if;
end;
$controle$;

-- Aucun droit du rôle HTTP. Les seules références des joueurs sont celles
-- des fixtures. Aucune session ni preuve en clair ne survit au serveur.
create schema mpp_continuite;
revoke all on schema mpp_continuite from public, anon, authenticated, service_role;
create table mpp_continuite.banc (
  singleton boolean primary key default true check (singleton),
  proprietaire bytea not null check (octet_length(proprietaire)=32),
  facteur bytea not null check (octet_length(facteur)=32),
  secours bytea not null check (octet_length(secours)=32),
  reserve_hors_ligne bytea check (octet_length(reserve_hors_ligne)=32),
  etat text not null default 'actif' check (etat in ('actif','perte','double_perte','confirmation')),
  -- La démo classique fournit Guide et sa coupe. La répétition démarre
  -- sans officier, sans compétition et sans session préattribuée.
  repetition boolean not null default false,
  guide uuid references mpp_essai.jeux(sujet),
  coupe uuid references mpp_essai.competitions(id),
  joueurs jsonb not null check (jsonb_typeof(joueurs)='array'),
  check (case when repetition then guide is null and jsonb_array_length(joueurs)=6
              else guide is not null and coupe is not null and jsonb_array_length(joueurs)=2 end),
  check (proprietaire<>facteur and proprietaire<>secours and facteur<>secours),
  check (reserve_hors_ligne is null or reserve_hors_ligne not in (proprietaire,facteur,secours))
);
revoke all on mpp_continuite.banc from public, anon, authenticated, service_role;
alter table mpp_continuite.banc enable row level security;
alter table mpp_continuite.banc force row level security;
create trigger pause_banc before insert or update or delete or truncate on mpp_continuite.banc
  for each statement execute function mpp_essai.verifier_pause();
commit;
