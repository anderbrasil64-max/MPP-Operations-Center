-- Schéma réduit aux colonnes nécessaires au contrat. Aucune adresse
-- de joueur, aucun secret TOTP et aucun envoi d'e-mail.
\set ON_ERROR_STOP on
begin;
set local search_path='';
do $controle$
begin
  if current_database() !~ '^mpp_comptes_[0-9]+_[a-f0-9]{10}$'
    or session_user<>'postgres' or current_user<>session_user
    or to_regnamespace('supabase_migrations') is not null or to_regnamespace('auth') is not null
    or exists(select from pg_extension where extname in ('pg_cron','pg_net'))
    or not exists(select from mpp_maintenance.etat where manuelle and operation is null)
    or exists(select from mpp_socle.proprietaire) or exists(select from mpp_essai.profils)
    or exists(select from public.joueurs) or exists(select from mpp_continuite.banc)
  then raise exception 'Copie jetable vide attendue'; end if;
  perform mpp_maintenance.integrite();
  perform mpp_maintenance.verifier_pause();
end;
$controle$;

create schema auth;
revoke all on schema auth from public, anon, authenticated, service_role;
create table auth.users(
  id uuid primary key default gen_random_uuid(),
  email text unique not null check(email like '%@example.invalid'),
  email_confirmed_at timestamptz, banned_until timestamptz, deleted_at timestamptz,
  is_anonymous boolean not null default false
);
create table auth.mfa_factors(
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users,
  status text not null, factor_type text not null, last_challenged_at timestamptz
);
create table auth.sessions(
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users,
  factor_id uuid references auth.mfa_factors, aal text, not_after timestamptz, created_at timestamptz
);
create table auth.mfa_amr_claims(
  session_id uuid not null references auth.sessions on delete cascade, authentication_method text not null,
  updated_at timestamptz not null, primary key(session_id,authentication_method)
);
revoke all on all tables in schema auth from public, anon, authenticated, service_role;
commit;
