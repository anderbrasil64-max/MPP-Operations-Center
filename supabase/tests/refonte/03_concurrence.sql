-- Deux connexions réelles décident de la même demande. La transaction
-- de tête est soit validée soit annulée par le banc de tests Node.
\set ON_ERROR_STOP on
begin;
set local search_path = '';
set local statement_timeout = '15s';

do $avant$
begin
  if current_database() !~ '^mpp_comptes_[0-9]+_[0-9a-f]{10}$'
     or to_regnamespace('supabase_migrations') is not null
     or exists (select from mpp_essai.profils)
     or exists (select from mpp_essai.jeux)
     or exists (select from mpp_essai.demandes)
     or exists (select from mpp_essai.decisions_grade)
     or exists (select from mpp_essai.sessions)
     or exists (select from mpp_essai.liaisons)
     or exists (select from mpp_essai.preuves)
     or exists (select from mpp_essai.retours)
     or exists (select from mpp_essai.competitions)
     or exists (select from mpp_essai.creneaux)
     or exists (select from mpp_essai.disponibilites)
     or not exists (select from mpp_essai.administration where active)
     or has_schema_privilege('anon','mpp_essai','USAGE')
     or has_table_privilege('authenticated','mpp_essai.profils','SELECT,INSERT') then
    raise exception 'Le retour arrière du scénario précédent doit être complet';
  end if;
end;
$avant$;
\echo MPP-COMPTES PASS rollback des profils, decisions, sessions, liaisons et privileges.

do $preparer$
declare
  rang integer;
  personne uuid;
  preuve uuid;
  session_test bytea;
begin
  -- Deux validateurs distincts et deux joueurs éligibles à une liaison.
  foreach rang in array array[2,3,9,10] loop
    insert into mpp_essai.profils(grade,etat) values (rang,'actif') returning id into personne;
    insert into mpp_essai.jeux(sujet,profil,principal,grade_wot)
      values (gen_random_uuid(),personne,true,rang);
    if rang>3 then
      session_test:=extensions.gen_random_bytes(32);
      insert into mpp_essai.sessions(empreinte,profil,revision,expire_a)
        values (sha256(session_test),personne,1,clock_timestamp()+interval '10 minutes');
      insert into mpp_essai.preuves(nature,profil,sujet)
        values ('discord',personne,gen_random_uuid()) returning id into preuve;
      perform mpp_essai.demander(session_test,preuve);
    end if;
  end loop;
  insert into mpp_essai.preuves(nature,grade_wot,sujet)
    values ('compte',8,gen_random_uuid()) returning id into preuve;
  perform mpp_essai.inscrire(preuve);
  insert into mpp_essai.preuves(nature,grade_wot,sujet)
    values ('compte',7,gen_random_uuid()) returning id into preuve;
  perform mpp_essai.inscrire(preuve);
  -- Calendrier commun aux deux connexions. Les deux écritures sont
  -- réalisées pour la même personne à partir du même écran initial.
  insert into mpp_essai.competitions(nom,ouverte) values('Coupe de test',true) returning id into preuve;
  insert into mpp_essai.creneaux(competition,debut)
    select preuve,instant + interval '72 hours' from mpp_essai.horloge;
end;
$preparer$;

-- Le choix des identités de test se fait dans la base. Les clients ne
-- manipulent qu'un nom de scénario et un indicateur d'ordre de passage.
create function mpp_essai.course(p_cas text,p_premier boolean) returns text
language plpgsql security invoker set search_path = ''
as $corps$
declare
  session_test bytea:=extensions.gen_random_bytes(32);
  cible uuid;
  calendrier uuid;
  horaire timestamptz;
begin
  if p_cas='pause' then
    if p_premier then
      perform mpp_essai.avancer(instant,true) from mpp_essai.horloge;
      return 'validee';
    end if;
    -- Le second processus représente un ancien onglet. La protection doit
    -- relire l'état après le commit ou l'annulation du premier processus.
    begin
      update mpp_essai.profils set grade=grade where grade=2;
      if not found then raise exception 'Fixture absente'; end if;
      return 'validee';
    exception when sqlstate 'P7201' then return 'suspendue';
    end;
  end if;
  if p_cas='presence' then
    select competition,debut into strict calendrier,horaire from mpp_essai.creneaux;
    select sujet into strict cible from mpp_essai.jeux where grade_wot=10 and principal;
    insert into mpp_essai.sessions(empreinte,profil,revision,expire_a)
      select sha256(session_test),id,revision,clock_timestamp()+interval '5 minutes'
      from mpp_essai.profils where grade=10 and etat='actif';
    begin
      perform mpp_essai.repondre(session_test,calendrier,1,horaire,null,cible);
      return 'validee';
    exception when sqlstate 'P7302' then return 'deja_traitee';
    end;
  end if;
  if p_cas='rappel' then
    -- Après les décisions précédentes, deux consommateurs reçoivent le
    -- même départ et la même échéance. Le deuxième attend le premier.
    select j.sujet into strict cible from mpp_essai.jeux j
      join mpp_essai.liaisons l on l.profil=j.profil where j.principal and j.grade_wot=9;
    perform mpp_essai.depart(cible);
    perform mpp_essai.avancer('2030-01-03 08:00:00+01');
    return 'validee';
  end if;
  select d.id into strict cible
    from mpp_essai.demandes d join mpp_essai.jeux j on j.profil=d.profil and j.principal
    where j.grade_wot=case p_cas when 'compte' then 8 when 'discord' then 9
                                when 'reprise' then 10 when 'revocation' then 7 end;
  if p_cas='revocation' then
    if p_premier then
      perform from mpp_essai.demandes where id=cible for update;
      update mpp_essai.administration set active=false;
      return 'verrouillee';
    end if;
    -- La transaction précédente n'a pas encore validé sa révocation. La
    -- session est émise sur la version visible puis attend sur la demande.
    insert into mpp_essai.sessions(empreinte,technique,revision,expire_a)
      select sha256(session_test),true,revision,clock_timestamp()+interval '5 minutes'
      from mpp_essai.administration where active;
    if not found then raise exception 'Session de départ manquante'; end if;
  else
    insert into mpp_essai.sessions(empreinte,profil,revision,expire_a)
      select sha256(session_test),id,revision,clock_timestamp()+interval '5 minutes'
      from mpp_essai.profils where grade=case when p_premier then 3 else 2 end;
  end if;
  begin
    perform mpp_essai.decider(session_test,cible,true);
    return 'validee';
  exception
    when sqlstate 'P7103' then return 'deja_traitee';
    when sqlstate 'P7101' then return 'revoquee';
  end;
end;
$corps$;
revoke all on function mpp_essai.course(text,boolean) from public, anon, authenticated, service_role;
commit;
