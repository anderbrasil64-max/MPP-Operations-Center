-- Étape 10, après la fermeture des anciennes RPC. Aucun envoi ni changement de tâche.
begin;
set local search_path = '';
set local lock_timeout='4s';
set local statement_timeout='25s';
do $pre$
begin
  if current_user <> 'postgres' or session_user <> current_user
    or not exists(select from app_private.release_state where release_name='alpha_0_13_0' and phase=6)
    or not exists(select from mpp_maintenance.etat where manuelle and operation is null for update)
    or cardinality(mpp_maintenance.cibles()) <> 16 or mpp_wg.disponible()
    or exists(select from app_private.sessions where revoque_a is null
              and least(expire_a,inactivite_expire_a)>clock_timestamp())
    or exists(select from pg_proc where pronamespace='public'::regnamespace and prosecdef
          and (has_function_privilege('anon',oid,'execute') or has_function_privilege('authenticated',oid,'execute')))
    or exists(select from net.http_request_queue)
    then raise exception 'Installation sous maintenance et après fermeture des anciennes RPC requise'; end if;
  perform mpp_maintenance.integrite();
  perform mpp_maintenance.verifier_pause();
  perform mpp_maintenance.verifier_arret_cron();
end;
$pre$;

create table mpp_wg.preferences(
  joueur bigint primary key references mpp_wg.liens(joueur),
  liaison uuid not null,
  active boolean not null default false,
  version uuid not null default gen_random_uuid(),
  modifie timestamptz not null default clock_timestamp()
);
create table mpp_wg.suivis(
  joueur bigint not null references mpp_wg.liens(joueur),
  jour bigint not null,
  dossier uuid not null,
  presence bigint not null,
  modification timestamptz,
  fin timestamptz not null,
  primary key(joueur,jour)
);
create index suivis_fin on mpp_wg.suivis(fin);
create table mpp_wg.remises(
  joueur bigint not null references mpp_wg.liens(joueur),
  evenement text not null check(length(evenement) between 2 and 84),
  version uuid not null,
  etat text not null check(etat in ('reserve','envoye','incertain','refuse','annule','reessai')),
  essai uuid not null unique default gen_random_uuid(),
  tentatives integer not null default 1 check(tentatives between 1 and 4),
  modifie timestamptz not null default clock_timestamp(),
  primary key(joueur,evenement)
);
alter table mpp_wg.preferences enable row level security;
alter table mpp_wg.suivis enable row level security;
alter table mpp_wg.remises enable row level security;
revoke all on mpp_wg.preferences,mpp_wg.suivis,mpp_wg.remises from public,anon,authenticated,service_role;

create or replace function mpp_maintenance.cibles() returns regclass[]
language sql stable security invoker set search_path = '' as $liste$
 select array[
   'public.joueurs','public.competitions','public.dates_competition','public.presences',
   'public.journal_activite','public.rappels_presence_discord','public.discord_link_requests',
   'app_private.sessions','app_private.auth_attempts','app_private.security_events',
   'app_private.admin_operations','app_private.rappel_fragments','app_private.release_state',
   'mpp_wg.liens','mpp_wg.preuves','mpp_wg.decisions',
   'mpp_wg.preferences','mpp_wg.suivis','mpp_wg.remises'
 ]::regclass[];
$liste$;
do $garde$
declare cible regclass;
begin
  foreach cible in array array['mpp_wg.preferences','mpp_wg.suivis','mpp_wg.remises']::regclass[] loop
    execute format('create trigger mpp_garde_maintenance before insert or update or delete or truncate on %s for each statement execute function mpp_maintenance.garder()',cible);
    execute format('alter table %s enable always trigger mpp_garde_maintenance',cible);
  end loop;
end;
$garde$;


-- Une fermeture interrompt le délai de réponse. Les heures de compétition restent civiles.
alter table mpp_maintenance.etat add column pause_mp timestamptz default clock_timestamp(),
  add column cumul_mp interval not null default interval '0 seconds';
create function mpp_maintenance.pause_mp() returns trigger language plpgsql security invoker set search_path='' as $f$
begin
  if new.manuelle or new.operation is not null then
    new.pause_mp:=coalesce(old.pause_mp,clock_timestamp());
  elsif old.pause_mp is not null then
    new.cumul_mp:=old.cumul_mp+(clock_timestamp()-old.pause_mp);
    new.pause_mp:=null;
  end if;
  return new;
end;
$f$;
revoke all on function mpp_maintenance.pause_mp() from public,anon,authenticated,service_role;
create trigger mpp_horloge_mp before update on mpp_maintenance.etat
  for each row execute function mpp_maintenance.pause_mp();
create function mpp_wg.heure_utile() returns timestamptz language sql volatile security invoker set search_path='' as $f$
 select coalesce(pause_mp,clock_timestamp())-cumul_mp from mpp_maintenance.etat where unique_ligne;
$f$;
-- Le premier créneau choisi détermine les deux rappels. Ignorer les anciennes heures invalides.
create function mpp_wg.debut(jour date,choix text,offre text) returns timestamptz
 language sql stable security invoker set search_path='' as $f$
  select (jour+min(btrim(h)::time)) at time zone 'Europe/Paris'
    from unnest(string_to_array(coalesce(nullif(btrim(choix),''),offre),',')) h
    where btrim(h) ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$';
$f$;
-- Ne cibler que les réponses positives encore à venir, jamais une réponse réécrite depuis.
create function mpp_wg.suivre_validation() returns trigger language plpgsql security invoker set search_path='' as $f$
begin
  if new.motif='sortie' then
    delete from mpp_wg.suivis where joueur=new.joueur;
  elsif new.motif='validation' and new.apres<11 then
    insert into mpp_wg.suivis(joueur,jour,dossier,presence,modification,fin)
    select new.joueur,d.id,new.dossier,p.id,p.derniere_modification,mpp_wg.heure_utile()+interval '24 hours'
      from public.presences p join public.dates_competition d on d.id=p.date_competition_id
      join public.competitions c on c.id=d.competition_id
      where p.joueur_id=new.joueur and p.statut in ('Présent','Remplaçant')
      and c.statut in ('Ouverte','Fermée') and app_private.competition_autorisee(mpp_wg.role_site(new.apres),c.roles_autorises)
      and mpp_wg.debut(d.date_competition,p.horaires_disponibles,d.horaires)>clock_timestamp()
      on conflict(joueur,jour) do update set dossier=excluded.dossier,presence=excluded.presence,
          modification=excluded.modification,fin=excluded.fin;
  end if;
  return new;
end;
$f$;
create trigger mpp_validation_mp after insert on mpp_wg.decisions
 for each row execute function mpp_wg.suivre_validation();
create function mpp_wg.actualiser_suivis(cible bigint default null) returns integer
 language plpgsql volatile security invoker set search_path='' as $f$
declare n integer;
begin
  if not mpp_wg.disponible() then raise exception 'Maintenance'; end if;
  with anciens as (
    delete from mpp_wg.suivis s where (cible is null or s.joueur=cible)
       and (s.fin<=mpp_wg.heure_utile() or not exists(
         select from public.presences p join public.dates_competition d on d.id=p.date_competition_id
          where p.id=s.presence and p.joueur_id=s.joueur and d.id=s.jour
          and p.derniere_modification is not distinct from s.modification
          and p.statut in ('Présent','Remplaçant')
          and mpp_wg.debut(d.date_competition,p.horaires_disponibles,d.horaires)>clock_timestamp()))
       returning s.*
  )
  update public.presences p set statut='Non renseigné',horaires_disponibles='',derniere_modification=clock_timestamp()
  from anciens a,public.dates_competition d where p.id=a.presence and p.joueur_id=a.joueur
    and d.id=a.jour and p.date_competition_id=d.id and p.statut in ('Présent','Remplaçant')
    and p.derniere_modification is not distinct from a.modification and a.fin<=mpp_wg.heure_utile()
    and mpp_wg.debut(d.date_competition,p.horaires_disponibles,d.horaires)>clock_timestamp();
  get diagnostics n = row_count;
  return n;
end;
$f$;
revoke all on function mpp_wg.heure_utile(),mpp_wg.debut(date,text,text),mpp_wg.suivre_validation(),
  mpp_wg.actualiser_suivis(bigint) from public,anon,authenticated,service_role;

do $post$
begin
  perform mpp_maintenance.integrite();
  perform mpp_maintenance.verifier_pause();
  if cardinality(mpp_maintenance.cibles())<>19 or mpp_wg.disponible() or exists(
    select from unnest(mpp_maintenance.cibles()) t(id)
      cross join (values('anon'),('authenticated')) u(nom)
    where has_table_privilege(u.nom,t.id,'select, insert, update, delete, truncate')
       or has_any_column_privilege(u.nom,t.id,'select, insert, update')
  ) then raise exception 'Protection incomplète'; end if;
end;
$post$;
commit;
