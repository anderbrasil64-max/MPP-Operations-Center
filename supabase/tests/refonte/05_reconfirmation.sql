-- Inclus dans la transaction de 02_scenarios pour réutiliser exclusivement
-- les identités fictives de cette connexion. Aucun appel de service.
\set ON_ERROR_STOP on
savepoint avant_remplacement;
do $controle$
begin
  if current_database() !~ '^mpp_comptes_[0-9]+_[0-9a-f]{10}$'
     or to_regnamespace('supabase_migrations') is not null
     or to_regnamespace('mpp_essai') is null then raise exception 'Cible interdite'; end if;
end;
$controle$;

create function pg_temp.avance(heures numeric,ferme boolean default false) returns void
language sql security invoker set search_path='' as $f$
  select mpp_essai.avancer(instant+heures*interval '1 hour',ferme) from mpp_essai.horloge;
$f$;

-- Un vrai dossier d'inscription suivi d'une validation indépendante du
-- secondaire et, le cas échéant, de la liaison de messagerie.
create function pg_temp.preparer(rang integer,rang_bis integer,lie boolean)
returns table(personne uuid,principal uuid,secondaire uuid)
language plpgsql security invoker set search_path='' as $f$
declare
  direction bytea:=pg_temp.ouvrir(null);
  dossier uuid;
  membre bytea;
begin
  principal:=gen_random_uuid();
  secondaire:=gen_random_uuid();
  dossier:=mpp_essai.inscrire(pg_temp.attester('compte',rang,null,principal));
  perform mpp_essai.decider(direction,dossier,true);
  select profil into strict personne from mpp_essai.demandes where id=dossier;
  membre:=pg_temp.ouvrir(personne);
  dossier:=mpp_essai.demander(membre,pg_temp.attester('secondaire',rang_bis,personne,secondaire));
  perform mpp_essai.decider(direction,dossier,true);
  if lie then
    dossier:=mpp_essai.demander(membre,pg_temp.attester('discord',null,personne));
    perform mpp_essai.decider(direction,dossier,true);
  end if;
  return next;
end;
$f$;

savepoint donnees_fictives;
do $parcours$
declare
  joueur record;
  autre record;
  responsable record;
  chef bytea;
  session_joueur bytea;
  cycle_test uuid;
  origine timestamptz;
  version_test integer;
begin
  select * into strict joueur from pg_temp.preparer(9,4,true);
  select * into strict autre from pg_temp.preparer(9,8,true);
  select * into strict responsable from pg_temp.preparer(3,8,false);
  chef:=pg_temp.ouvrir(responsable.personne);
  session_joueur:=pg_temp.ouvrir(joueur.personne);
  select instant into strict origine from mpp_essai.horloge;
  insert into mpp_essai.disponibilites(jeu,debut) values
    (joueur.principal,origine-interval '1 hour'),(joueur.principal,origine+interval '110 hours'),
    (joueur.principal,origine+interval '130 hours'),(joueur.principal,origine+interval '160 hours'),
    (joueur.secondaire,origine+interval '140 hours'),(autre.principal,origine+interval '130 hours');
  cycle_test:=mpp_essai.depart(joueur.principal);
  perform pg_temp.verifier(mpp_essai.depart(joueur.principal)=cycle_test
    and (select count(*)=1 from mpp_essai.mp_simules where cycle=cycle_test),'départ idempotent');
  begin
    perform mpp_essai.proposer(session_joueur,cycle_test,joueur.secondaire,0);
    raise exception 'session périmée acceptée';
  exception when sqlstate 'P7101' then null;
  end;
  session_joueur:=pg_temp.ouvrir(joueur.personne);
  perform pg_temp.verifier(mpp_essai.droits(session_joueur) @> '{"presence_personnelle":false,"valider":false}',
    'droits gelés après départ');
  begin
    perform mpp_essai.proposer(session_joueur,cycle_test,autre.secondaire,0);
    raise exception 'secondaire étranger accepté';
  exception when insufficient_privilege then null;
  end;
  begin
    perform mpp_essai.proposer(pg_temp.ouvrir(autre.personne),cycle_test,autre.secondaire,0);
    raise exception 'dossier étranger accepté';
  exception when sqlstate 'P7202' then null;
  end;

  update mpp_essai.horloge set silence=false;
  perform pg_temp.avance(24);
  perform pg_temp.avance(0);
  perform pg_temp.avance(20);
  perform pg_temp.verifier((select array_agg(seuil order by emission)=array[0,24,4]
    from mpp_essai.mp_simules where cycle=cycle_test),'MP de départ, H-24 et H-4 uniques');
  version_test:=mpp_essai.proposer(session_joueur,cycle_test,joueur.secondaire,0);
  perform pg_temp.avance(50);
  perform pg_temp.verifier((select phase='examen' and reste=interval '4 hours'
    from mpp_essai.cycles where id=cycle_test),'pause pendant examen');
  begin
    perform mpp_essai.trancher(session_joueur,cycle_test,version_test,true);
    raise exception 'auto-validation';
  exception when insufficient_privilege then null;
  end;
  begin
    perform mpp_essai.trancher(chef,cycle_test,version_test,false,'   ');
    raise exception 'refus sans motif';
  exception when invalid_parameter_value then null;
  end;
  perform mpp_essai.trancher(chef,cycle_test,version_test,false,'Revoir le choix');
  perform pg_temp.verifier((select c.echeance-h.utile=interval '12 hours'
    from mpp_essai.cycles c cross join mpp_essai.horloge h where c.id=cycle_test),'minimum après refus');
  perform pg_temp.avance(8);
  perform pg_temp.verifier((select count(*)=3 from mpp_essai.mp_simules where cycle=cycle_test),
    'pas de répétition après prolongation');
  version_test:=mpp_essai.proposer(session_joueur,cycle_test,joueur.secondaire,1);
  begin
    perform mpp_essai.trancher(chef,cycle_test,1,true);
    raise exception 'ancienne décision acceptée';
  exception when sqlstate 'P7202' then null;
  end;
  perform mpp_essai.trancher(chef,cycle_test,version_test,true);
  begin
    perform mpp_essai.trancher(chef,cycle_test,version_test,true);
    raise exception 'double décision';
  exception when sqlstate 'P7202' then null;
  end;
  perform pg_temp.verifier((select count(*)=2 from mpp_essai.examens where cycle=cycle_test)
    and (select grade=9 and not strateur from mpp_essai.effectif where id=joueur.personne)
    and (select count(*)=1 and bool_and(sujet=joueur.secondaire) from mpp_essai.jeux
      where profil=joueur.personne and principal),'un seul principal, aucune promotion');
  begin
    perform mpp_essai.reconfirmer(session_joueur,cycle_test);
    raise exception 'ancienne session de confirmation';
  exception when sqlstate 'P7101' then null;
  end;
  session_joueur:=pg_temp.ouvrir(joueur.personne);
  begin
    perform mpp_essai.reconfirmer(chef,cycle_test);
    raise exception 'confirmation par un tiers';
  exception when sqlstate 'P7202' then null;
  end;
  perform pg_temp.avance(11,true);
  perform pg_temp.avance(10,true);
  begin
    perform mpp_essai.reconfirmer(session_joueur,cycle_test);
    raise exception 'confirmation en pause';
  exception when sqlstate 'P7201' then null;
  end;
  perform pg_temp.verifier((select count(*)=1 from mpp_essai.mp_simules
    where cycle=cycle_test and phase='confirmation'),'pas de MP pendant la pause');
  perform pg_temp.avance(0);
  perform pg_temp.avance(1);
  perform pg_temp.avance(0);
  perform pg_temp.avance(10);
  perform pg_temp.avance(0);
  perform pg_temp.verifier((select array_agg(seuil order by emission)=array[0,12,2]
    from mpp_essai.mp_simules where cycle=cycle_test and phase='confirmation'),
    'MP de confirmation, H-12 et H-2 uniques');
  perform pg_temp.avance(1.999);
  perform pg_temp.verifier(not exists(select from mpp_essai.disponibilites where etat='annulee'),
    'aucune annulation anticipée');
  perform pg_temp.avance(0.001);
  perform pg_temp.avance(0);
  -- 102 h avant accord + 24 h utiles + 10 h de pause. Le créneau à 130 h
  -- est passé en temps civil, seul celui à 160 h peut être annulé.
  perform pg_temp.verifier((select count(*)=1 and bool_and(jeu=joueur.principal
    and debut=origine+interval '160 hours') from mpp_essai.disponibilites where etat='annulee')
    and (select count(*)=5 from mpp_essai.disponibilites where etat='prevue')
    and (select phase='expire' from mpp_essai.cycles where id=cycle_test),'annulation sélective à 24 h');
  begin
    perform mpp_essai.reconfirmer(session_joueur,cycle_test);
    raise exception 'confirmation tardive';
  exception when sqlstate 'P7202' then null;
  end;
end;
$parcours$;
\echo MPP-PRINCIPAL PASS remplacement, refus, examen, pause, rappels et annulation selective.

rollback to savepoint donnees_fictives;
do $confirmation$
declare
  j record;
  validateur record;
  direction bytea:=pg_temp.ouvrir(null);
  dossier uuid;
  s bytea;
  origine timestamptz;
begin
  select * into strict j from pg_temp.preparer(3,9,true);
  select * into strict validateur from pg_temp.preparer(3,8,false);
  perform pg_temp.avance(16); -- Minuit à Paris, en hiver.
  select instant into strict origine from mpp_essai.horloge;
  insert into mpp_essai.disponibilites(jeu,debut) values
    (j.principal,origine+interval '1 hour'),(j.principal,origine+interval '40 hours'),
    (j.principal,origine+interval '60 hours'),(j.secondaire,origine+interval '60 hours');
  dossier:=mpp_essai.depart(j.principal);
  s:=pg_temp.ouvrir(j.personne);
  perform pg_temp.verifier(not exists(select from mpp_essai.mp_simules)
    and (select grade=11 from mpp_essai.effectif where id=j.personne)
    and not exists(select from mpp_essai.promotions where id=j.personne),
    'départ nocturne, aucun droit d’officier');
  perform mpp_essai.proposer(s,dossier,j.secondaire,0);
  begin
    perform mpp_essai.trancher(pg_temp.ouvrir(validateur.personne),dossier,1,true);
    raise exception 'ancien grade contourné';
  exception when insufficient_privilege then null;
  end;
  perform mpp_essai.trancher(direction,dossier,1,true);
  s:=pg_temp.ouvrir(j.personne);
  perform pg_temp.verifier((select grade=9 from mpp_essai.effectif where id=j.personne)
    and not exists(select from mpp_essai.mp_simules),'réduction du grade, silence respecté');
  perform pg_temp.avance(8);
  perform pg_temp.avance(0);
  perform pg_temp.verifier((select count(*)=1 and bool_and(phase='confirmation' and seuil=0
    and emission=origine+interval '8 hours') from mpp_essai.mp_simules),'reprise à 8 h sans invitation obsolète');
  begin
    perform mpp_essai.reconfirmer(s,dossier);
    raise exception 'créneau en double';
  exception when sqlstate 'P7203' then null;
  end;
  perform pg_temp.verifier((select count(*)=3 from mpp_essai.disponibilites
    where jeu=j.principal and etat='prevue'),'aucun transfert partiel');
  update mpp_essai.disponibilites set debut=origine+interval '61 hours' where jeu=j.secondaire;
  perform pg_temp.avance(15.999);
  perform pg_temp.verifier(mpp_essai.reconfirmer(s,dossier)=2,'réponse juste avant échéance');
  begin
    perform mpp_essai.reconfirmer(s,dossier);
    raise exception 'réponse rejouée';
  exception when sqlstate 'P7202' then null;
  end;
  perform pg_temp.avance(80);
  perform pg_temp.verifier((select count(*)=2 from mpp_essai.disponibilites
    where jeu=j.secondaire and etat='confirmee')
    and (select count(*)=1 from mpp_essai.disponibilites where jeu=j.principal and etat='prevue')
    and (select count(*)=2 from mpp_essai.mp_simules)
    and exists(select from mpp_essai.mp_simules where seuil=2)
    and not exists(select from mpp_essai.disponibilites where etat='annulee'),
    'passé intact, aucun rappel après réponse et rattrapage limité au dernier seuil');
end;
$confirmation$;
\echo MPP-PRINCIPAL PASS silence Paris, reprise, conflit atomique et reconfirmation avant echeance.

rollback to savepoint donnees_fictives;
do $limites$
declare
  j record;
  sans_lien record;
  officier record;
  dossier uuid;
  sans_mp uuid;
  direction bytea:=pg_temp.ouvrir(null);
  s bytea;
begin
  select * into strict j from pg_temp.preparer(9,1,true);
  select * into strict sans_lien from pg_temp.preparer(9,7,false);
  select * into strict officier from pg_temp.preparer(2,7,false);
  dossier:=mpp_essai.depart(j.principal);
  sans_mp:=mpp_essai.depart(sans_lien.principal);
  s:=pg_temp.ouvrir(j.personne);
  perform pg_temp.avance(1,true);
  perform pg_temp.avance(96,true);
  begin
    perform mpp_essai.proposer(s,dossier,j.secondaire,0);
    raise exception 'dépôt pendant la pause';
  exception when sqlstate 'P7201' then null;
  end;
  perform pg_temp.avance(0);
  perform mpp_essai.proposer(s,dossier,j.secondaire,0);
  begin
    perform mpp_essai.trancher(pg_temp.ouvrir(officier.personne),dossier,1,true);
    raise exception 'secondaire de grade supérieur non protégé';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.avance(2,true);
  begin
    perform mpp_essai.trancher(direction,dossier,1,true);
    raise exception 'validation en pause';
  exception when sqlstate 'P7201' then null;
  end;
  perform pg_temp.avance(12);
  perform mpp_essai.trancher(direction,dossier,1,false,'Autre justificatif');
  perform pg_temp.verifier((select c.echeance-h.utile=interval '47 hours'
    from mpp_essai.cycles c cross join mpp_essai.horloge h where c.id=dossier),'conserver plus de 12 h');
  begin
    perform mpp_essai.proposer(s,dossier,j.secondaire,0);
    raise exception 'rejeu du premier dépôt';
  exception when sqlstate 'P7202' then null;
  end;
  perform mpp_essai.proposer(s,dossier,j.secondaire,1);
  update mpp_essai.jeux set dans_clan=false where sujet=j.secondaire;
  begin
    perform mpp_essai.trancher(direction,dossier,2,true);
    raise exception 'secondaire parti pendant examen';
  exception when sqlstate 'P7202' then null;
  end;
  update mpp_essai.jeux set dans_clan=true where sujet=j.secondaire;
  perform mpp_essai.trancher(direction,dossier,2,true);
  perform pg_temp.verifier((select phase='termine' from mpp_essai.cycles where id=dossier)
    and (select grade=9 from mpp_essai.effectif where id=j.personne)
    and (select count(*)=1 from mpp_essai.mp_simules where cycle=dossier),
    'aucune confirmation sans présence ni pouvoir du secondaire');
  perform pg_temp.avance(45);
  perform pg_temp.verifier((select phase='hors_delai' from mpp_essai.cycles where id=sans_mp)
    and not exists(select from mpp_essai.mp_simules where cycle=sans_mp),
    '48 h actives, pas de message sans liaison');
  begin
    perform mpp_essai.proposer(pg_temp.ouvrir(sans_lien.personne),sans_mp,sans_lien.secondaire,0);
    raise exception 'dépôt hors délai';
  exception when sqlstate 'P7202' then null;
  end;
  begin
    perform pg_temp.avance(-1);
    raise exception 'horloge inversée';
  exception when invalid_parameter_value then null;
  end;
end;
$limites$;
\echo MPP-PRINCIPAL PASS controles du secondaire, pauses imbriquees, aucun MP sans liaison et limite des 48 h.
rollback to savepoint donnees_fictives;
do $horaires$
declare
  j record;
  dossier uuid;
  direction bytea:=pg_temp.ouvrir(null);
  depart_ete timestamptz:='2030-07-10 07:59:00+02';
begin
  select * into strict j from pg_temp.preparer(9,8,true);
  perform mpp_essai.avancer(depart_ete);
  dossier:=mpp_essai.depart(j.principal);
  perform pg_temp.verifier(not exists(select from mpp_essai.mp_simules),'silence en été à 07 h 59');
  perform mpp_essai.avancer(depart_ete+interval '1 minute');
  perform pg_temp.verifier((select count(*)=1 from mpp_essai.mp_simules),'fin du silence à 08 h en été');
  insert into mpp_essai.disponibilites(jeu,debut) values(j.principal,depart_ete+interval '36 hours');
  perform mpp_essai.proposer(pg_temp.ouvrir(j.personne),dossier,j.secondaire,0);
  update mpp_essai.horloge set geler=false,heures_confirmation=16;
  perform mpp_essai.trancher(direction,dossier,1,true);
  perform mpp_essai.suspendre(direction,j.personne);
  perform pg_temp.avance(4);
  perform pg_temp.avance(0,true);
  perform pg_temp.avance(12,true);
  perform pg_temp.verifier((select etat='prevue' from mpp_essai.disponibilites)
    and (select count(*)=2 from mpp_essai.mp_simules),'suspension et aucune action pendant la pause');
  perform pg_temp.avance(0);
  perform pg_temp.verifier((select etat='annulee' from mpp_essai.disponibilites)
    and (select count(*)=2 from mpp_essai.mp_simules),'délai configurable sans gel, sans rappel caduc');
end;
$horaires$;
\echo MPP-PRINCIPAL PASS heures ete et hiver, duree configurable et suspension du joueur.
rollback to savepoint avant_remplacement;
release savepoint avant_remplacement;
do $retour$
begin
  perform pg_temp.verifier(not exists(select from mpp_essai.cycles)
    and not exists(select from mpp_essai.examens)
    and not exists(select from mpp_essai.disponibilites)
    and not exists(select from mpp_essai.mp_simules)
    and not exists(select from mpp_essai.profils)
    and (select utile=instant and not pause and silence from mpp_essai.horloge),
    'restauration de toutes les données d’essai');
end;
$retour$;
\echo MPP-PRINCIPAL PASS rollback integral.
