-- Uniquement après la phase 06, les cinq modèles privés et acces.sql.
-- Les clés des sessions de simulation ne quittent jamais les fonctions.
begin;
set local search_path = '';
set local statement_timeout = '15s';
do $preparer$
declare
  rang integer;
  personne uuid;
  preuve uuid;
  jeu uuid;
  partage uuid := gen_random_uuid();
  liaison uuid := gen_random_uuid();
  session_test bytea;
begin
  if current_database() !~ '^mpp_comptes_[0-9]+_[a-f0-9]{10}$'
     or session_user <> 'postgres' or current_user <> session_user
     or to_regnamespace('supabase_migrations') is not null
     or to_regnamespace('cron') is not null or to_regnamespace('net') is not null
     or not exists(select from app_private.release_state where release_name='alpha_0_13_0' and phase=6)
     or not exists(select from public.joueurs where pseudo='Fixture Player')
     or not exists(select from pg_roles where rolname='mpp_serveur_essai'
                   and not rolcanlogin and not rolsuper and not rolbypassrls)
     or exists(select from mpp_essai.profils) or exists(select from mpp_essai.preuves)
     or exists(select from mpp_essai.sessions) then
    raise exception 'Le banc multijoueur exige une base de test vierge et isolée';
  end if;

  -- Deux officiers et deux joueurs revendiquant les mêmes liaisons fictives.
  foreach rang in array array[2,3,7,8] loop
    insert into mpp_essai.profils(grade,etat) values(rang,'actif') returning id into personne;
    insert into mpp_essai.jeux(sujet,profil,principal,grade_wot)
      values(gen_random_uuid(),personne,true,rang);
    if rang>3 then
      session_test := extensions.gen_random_bytes(32);
      insert into mpp_essai.sessions(empreinte,profil,revision,expire_a)
        values(sha256(session_test),personne,1,clock_timestamp()+interval '10 minutes');
      insert into mpp_essai.preuves(nature,profil,sujet,grade_wot)
        values('secondaire',personne,partage,4) returning id into preuve;
      perform mpp_essai.demander(session_test,preuve);
      insert into mpp_essai.preuves(nature,profil,sujet)
        values('discord',personne,liaison) returning id into preuve;
      perform mpp_essai.demander(session_test,preuve);
    end if;
  end loop;
  -- 5 et 6 sont indépendants. Pour 9 et 10, deux preuves distinctes
  -- représentent le même compte de jeu. 11 attend la décision d’un officier.
  foreach rang in array array[5,6,9,10,11] loop
    jeu := gen_random_uuid();
    insert into mpp_essai.preuves(nature,sujet,grade_wot)
      values('compte',jeu,rang) returning id into preuve;
    if rang in (9,10) then
      insert into mpp_essai.preuves(nature,sujet,grade_wot) values('compte',jeu,rang);
    elsif rang=11 then
      perform mpp_essai.inscrire(preuve);
    end if;
  end loop;
end;
$preparer$;

-- Chaque chemin exerce les fonctions métier en SECURITY INVOKER. Seule
-- la préparation d'une suspension technique revient au pilote du banc.
create function mpp_essai.course_multi(p_cas text,p_premier boolean) returns text
language plpgsql security invoker set search_path = ''
as $corps$
declare
  rang integer;
  preuve uuid;
  cible uuid;
  session_test bytea := sha256(uuid_send(gen_random_uuid()));
  suspension boolean := p_cas='suspension' and p_premier;
begin
  if current_user <> (case when suspension then 'postgres' else 'mpp_serveur_essai' end)
     or session_user <> 'postgres' then
    raise exception 'Acteur inattendu dans le banc de tests';
  end if;
  if suspension then
    select id into strict cible from mpp_essai.profils where grade=2;
    insert into mpp_essai.sessions(empreinte,technique,revision,expire_a)
      select sha256(session_test),true,revision,clock_timestamp()+interval '5 minutes'
      from mpp_essai.administration where active;
    perform mpp_essai.suspendre(session_test,cible);
    return 'validee';
  end if;
  rang := case
    when p_cas in ('inscriptions','decisions') then case when p_premier then 5 else 6 end
    when p_cas in ('inscription','validation') then 9
    when p_cas in ('inscription_reprise','validation_reprise') then 10
    when p_cas in ('secondaire','discord') then case when p_premier=(p_cas='secondaire') then 7 else 8 end
    when p_cas='suspension' then 11 end;
  if rang is null or p_premier is null then raise exception 'Scénario inconnu'; end if;

  if p_cas in ('inscriptions','inscription','inscription_reprise') then
    select id into strict preuve from mpp_essai.preuves
      where nature='compte' and grade_wot=rang order by id
      limit 1 offset case when p_premier or rang=6 then 0 else 1 end;
    perform mpp_essai.inscrire(preuve);
    return 'validee';
  end if;
  select d.id into strict cible from mpp_essai.demandes d join mpp_essai.jeux j on j.profil=d.profil
    where j.principal and j.grade_wot=rang
      and d.nature=case when p_cas in ('secondaire','discord') then p_cas else 'compte' end;
  -- La révision 1 est celle des deux décideurs au début de la simulation.
  -- Une suspension doit invalider cette révision, même après l’attente.
  insert into mpp_essai.sessions(empreinte,profil,revision,expire_a)
    select sha256(session_test),id,1,clock_timestamp()+interval '5 minutes'
    from mpp_essai.profils where grade=case when p_premier then 3 else 2 end;
  if not found then raise exception 'Officier manquant'; end if;
  perform mpp_essai.decider(session_test,cible,true);
  return 'validee';
exception
  when sqlstate 'P7104' then return 'reservee';
  when sqlstate 'P7103' then return 'deja_traitee';
  when sqlstate 'P7101' then return 'revoquee';
end;
$corps$;
revoke all on function mpp_essai.course_multi(text,boolean) from public,anon,authenticated,service_role;
grant execute on function mpp_essai.course_multi(text,boolean) to mpp_serveur_essai;
commit;
