-- Contrats hors ligne. Les preuves et sessions synthétiques sont annulées à la fin.
\set ON_ERROR_STOP on
begin;
set local search_path = '';
set local statement_timeout = '30s';

do $prerequis$
begin
  if current_database() !~ '^mpp_comptes_[0-9]+_[0-9a-f]{10}$'
     or to_regnamespace('supabase_migrations') is not null
     or to_regnamespace('mpp_essai') is null then
    raise exception 'Base de tests attendue';
  end if;
end;
$prerequis$;

create function pg_temp.verifier(condition_ok boolean,cas text) returns void
language plpgsql security invoker set search_path = ''
as $corps$
begin
  if condition_ok is distinct from true then raise exception 'Contrat non respecté : %',cas; end if;
end;
$corps$;

-- Le simulateur est limité à la connexion des tests, sans identité, secret ou appel réel.
create function pg_temp.attester(
  p_nature text,p_rang integer,p_profil uuid default null,p_sujet uuid default gen_random_uuid()
) returns uuid language plpgsql security invoker set search_path = ''
as $corps$
declare cle uuid;
begin
  insert into mpp_essai.preuves(nature,grade_wot,profil,sujet)
    values (p_nature,p_rang,p_profil,p_sujet) returning id into cle;
  return cle;
end;
$corps$;

create function pg_temp.ouvrir(p_profil uuid) returns bytea
language plpgsql security invoker set search_path = ''
as $corps$
declare
  secret_ephemere bytea:=extensions.gen_random_bytes(32);
  version_actuelle bigint;
begin
  if p_profil is null then
    select revision into strict version_actuelle from mpp_essai.administration;
  else
    select revision into strict version_actuelle from mpp_essai.profils where id=p_profil;
  end if;
  insert into mpp_essai.sessions(empreinte,profil,technique,revision,expire_a)
    values (sha256(secret_ephemere),p_profil,p_profil is null,version_actuelle,clock_timestamp()+interval '1 hour');
  return secret_ephemere;
end;
$corps$;

-- Chaque succès d'essai provoque un retour arrière local pour rejouer la même demande.
create function pg_temp.essayer(
  s bytea,d uuid,rang integer default null,strateur boolean default false
) returns text language plpgsql security invoker set search_path = ''
as $corps$
begin
  perform mpp_essai.decider(s,d,true,rang,strateur);
  raise exception 'Rejouer' using errcode='P7199';
exception
  when sqlstate 'P7199' then return 'ok';
  when insufficient_privilege or invalid_parameter_value or sqlstate 'P7101'
    or sqlstate 'P7103' or sqlstate 'P7104' then return sqlstate;
end;
$corps$;

\ir 05_reconfirmation.sql
\ir 07_retours.sql
\ir 09_competitions.sql
\ir 11_reglages.sql

-- Les changements après inscription sont distincts de la première décision.
savepoint avant_grades;
create function pg_temp.essayer_grade(
  s bytea,cible uuid,version_lue bigint,wot integer,nature text,rang integer,
  motif text default 'Contrôle fictif',fin timestamptz default null,strateur boolean default false
) returns text language plpgsql security invoker set search_path = ''
as $corps$
begin
  perform mpp_essai.statuer_grade(s,cible,version_lue,wot,nature,rang,motif,fin,strateur);
  raise exception 'Rejouer' using errcode='P7199';
exception
  when sqlstate 'P7199' then return 'ok';
  when insufficient_privilege or invalid_parameter_value or sqlstate 'P7101'
    or sqlstate 'P7103' then return sqlstate;
end;
$corps$;

do $grades$
declare
  direction bytea:=pg_temp.ouvrir(null);
  officier bytea;
  avant bytea;
  apres bytea;
  profil_cible uuid;
  demande uuid;
  version_lue bigint;
  echeance timestamptz:=clock_timestamp()+interval '1 hour';
begin
  demande:=mpp_essai.inscrire(pg_temp.attester('compte',3));
  perform mpp_essai.decider(direction,demande,true);
  officier:=pg_temp.ouvrir((select profil from mpp_essai.demandes where id=demande));
  demande:=mpp_essai.inscrire(pg_temp.attester('compte',9));
  select profil into strict profil_cible from mpp_essai.demandes where id=demande;
  perform pg_temp.verifier(pg_temp.essayer_grade(direction,profil_cible,1,9,'permanente',2)='P7103',
    'aucune dérogation avant activation');
  perform mpp_essai.decider(officier,demande,true);
  avant:=pg_temp.ouvrir(profil_cible);
  update mpp_essai.jeux set grade_wot=4 where profil=profil_cible and principal;
  select revision into strict version_lue from mpp_essai.promotions
    where id=profil_cible and grade_actuel=9 and proposition=4;
  perform pg_temp.verifier(not exists (select from mpp_essai.decisions_grade)
    and mpp_essai.droits(avant) @> '{"competitions":false}', 'promotion sans effet avant accord');
  perform pg_temp.verifier(pg_temp.essayer_grade(avant,profil_cible,version_lue,4,'promotion',4)='42501',
    'pas de promotion personnelle');
  perform pg_temp.verifier(pg_temp.essayer_grade(officier,profil_cible,version_lue,9,'promotion',9)='P7103',
    'rang affiché devenu caduc');
  perform pg_temp.verifier(pg_temp.essayer_grade(officier,profil_cible,version_lue,4,'promotion',2)='22023',
    'aucune promotion au-delà du rang réel');
  perform mpp_essai.statuer_grade(officier,profil_cible,version_lue,4,'promotion',4,
                                 'Rang vérifié',null,true);
  perform pg_temp.verifier(pg_temp.essayer_grade(direction,profil_cible,version_lue,4,'promotion',4)='P7103',
    'révision déjà traitée');
  begin
    perform mpp_essai.droits(avant);
    raise exception 'Session conservée lors de la promotion';
  exception when sqlstate 'P7101' then null;
  end;
  version_lue:=version_lue+1;
  apres:=pg_temp.ouvrir(profil_cible);
  perform pg_temp.verifier(mpp_essai.droits(apres) @> '{"strateur":true,"valider":false}'
    and not exists(select from mpp_essai.promotions)
    and (select not par_admin and par_joueur is not null from mpp_essai.decisions_grade),
    'promotion confirmée et attribuée au décideur');

  perform pg_temp.verifier(pg_temp.essayer_grade(officier,profil_cible,version_lue,4,'permanente',2)='42501',
    'seule la direction peut déroger');
  perform pg_temp.verifier(pg_temp.essayer_grade(direction,profil_cible,version_lue,4,'permanente',2,E'\t\n')='22023',
    'motif composé de blancs');
  perform pg_temp.verifier(pg_temp.essayer_grade(direction,profil_cible,version_lue,4,'temporaire',2)='22023'
    and pg_temp.essayer_grade(direction,profil_cible,version_lue,4,'temporaire',2,'Essai',now())='22023'
    and pg_temp.essayer_grade(direction,profil_cible,version_lue,4,'temporaire',2,'Essai','infinity')='22023'
    and pg_temp.essayer_grade(direction,profil_cible,version_lue,4,'permanente',2,'Essai',echeance)='22023',
    'échéance obligatoire, future et finie uniquement en temporaire');
  perform mpp_essai.statuer_grade(direction,profil_cible,version_lue,4,'temporaire',2,'Remplacement',echeance);
  version_lue:=version_lue+1;
  apres:=pg_temp.ouvrir(profil_cible);
  perform pg_temp.verifier(mpp_essai.droits(apres) @> '{"strateur":false,"valider":true}'
    and (select grade=4 from mpp_essai.profils where id=profil_cible),
    'dérogation sans écrasement du grade normal');
  demande:=mpp_essai.demander(apres,pg_temp.attester('discord',null,profil_cible));
  perform pg_temp.verifier(pg_temp.essayer(officier,demande)='42501',
    'grade dérogatoire pris en compte pour protéger la cible');
  perform pg_temp.verifier(pg_temp.essayer_grade(direction,profil_cible,version_lue,4,'permanente',1)='22023',
    'dérogations non cumulables');
  -- Décaler seulement les dates de la preuve fictive, sans modifier l'horloge.
  update mpp_essai.decisions_grade set decidee_a=now()-interval '2 hours',fin=now()-interval '1 hour'
    where profil=profil_cible and revision=version_lue;
  perform pg_temp.verifier(mpp_essai.droits(apres) @> '{"strateur":true,"valider":false}'
    and pg_temp.essayer(officier,demande)='ok', 'expiration sur session ouverte et retour au grade validé');
  perform mpp_essai.statuer_grade(direction,profil_cible,version_lue,4,'permanente',2,'Délégation');
  version_lue:=version_lue+1;
  apres:=pg_temp.ouvrir(profil_cible);
  perform pg_temp.verifier(pg_temp.essayer_grade(officier,profil_cible,version_lue,4,'retrait',null)='42501',
    'retrait réservé à la direction');
  perform mpp_essai.statuer_grade(direction,profil_cible,version_lue,4,'retrait',null,'Fin de délégation');
  version_lue:=version_lue+1;
  begin
    perform mpp_essai.droits(apres);
    raise exception 'Session conservée lors du retrait';
  exception when sqlstate 'P7101' then null;
  end;
  perform pg_temp.verifier((select grade=4 and strateur from mpp_essai.effectif where id=profil_cible)
    and (select count(*)=4 from mpp_essai.decisions_grade where profil=profil_cible),
    'historique et retour au grade normal');
  perform mpp_essai.statuer_grade(direction,profil_cible,version_lue,4,'permanente',2,'Remplacement');
  update mpp_essai.jeux set grade_wot=3 where profil=profil_cible and principal;
  select revision into strict version_lue from mpp_essai.promotions where id=profil_cible;
  perform pg_temp.verifier(pg_temp.essayer_grade(officier,profil_cible,version_lue,3,'promotion',3)='42501',
    'interdiction de promouvoir au même niveau');
  update mpp_essai.jeux set grade_wot=4 where profil=profil_cible and principal;
  perform pg_temp.verifier((select grade=4 and strateur from mpp_essai.effectif where id=profil_cible),
    'nouvelle vérification du grade sans reprise automatique de la dérogation');
end;
$grades$;
rollback to savepoint avant_grades;
release savepoint avant_grades;
\echo MPP-COMPTES PASS promotions, derogations, motifs, retrait et expiration sur session ouverte.

do $contrats$
declare
  admin_test bytea:=pg_temp.ouvrir(null);
  connexions bytea[]:='{}';
  membres uuid[]:='{}';
  provisoire bytea;
  session_test bytea;
  autorisations jsonb;
  preuve uuid;
  profil_test uuid;
  demande uuid;
  secondaire uuid;
  messagerie uuid:=gen_random_uuid();
  autre_demande uuid;
  attendu text;
  essais integer:=0;
begin
  perform pg_temp.verifier((select s.membres=0 and s.presences=0 and s.lies=0
    from mpp_essai.statistiques s), 'administration hors statistiques');
  perform pg_temp.verifier(not exists (select from mpp_essai.effectif) and
    not exists (select from mpp_essai.eligibles), 'administration invisible');
  perform pg_temp.verifier(mpp_essai.droits(admin_test) @>
    '{"administrer":true,"valider":true,"presence_personnelle":false,"demander_discord":false}',
    'administration indépendante');
  begin
    insert into mpp_essai.administration default values;
    raise exception 'Deuxième administration acceptée';
  exception when unique_violation then null;
  end;

  for i in 1..11 loop
    preuve:=pg_temp.attester('compte',i);
    demande:=mpp_essai.inscrire(preuve);
    select profil into strict profil_test from mpp_essai.demandes where id=demande;
    membres:=array_append(membres,profil_test);
    perform pg_temp.verifier((select grade=11 and not strateur and etat='attente'
      from mpp_essai.profils where id=profil_test), 'réserviste en attente');
    perform pg_temp.verifier(not exists (select from mpp_essai.effectif where id=profil_test),
      'demande non approuvée hors effectif');
    provisoire:=pg_temp.ouvrir(profil_test);
    begin
      perform mpp_essai.droits(provisoire);
      raise exception 'Droits accordés avant validation';
    exception when sqlstate 'P7101' then null;
    end;
    begin
      perform mpp_essai.inscrire(preuve);
      raise exception 'Preuve de jeu réutilisée';
    exception when sqlstate 'P7102' then null;
    end;
    perform mpp_essai.decider(admin_test,demande,true,null,i=4);
    begin
      perform mpp_essai.droits(provisoire);
      raise exception 'Ancienne session réutilisée après validation';
    exception when sqlstate 'P7101' then null;
    end;
    session_test:=pg_temp.ouvrir(profil_test);
    connexions:=array_append(connexions,session_test);
    autorisations:=mpp_essai.droits(session_test);
    perform pg_temp.verifier(autorisations=jsonb_build_object(
      'administrer',false,'valider',i<=3,'competitions',i<=4,
      'presences_generales',i<=4,'presence_personnelle',i<11,
      'demander_discord',true,'secondaire',i<11,'strateur',i=4
    ),'droits de chaque grade');
    perform pg_temp.verifier((select grade=i and not discord_lie
      from mpp_essai.effectif where id=profil_test),'grade après décision sans liaison implicite');
  end loop;

  perform pg_temp.verifier((select s.membres=11 and s.presences=10 and s.lies=0
    from mpp_essai.statistiques s),'réserviste hors calcul et administration absente');

  -- Les deux matrices exercent les fonctions réelles, y compris les diagonales.
  for cible in 1..11 loop
    demande:=mpp_essai.inscrire(pg_temp.attester('compte',cible));
    autre_demande:=mpp_essai.demander(connexions[cible],pg_temp.attester('discord',null,membres[cible]));
    for officier in 1..11 loop
      attendu:=case when officier<=3 and officier<cible then 'ok' else '42501' end;
      perform pg_temp.verifier(pg_temp.essayer(connexions[officier],demande)=attendu,
        'hiérarchie des inscriptions');
      perform pg_temp.verifier(pg_temp.essayer(connexions[officier],autre_demande)=attendu,
        'hiérarchie Discord et auto-validation');
      essais:=essais+2;
    end loop;
    perform mpp_essai.decider(admin_test,autre_demande,false,null,false,'Preuve à renouveler');
  end loop;
  perform pg_temp.verifier(essais=242 and not exists(select from mpp_essai.liaisons),
    'matrices et annulation de toutes les décisions temporaires');

  -- Refus motivé et nouvelle preuve de la même identité de jeu.
  preuve:=pg_temp.attester('compte',9);
  demande:=mpp_essai.inscrire(preuve);
  select profil into strict profil_test from mpp_essai.demandes where id=demande;
  perform pg_temp.verifier(pg_temp.essayer(admin_test,demande,3)='22023',
    'pas de promotion implicite, même pour l’administration');
  perform pg_temp.verifier(pg_temp.essayer(connexions[3],demande,9,true)='22023',
    'strateur hors officier de combat');
  begin
    perform mpp_essai.decider(connexions[3],demande,false,null,false,'  ');
    raise exception 'Refus sans motif';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform mpp_essai.decider(connexions[3],demande,false,null,false,E'\t\n');
    raise exception 'Refus avec espaces seuls';
  exception when invalid_parameter_value then null;
  end;
  perform mpp_essai.decider(connexions[3],demande,false,null,false,'Identité à vérifier');
  perform pg_temp.verifier(pg_temp.essayer(admin_test,demande)='P7103','décision irréversible par rejeu');
  demande:=mpp_essai.inscrire(pg_temp.attester('compte',9,null,
    (select sujet from mpp_essai.preuves where id=preuve)));
  perform pg_temp.verifier((select profil=profil_test from mpp_essai.demandes where id=demande),
    'nouvelle demande sur le même profil');
  perform mpp_essai.decider(connexions[3],demande,true,11);
  perform pg_temp.verifier((select grade=11 and not discord_lie from mpp_essai.effectif
    where id=profil_test),'grade plus restrictif confirmé');
  begin
    update mpp_essai.profils set strateur=true where id=membres[9];
    raise exception 'Incohérence de strateur acceptée';
  exception when check_violation then null;
  end;

  preuve:=pg_temp.attester('discord',null,membres[11],messagerie);
  begin
    perform mpp_essai.demander(connexions[9],preuve);
    raise exception 'Preuve prise à un autre joueur';
  exception when sqlstate 'P7102' then null;
  end;
  demande:=mpp_essai.demander(connexions[11],preuve);
  perform pg_temp.verifier(pg_temp.essayer(connexions[3],demande,9)='22023',
    'pas de changement de grade via Discord');
  autre_demande:=mpp_essai.demander(connexions[9],pg_temp.attester('discord',null,membres[9],messagerie));
  perform mpp_essai.decider(connexions[3],demande,true);
  perform pg_temp.verifier(pg_temp.essayer(connexions[3],autre_demande)='P7104',
    'une seule liaison par identité Discord');
  perform pg_temp.verifier((select etat='attente' from mpp_essai.demandes where id=autre_demande)
    and (select discord_lie and grade=11 from mpp_essai.effectif where id=membres[11]),
    'conflit sans écriture partielle');
  begin
    perform mpp_essai.demander(connexions[11],pg_temp.attester('discord',null,membres[11]));
    raise exception 'Deuxième liaison sur un même profil';
  exception when sqlstate 'P7104' then null;
  end;

  preuve:=pg_temp.attester('secondaire',1,membres[11]);
  begin
    perform mpp_essai.demander(connexions[11],preuve);
    raise exception 'Compte secondaire accepté pour un réserviste';
  exception when insufficient_privilege then null;
  end;
  preuve:=pg_temp.attester('secondaire',1,membres[9]);
  secondaire:=mpp_essai.demander(connexions[9],preuve);
  perform pg_temp.verifier(pg_temp.essayer(connexions[3],secondaire)='42501',
    'protection du grade de jeu secondaire');
  perform pg_temp.verifier(not exists(select from mpp_essai.jeux where not principal),
    'aucun secondaire avant accord');
  perform mpp_essai.decider(admin_test,secondaire,true);
  perform pg_temp.verifier((select count(*)=2 from mpp_essai.jeux where profil=membres[9])
    and (select count(*)=1 from mpp_essai.effectif where id=membres[9])
    and mpp_essai.droits(connexions[9]) @> '{"valider":false,"competitions":false}',
    'ni droits ni double comptage depuis le secondaire');
  begin
    perform mpp_essai.inscrire(pg_temp.attester('compte',1,null,
      (select sujet from mpp_essai.preuves where id=preuve)));
    raise exception 'Secondaire réinscrit comme nouveau principal';
  exception when sqlstate 'P7104' then null;
  end;

  preuve:=pg_temp.attester('compte',3);
  update mpp_essai.preuves set expire_a=clock_timestamp()-interval '1 minute' where id=preuve;
  begin
    perform mpp_essai.inscrire(preuve);
    raise exception 'Preuve expirée acceptée';
  exception when sqlstate 'P7102' then null;
  end;

  demande:=mpp_essai.inscrire(pg_temp.attester('compte',10));
  perform pg_temp.verifier(pg_temp.essayer(null,demande)='P7101','session absente');
  session_test:=pg_temp.ouvrir(membres[3]);
  update mpp_essai.sessions set revoquee=true where empreinte=sha256(session_test);
  perform pg_temp.verifier(pg_temp.essayer(session_test,demande)='P7101','session révoquée');
  session_test:=pg_temp.ouvrir(membres[3]);
  update mpp_essai.sessions set expire_a=clock_timestamp()-interval '1 second'
    where empreinte=sha256(session_test);
  perform pg_temp.verifier(pg_temp.essayer(session_test,demande)='P7101','session expirée');

  update mpp_essai.jeux set grade_wot=9 where profil=membres[3] and principal;
  perform pg_temp.verifier(pg_temp.essayer(connexions[3],demande)='P7101',
    'rétrogradation prise en compte sur une session ouverte');
  update mpp_essai.jeux set grade_wot=3 where profil=membres[3] and principal;
  perform pg_temp.verifier(pg_temp.essayer(pg_temp.ouvrir(membres[3]),demande)='42501',
    'aucune restitution de privilège sur une remontée automatique');
  update mpp_essai.jeux set grade_wot=1 where profil=membres[9] and principal;
  perform pg_temp.verifier(pg_temp.essayer(connexions[9],demande)='42501',
    'promotion non accordée sans validation');
  update mpp_essai.jeux set grade_wot=10 where profil=membres[4] and principal;
  perform pg_temp.verifier(mpp_essai.droits(pg_temp.ouvrir(membres[4])) @> '{"competitions":false,"strateur":false}',
    'perte de la fonction strateur à la rétrogradation');

  autre_demande:=mpp_essai.demander(connexions[2],pg_temp.attester('discord',null,membres[2]));
  begin
    perform mpp_essai.suspendre(connexions[1],membres[2]);
    raise exception 'Suspension par un joueur';
  exception when insufficient_privilege then null;
  end;
  perform mpp_essai.suspendre(admin_test,membres[2]);
  perform pg_temp.verifier(not exists(select from mpp_essai.effectif where id=membres[2])
    and (select etat='annulee' from mpp_essai.demandes where id=autre_demande),
    'suspension et annulation des demandes');
  update mpp_essai.profils set etat='actif' where id=membres[2];
  perform pg_temp.verifier(pg_temp.essayer(connexions[2],demande)='P7101',
    'aucune résurrection de session après réactivation');
  update mpp_essai.administration set active=false;
  perform pg_temp.verifier(pg_temp.essayer(admin_test,demande)='P7101','administration révoquée');
  update mpp_essai.administration set active=true;
  perform pg_temp.verifier(pg_temp.essayer(admin_test,demande)='P7101'
    and pg_temp.essayer(pg_temp.ouvrir(null),demande)='ok',
    'nouvelle session obligatoire après réactivation technique');
  perform pg_temp.verifier((select etat='attente' from mpp_essai.demandes where id=demande),
    'aucune décision sur autorisation révoquée');
end;
$contrats$;
\echo MPP-COMPTES PASS 11 grades, 242 decisions compte et Discord, sessions, refus et secondaires.

-- Vérifier les privilèges eux-mêmes avant les concessions temporaires de test RLS.
do $acces$
declare
  r text;
  nombre bigint;
begin
  foreach r in array array['anon','authenticated','service_role'] loop
    if has_schema_privilege(r,'mpp_essai','USAGE,CREATE') or exists (
      select from pg_class where relnamespace='mpp_essai'::regnamespace and relkind in ('r','v')
        and has_table_privilege(r,oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    ) or exists (
      select from pg_proc where pronamespace='mpp_essai'::regnamespace
        and (prosecdef or has_function_privilege(r,oid,'EXECUTE'))
    ) then raise exception 'Accès direct ou privilèges excessifs'; end if;
  end loop;
  if exists (select from pg_class where relnamespace='mpp_essai'::regnamespace
    and relkind='r' and not (relrowsecurity and relforcerowsecurity)) then
    raise exception 'Protection par ligne manquante';
  end if;
  grant usage on schema mpp_essai to anon,authenticated;
  grant select,insert on mpp_essai.profils to anon,authenticated;
  foreach r in array array['anon','authenticated'] loop
    execute format('set local role %I',r);
    select count(*) into nombre from mpp_essai.profils;
    if nombre<>0 then raise exception 'Lecture indue avec RLS'; end if;
    begin
      insert into mpp_essai.profils default values;
      raise exception 'Écriture indue avec RLS';
    exception when insufficient_privilege then null;
    end;
    execute 'reset role';
  end loop;
end;
$acces$;
rollback;
\echo MPP-COMPTES PASS schema prive, fonctions sans elevation, ACL et RLS independantes.
