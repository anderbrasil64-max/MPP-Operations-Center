\set ON_ERROR_STOP on
do $controle$
begin
  if current_database() !~ '^mpp_comptes_[0-9]+_[0-9a-f]{10}$'
    or to_regnamespace('supabase_migrations') is not null or to_regnamespace('mpp_essai') is null then
    raise exception 'Scénario hors cible';
  end if;
end;
$controle$;
savepoint avant_competitions;

do $scenarios$
declare
  admin_test bytea:=pg_temp.ouvrir(null);
  officier record;
  j record;
  autre record;
  chef bytea;
  joueur bytea;
  reserve bytea;
  d uuid;
  profil_test uuid;
  coupe uuid;
  tournoi uuid;
  t timestamptz:='2030-07-14 21:30:00+00'; -- 23 h 30 à Paris, puis 00 h 30
  u timestamptz:=t+interval '1 hour';
  v timestamptz:=u+interval '1 hour';
begin
  select * into strict officier from pg_temp.preparer(4,8,false);
  select * into strict j from pg_temp.preparer(9,1,false);
  select * into strict autre from pg_temp.preparer(9,8,true);
  joueur:=pg_temp.ouvrir(j.personne);
  chef:=pg_temp.ouvrir(officier.personne);
  d:=mpp_essai.inscrire(pg_temp.attester('compte',11));
  perform mpp_essai.decider(admin_test,d,true);
  select profil into strict profil_test from mpp_essai.demandes where id=d;
  reserve:=pg_temp.ouvrir(profil_test);
  begin
    perform mpp_essai.creer_competition(joueur,'Essai',array[t]);
    raise exception 'gestion par rang du secondaire';
  exception when insufficient_privilege then null;
  end;
  begin
    perform mpp_essai.creer_competition(chef,'Essai',array[t,t]);
    raise exception 'dates en double';
  exception when invalid_parameter_value then null;
  end;
  coupe:=mpp_essai.creer_competition(chef,'Coupe alpine',array[t,u,v]);
  tournoi:=mpp_essai.creer_competition(admin_test,'Rencontre',array[t]);
  begin
    perform mpp_essai.repondre(joueur,coupe,1,t,null,j.principal);
    raise exception 'inscriptions closes';
  exception when sqlstate 'P7302' then null;
  end;
  perform mpp_essai.regler_competition(chef,coupe,1,true,true,'competition');
  perform mpp_essai.regler_competition(chef,tournoi,1,true,false,'creneau');
  begin
    perform mpp_essai.regler_competition(chef,coupe,1,false,false,'journee');
    raise exception 'règles périmées';
  exception when sqlstate 'P7302' then null;
  end;
  begin
    perform mpp_essai.regler_competition(joueur,coupe,2,false,false,'journee');
    raise exception 'gestion par un soldat';
  exception when insufficient_privilege then null;
  end;
  begin
    perform mpp_essai.repondre(reserve,coupe,2,t,null,j.principal);
    raise exception 'réserviste présent';
  exception when insufficient_privilege then null;
  end;
  begin
    perform mpp_essai.repondre(admin_test,coupe,2,t,null,j.principal);
    raise exception 'présence de l’administration';
  exception when insufficient_privilege then null;
  end;
  begin
    perform mpp_essai.repondre(joueur,coupe,2,t,null,autre.secondaire);
    raise exception 'compte étranger';
  exception when insufficient_privilege then null;
  end;
  perform mpp_essai.repondre(joueur,coupe,2,t,null,j.principal);
  perform mpp_essai.repondre(pg_temp.ouvrir(autre.personne),coupe,2,t,null,autre.secondaire);
  begin
    perform mpp_essai.repondre(joueur,coupe,2,t,null,j.secondaire);
    raise exception 'écrasement concurrent';
  exception when sqlstate 'P7302' then null;
  end;
  begin
    perform mpp_essai.repondre(joueur,tournoi,2,t,null,j.secondaire);
    raise exception 'deux engagements simultanés';
  exception when sqlstate 'P7304' then null;
  end;
  begin
    perform from mpp_essai.feuille(joueur,coupe);
    raise exception 'consultation générale interdite';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.verifier((select count(*)=2 and count(distinct personne)=2
    and count(*) filter(where discord_manquant)=1 and bool_and(discord_manquant=(personne=j.personne))
    from mpp_essai.feuille(chef,coupe)),'liaison signalée sans doublons');
  begin
    perform mpp_essai.repondre(joueur,coupe,2,u,null,j.secondaire);
    raise exception 'deux comptes dans la compétition';
  exception when sqlstate 'P7301' then null;
  end;
  perform mpp_essai.regler_competition(chef,coupe,2,true,false,'journee');
  perform mpp_essai.repondre(joueur,coupe,3,u,null,j.secondaire);
  begin
    perform mpp_essai.repondre(joueur,coupe,3,v,null,j.principal);
    raise exception 'deux comptes dans la même journée à Paris';
  exception when sqlstate 'P7301' then null;
  end;
  begin
    perform mpp_essai.regler_competition(chef,coupe,3,false,true,'competition');
    raise exception 'règle rétroactive contradictoire';
  exception when sqlstate 'P7301' then null;
  end;
  perform mpp_essai.regler_competition(chef,coupe,3,true,false,'creneau');
  perform mpp_essai.repondre(joueur,coupe,4,v,null,j.principal);
  perform mpp_essai.repondre(joueur,coupe,4,v,j.principal,j.secondaire);
  perform mpp_essai.repondre(joueur,coupe,4,v,j.secondaire,null);
  perform mpp_essai.repondre(joueur,coupe,4,v,null,j.principal);
  perform pg_temp.verifier((select count(*)=4 and not bool_or(discord_manquant)
    from mpp_essai.feuille(admin_test,coupe)),'changement et réinscription');
  d:=mpp_essai.depart(j.principal);
  perform mpp_essai.proposer(pg_temp.ouvrir(j.personne),d,j.secondaire,0);
  perform mpp_essai.trancher(admin_test,d,1,true);
  joueur:=pg_temp.ouvrir(j.personne);
  perform pg_temp.verifier((select count(*)=2 from mpp_essai.feuille(chef,coupe) where a_confirmer),
    'seuls les créneaux concernés attendent la reconfirmation');
  begin
    perform mpp_essai.repondre(joueur,coupe,4,u,j.secondaire,null);
    raise exception 'modification pendant la reconfirmation';
  exception when sqlstate 'P7303' then null;
  end;
  perform pg_temp.verifier(mpp_essai.reconfirmer(joueur,d)=2,'les anciennes annulations ne bloquent pas le transfert');
  perform pg_temp.verifier((select count(*)=3 and bool_and(jeu=j.secondaire and not a_confirmer)
    from mpp_essai.feuille(chef,coupe) where personne=j.personne),'aucune présence comptée en double');
  perform mpp_essai.suspendre(admin_test,j.personne);
  perform pg_temp.verifier((select count(*)=1 from mpp_essai.feuille(chef,coupe)),'suspension immédiate');
  perform mpp_essai.avancer(t);
  begin
    perform mpp_essai.repondre(chef,coupe,4,t,null,officier.principal);
    raise exception 'modification du passé';
  exception when sqlstate 'P7302' then null;
  end;
end;
$scenarios$;
rollback to savepoint avant_competitions;
do $doublon$
declare
  j record;
  direction bytea:=pg_temp.ouvrir(null);
  s bytea;
  d uuid;
  t timestamptz;
begin
  select * into strict j from pg_temp.preparer(9,8,true);
  select instant+interval '60 hours' into strict t from mpp_essai.horloge;
  insert into mpp_essai.disponibilites(jeu,debut)
    values(j.principal,t),(j.secondaire,t),(j.principal,t+interval '2 hours');
  d:=mpp_essai.depart(j.principal);
  perform mpp_essai.proposer(pg_temp.ouvrir(j.personne),d,j.secondaire,0);
  perform mpp_essai.trancher(direction,d,1,true);
  s:=pg_temp.ouvrir(j.personne);
  begin
    perform mpp_essai.reconfirmer(s,d);
    raise exception 'conflit ignoré';
  exception when sqlstate 'P7203' then null;
  end;
  perform pg_temp.verifier(mpp_essai.reconfirmer(s,d,true)=1,'conservation explicite du choix du nouveau principal');
  perform pg_temp.verifier((select count(*)=1 from mpp_essai.disponibilites
    where jeu=j.principal and debut=t and etat='annulee')
    and (select count(*)=2 and bool_and(jeu=j.secondaire) from mpp_essai.disponibilites where etat<>'annulee'),
    'aucune perte du créneau indépendant');
end;
$doublon$;
rollback to savepoint avant_competitions;
do $successifs$
declare
  j record;
  direction bytea:=pg_temp.ouvrir(null);
  s bytea;
  premier uuid;
  suivant uuid;
  tiers uuid:=gen_random_uuid();
  demande uuid;
  t timestamptz;
begin
  select * into strict j from pg_temp.preparer(9,8,true);
  select instant+interval '60 hours' into strict t from mpp_essai.horloge;
  s:=pg_temp.ouvrir(j.personne);
  demande:=mpp_essai.demander(s,pg_temp.attester('secondaire',9,j.personne,tiers));
  perform mpp_essai.decider(direction,demande,true);
  insert into mpp_essai.disponibilites(jeu,debut)
    values(j.principal,t),(j.secondaire,t+interval '2 hours');
  premier:=mpp_essai.depart(j.principal);
  perform mpp_essai.proposer(pg_temp.ouvrir(j.personne),premier,j.secondaire,0);
  perform mpp_essai.trancher(direction,premier,1,true);
  perform pg_temp.avance(3);
  s:=pg_temp.ouvrir(j.personne);
  suivant:=mpp_essai.depart(j.secondaire);
  perform pg_temp.verifier(mpp_essai.cible_confirmation(premier) is null,'pas de transfert vers un compte parti');
  perform mpp_essai.proposer(pg_temp.ouvrir(j.personne),suivant,tiers,0);
  perform mpp_essai.trancher(direction,suivant,1,true);
  begin
    perform mpp_essai.reconfirmer(s,premier);
    raise exception 'ancienne session valide';
  exception when sqlstate 'P7101' then null;
  end;
  perform pg_temp.verifier((select max(echeance)-min(echeance)=interval '3 hours'
      from mpp_essai.cycles where phase='confirmation') and mpp_essai.cible_confirmation(premier)=tiers,
      'les deux échéances restent distinctes');
  s:=pg_temp.ouvrir(j.personne);
  perform pg_temp.verifier(mpp_essai.reconfirmer(s,premier)=1,'reprise sur le troisième compte');
  perform pg_temp.avance(24);
  perform pg_temp.verifier((select etat='confirmee' and jeu=tiers from mpp_essai.disponibilites where cycle=premier)
      and (select etat='annulee' and jeu=j.secondaire from mpp_essai.disponibilites where cycle=suivant),
      'les décisions de reconfirmation sont indépendantes');
end;
$successifs$;
rollback to savepoint avant_competitions;
release savepoint avant_competitions;
\echo MPP-COMPETITIONS PASS choix par periode, Paris, Discord, refus, reconfirmation et annulation.
