-- Variante de la fixture historique. Seulement après le parcours complet
-- des six joueurs fictifs, avant l'installation du verrou de répétition.
\set ON_ERROR_STOP on
begin;
set local search_path='';
set local lock_timeout='4s';
set local statement_timeout='25s';
do $isolement$
begin
  if current_database() !~ '^mpp_comptes_[0-9]+_[a-f0-9]{10}$'
    or current_user<>'postgres' or session_user<>current_user
    or current_setting('server_version_num')::integer/10000<>17
    or to_regnamespace('supabase_migrations') is not null
    or to_regnamespace('mpp_maintenance') is not null or to_regnamespace('mpp_socle') is not null
    or to_regnamespace('cron') is not null or to_regnamespace('net') is not null
    or exists(select from pg_extension where extname in ('pg_cron','pg_net'))
    or to_regrole('mpp_serveur_essai') is not null
    or not exists(select from app_private.release_state where phase=6 and release_name='alpha_0_13_0')
    or not exists(select from public.joueurs where pseudo='Fixture Player')
    or not exists(select from public.competitions where nom='Fixture Competition')
    or (select count(*) from pg_tables where schemaname in ('public','app_private'))<>13
    or (select count(*) from mpp_essai.profils where etat='actif')<>6
    or exists(select from mpp_essai.sessions where not revoquee)
    or not exists(select from mpp_continuite.banc where repetition and etat='actif')
  then raise exception 'Variante réservée à la répétition locale'; end if;
end;
$isolement$;

-- Conserver en parallèle la fixture stricte d'origine. Le parcours de
-- direction doit aussi tolérer les valeurs facultatives et les types natifs.
alter table public.competitions
  alter column cree_par drop not null, alter column cree_par drop default,
  alter column date_creation drop not null,
  alter column description drop not null, alter column description drop default,
  alter column fermeture_auto_active drop not null,
  alter column notification_presence_active drop not null,
  alter column roles_autorises drop not null, alter column roles_autorises drop default,
  alter column heure_rappel_presence type time using heure_rappel_presence::time,
  add column dernier_envoi_notification_presence date;
alter table public.dates_competition alter column horaires drop not null, alter column horaires drop default;
alter table public.joueurs
  alter column date_ajout drop not null, alter column mot_de_passe_modifie drop not null,
  alter column derniere_modification drop not null, alter column derniere_modification drop default;
alter table public.journal_activite
  alter column action drop not null, alter column utilisateur drop not null,
  alter column details drop not null, alter column details drop default, alter column date_heure drop not null;
alter table public.presences
  alter column derniere_modification drop not null, alter column horaires_disponibles drop not null,
  alter column horaires_disponibles drop default,
  add foreign key(competition_id) references public.competitions(id) on delete cascade;
alter table public.rappels_presence_discord
  alter column details drop not null, alter column details drop default, drop column created_at;
alter table public.discord_link_requests
  drop column updated_at, alter column joueur_id set not null, alter column code_hash set not null,
  add unique(code_hash),
  add check (statut in ('code_genere','en_attente_validation','validee','refusee','expiree','annulee'));

create unique index idx_discord_link_requests_active_code_per_joueur on public.discord_link_requests(joueur_id)
  where statut in ('code_genere','en_attente_validation');
create unique index idx_discord_link_requests_pending_discord on public.discord_link_requests(discord_id)
  where discord_id is not null and statut='en_attente_validation';
create unique index idx_joueurs_discord_id_unique on public.joueurs(discord_id)
  where discord_id is not null and btrim(discord_id)<>'';
drop index public.idx_joueurs_pseudo, public.idx_presences_competition_pseudo;
create index idx_joueurs_pseudo on public.joueurs(lower(pseudo));
create index idx_presences_competition_pseudo on public.presences(competition_id,lower(pseudo));
create index idx_competitions_rappel_presence on public.competitions(rappel_presence_active,heure_rappel_presence);
create index idx_competitions_statut on public.competitions(statut);
create index idx_dates_competition_date on public.dates_competition(date_competition);
create index idx_discord_link_requests_created_at on public.discord_link_requests(created_at desc);
create index idx_discord_link_requests_discord_id_statut on public.discord_link_requests(discord_id,statut);
create index idx_discord_link_requests_expires_at on public.discord_link_requests(expires_at);
create index idx_discord_link_requests_joueur on public.discord_link_requests(joueur_id);
create index idx_discord_link_requests_statut on public.discord_link_requests(statut);
create index idx_discord_link_requests_statut_created on public.discord_link_requests(statut,created_at desc);
create index idx_joueurs_statut on public.joueurs(statut);
create index idx_journal_activite_date_heure_desc on public.journal_activite(date_heure desc);
create index idx_presences_competition_date on public.presences(competition_id,date_competition);
create index idx_rappels_presence_discord_date on public.rappels_presence_discord(date_competition desc);
create index idx_rappels_presence_discord_date_competition on public.rappels_presence_discord(date_competition desc,competition_id);
create index idx_rappels_presence_discord_type_competition_date on public.rappels_presence_discord(type_rappel,competition_id,date_competition);

update public.competitions set description=null,cree_par=null,roles_autorises=null
  where nom='Fixture Competition';
update public.presences set horaires_disponibles=null;
update public.rappels_presence_discord set details=null;
do $contrats$
declare
  cible bigint;
  refus text;
begin
  select id into strict cible from public.joueurs where pseudo='Fixture Player';
  if not exists(select from public.competitions where nom='Fixture Competition' and heure_rappel_presence=time '17:00'
    and description is null and roles_autorises is null)
    or not exists(select from public.presences where horaires_disponibles is null)
    or not exists(select from public.rappels_presence_discord where details is null)
  then raise exception 'Variantes de données absentes'; end if;
  insert into public.discord_link_requests(joueur_id,pseudo,code_hash,statut,expires_at)
    values(cible,'Fixture Player',encode(sha256(uuid_send(gen_random_uuid())),'hex'),'code_genere',now()+interval '5 minutes');
  begin
    insert into public.discord_link_requests(joueur_id,pseudo,code_hash,statut,expires_at)
      values(cible,'Fixture Player',encode(sha256(uuid_send(gen_random_uuid())),'hex'),'code_genere',now()+interval '5 minutes');
    raise exception 'Deux demandes simultanées acceptées';
  exception when unique_violation then
    get stacked diagnostics refus=constraint_name;
    if refus<>'idx_discord_link_requests_active_code_per_joueur' then raise; end if;
  end;
end;
$contrats$;
commit;
