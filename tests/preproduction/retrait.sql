-- Retirer seulement les accès du banc local. Les tables restent en place.
begin;
set local search_path = '';
do $retrait$
declare p record;
begin
  if current_database() !~ '^mpp_comptes_[0-9]+_[a-f0-9]{10}$'
     or current_user <> 'postgres' or current_user <> session_user
     or to_regnamespace('supabase_migrations') is not null
     or exists(select from pg_extension where extname in ('pg_cron','pg_net'))
     or not exists(select from app_private.release_state where release_name='alpha_0_13_0' and phase=6)
     or (to_regnamespace('mpp_socle') is null and
         (to_regnamespace('cron') is not null or to_regnamespace('net') is not null
          or not exists(select from public.joueurs where pseudo='Fixture Player')))
     or not exists(select from pg_roles where rolname='mpp_serveur_essai'
       and not rolcanlogin and not rolsuper and not rolbypassrls) then
    raise exception 'Retrait réservé au banc local';
  end if;
  if to_regnamespace('mpp_socle') is not null then
    perform mpp_maintenance.integrite();
    if to_regprocedure('mpp_socle.messages_prives(bytea,boolean,uuid)') is not null then
      revoke execute on function mpp_socle.messages_prives(bytea,boolean,uuid) from mpp_serveur_essai;
      revoke usage on schema mpp_socle from mpp_serveur_essai;
    end if;
    if to_regprocedure('mpp_socle.session_confirmee(bytea)') is not null then
      revoke execute on function mpp_socle.session_confirmee(bytea) from mpp_serveur_essai;
    end if;
    if (select count(*) from cron.job where command='select 1')<>5
       or exists(select from public.joueurs) or exists(select from mpp_continuite.banc)
       or not exists(select from mpp_socle.continuite)
    then raise exception 'Socle de répétition attendu'; end if;
  end if;
  for p in select polrelid::regclass as cible,polname from pg_policy
    where polrelid in (select oid from pg_class where relnamespace='mpp_essai'::regnamespace)
      and polroles=array['mpp_serveur_essai'::regrole::oid]
      and polname in ('lecture_banc','ajout_banc','modification_banc') loop
    execute format('drop policy %I on %s',p.polname,p.cible);
  end loop;
end;
$retrait$;
revoke all on all tables in schema mpp_essai from mpp_serveur_essai;
revoke all on all functions in schema mpp_essai from mpp_serveur_essai;
revoke all on schema mpp_essai from mpp_serveur_essai;
drop role mpp_serveur_essai;
commit;
