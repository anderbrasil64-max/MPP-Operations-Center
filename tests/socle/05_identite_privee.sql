-- Contrat privé à répéter hors des migrations. Les UUID de session et
-- d'utilisateur sont ceux du fournisseur vérifié par le service de confiance.
-- Aucun client ne reçoit de droit d'appel ni d'accès aux tables Auth.
\set ON_ERROR_STOP on
begin;
set local search_path='';
do $controle$
begin
  if current_database() !~ '^mpp_comptes_[0-9]+_[a-f0-9]{10}$'
    or current_user<>'postgres' or session_user<>current_user
    or to_regnamespace('supabase_migrations') is not null
    or exists(select from pg_extension where extname in ('pg_cron','pg_net'))
    or not exists(select from mpp_maintenance.etat where manuelle and operation is null)
    or exists(select from mpp_socle.proprietaire) or exists(select from mpp_essai.profils)
    or exists(select from auth.users) or exists(select from mpp_continuite.banc)
  then raise exception 'Socle vierge et fermé requis'; end if;
  perform mpp_maintenance.autoriser_intervention(true);
end;
$controle$;

-- Pas de cascade depuis le fournisseur. Une révocation doit pouvoir être
-- constatée même quand les écritures de l'application sont suspendues.
alter table mpp_socle.proprietaire
  add column compte_auth uuid not null unique,
  add column facteur_auth uuid not null unique,
  add column adresse_attendue bytea not null check(octet_length(adresse_attendue)=32);
alter table mpp_socle.defis
  add column origine uuid not null,
  add column verification timestamptz not null check(isfinite(verification)),
  add constraint preuve_une_fois unique(origine,verification);

create function mpp_socle.identite_confirmee(p_identite uuid,p_origine uuid)
returns table (facteur uuid,adresse bytea,verification timestamptz)
language sql volatile security invoker set search_path='' as $f$
  select f.id,sha256(convert_to(lower(btrim(u.email)),'UTF8')),m.updated_at
  from auth.users u join auth.sessions s on s.user_id=u.id
  join auth.mfa_factors f on f.id=s.factor_id and f.user_id=u.id
  join auth.mfa_amr_claims m on m.session_id=s.id and m.authentication_method='totp'
  where u.id=p_identite and s.id=p_origine and u.email_confirmed_at<=clock_timestamp()
    and not u.is_anonymous and u.deleted_at is null and u.email is not null
    and (u.banned_until is null or u.banned_until<=clock_timestamp())
    and s.aal::text='aal2' and (s.not_after is null or s.not_after>clock_timestamp())
    and f.factor_type::text='totp' and f.status::text='verified'
    and f.last_challenged_at>=s.created_at and f.last_challenged_at<=clock_timestamp()
    and m.updated_at>=s.created_at and m.updated_at<=clock_timestamp()
    and m.updated_at>clock_timestamp()-interval '15 minutes';
$f$;

-- Premier rattachement par le canal d'intervention uniquement. L'adresse
-- attendue est fixée hors application. Aucun premier inscrit ne peut la choisir.
drop function mpp_socle.reserver_proprietaire(bytea,bytea,bytea,bytea);
create function mpp_socle.lier_direction(p_adresse bytea,p_identite uuid,p_origine uuid,
    p_secours bytea,p_reserve bytea)
returns void language plpgsql security invoker set search_path='' as $f$
declare v record;
begin
  if session_user<>'postgres' or current_user<>session_user
    or not exists(select from mpp_maintenance.etat where manuelle and operation is null
       and intervention=pg_current_xact_id_if_assigned())
    or exists(select from public.joueurs) or exists(select from mpp_essai.profils)
    or exists(select from mpp_essai.sessions) or exists(select from mpp_continuite.banc)
    or exists(select from mpp_socle.proprietaire)
    or not exists(select from mpp_essai.administration where not active)
    or p_reserve is null
  then raise exception 'Activation privée impossible' using errcode='42501'; end if;
  select * into v from mpp_socle.identite_confirmee(p_identite,p_origine)
    where adresse=p_adresse and verification>clock_timestamp()-interval '60 seconds';
  if not found then raise exception 'Activation privée impossible' using errcode='42501'; end if;
  insert into mpp_socle.proprietaire(titulaire,facteur,secours,reserve_hors_ligne,
      compte_auth,facteur_auth,adresse_attendue)
    values(sha256(uuid_send(p_identite)),sha256(uuid_send(v.facteur)),p_secours,p_reserve,
        p_identite,v.facteur,p_adresse);
end;
$f$;

create function mpp_socle.connexion_confirmee(p_identite uuid,p_origine uuid,p_defi bytea,p_session bytea)
returns void language plpgsql security invoker set search_path='' as $f$
declare v record;
begin
  select p.titulaire,p.facteur,i.verification into v
    from mpp_socle.proprietaire p
    cross join mpp_socle.identite_confirmee(p_identite,p_origine) i
    where p.compte_auth=p_identite and p.facteur_auth=i.facteur and p.adresse_attendue=i.adresse
      and p.etat='actif' and i.verification>clock_timestamp()-interval '60 seconds'
    for update of p;
  if not found then raise exception 'Connexion privée refusée' using errcode='42501'; end if;
  insert into mpp_socle.defis(empreinte,revision,debut,fin,origine,verification)
    select p_defi,revision,statement_timestamp(),statement_timestamp()+interval '60 seconds',
      p_origine,v.verification from mpp_essai.administration;
  perform mpp_socle.ouvrir_proprietaire(p_defi,v.titulaire,v.facteur,p_session);
exception when unique_violation then
  raise exception 'Connexion privée refusée' using errcode='42501';
end;
$f$;

-- Le rôle HTTP ne possède aucun accès aux lignes du fournisseur. Cette
-- fonction privée renvoie uniquement un booléen à la politique de lecture.
create function mpp_socle.session_confirmee(p_empreinte bytea)
returns boolean language sql volatile security definer set search_path='' as $f$
  select octet_length(p_empreinte)=32 and exists(
    select from mpp_socle.defis d join mpp_socle.proprietaire p using(unique_ligne)
    cross join lateral mpp_socle.identite_confirmee(p.compte_auth,d.origine) i
    where d.session_emise=p_empreinte and d.consomme_par is not null
      and p.etat='actif' and p.confirme_le is not null and p.facteur_auth=i.facteur
      and p.adresse_attendue=i.adresse and d.verification=i.verification
  );
$f$;
create policy direction_confirmee on mpp_essai.sessions as restrictive
  for select using(not technique or mpp_socle.session_confirmee(empreinte));

revoke all on all functions in schema mpp_socle from public, anon, authenticated, service_role;
revoke all on all tables in schema mpp_socle from public, anon, authenticated, service_role;
select mpp_maintenance.integrite();
select mpp_maintenance.verifier_pause();
commit;
