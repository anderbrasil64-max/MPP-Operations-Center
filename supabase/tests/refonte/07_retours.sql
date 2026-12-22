\set ON_ERROR_STOP on
do $controle$
begin
  if current_database() !~ '^mpp_comptes_[0-9]+_[0-9a-f]{10}$'
    or to_regnamespace('supabase_migrations') is not null or to_regnamespace('mpp_essai') is null then
    raise exception 'Scénario hors cible';
  end if;
end;
$controle$;
savepoint avant_retours;

do $scenarios$
declare
  admin_test bytea:=pg_temp.ouvrir(null);
  chef bytea;
  joueur bytea;
  origine uuid:=gen_random_uuid();
  autre uuid:=gen_random_uuid();
  rempla uuid:=gen_random_uuid();
  test_id uuid;
  profil_test uuid;
  demande uuid;
  preuve_a uuid;
  preuve_b uuid;
  dossier uuid;
  depart_a timestamptz;
begin
  select instant into strict depart_a from mpp_essai.horloge;
  demande:=mpp_essai.inscrire(pg_temp.attester('compte',3,null,autre));
  perform mpp_essai.decider(admin_test,demande,true);
  select profil into strict test_id from mpp_essai.demandes where id=demande;
  chef:=pg_temp.ouvrir(test_id);
  demande:=mpp_essai.inscrire(pg_temp.attester('compte',4,null,origine));
  perform mpp_essai.decider(chef,demande,true,null,true);
  select profil into strict profil_test from mpp_essai.demandes where id=demande;
  joueur:=pg_temp.ouvrir(profil_test);
  begin
    perform mpp_essai.demander_retour(pg_temp.attester('titulaire',4,profil_test,origine),
      pg_temp.attester('retour',4,profil_test,origine));
    raise exception 'profil actif sans incident';
  exception when insufficient_privilege then null;
  end;
  perform mpp_essai.suspendre(admin_test,profil_test);
  perform pg_temp.verifier((select depuis=depart_a and reexaminer_le=depart_a+interval '90 days' and not a_revoir
    from mpp_essai.conservation(admin_test) where profil=profil_test),'90 jours par défaut');
  begin
    perform from mpp_essai.conservation(chef);
    raise exception 'conservation visible à un officier';
  exception when insufficient_privilege then null;
  end;
  update mpp_essai.horloge set jours_conservation=30;
  perform mpp_essai.avancer(depart_a+interval '30 days');
  perform pg_temp.verifier((select not a_revoir and reexaminer_le=depart_a+interval '90 days'
    from mpp_essai.conservation(admin_test) where profil=profil_test),'réexamen déjà prévu inchangé');
  perform mpp_essai.avancer(depart_a+interval '90 days');
  perform pg_temp.verifier((select a_revoir from mpp_essai.conservation(admin_test)
    where profil=profil_test),'réexamen à échéance sans suppression');
  preuve_a:=pg_temp.attester('titulaire',4,profil_test,origine);
  preuve_b:=pg_temp.attester('retour',9,profil_test,origine);
  begin
    perform mpp_essai.demander_retour(preuve_a,pg_temp.attester('retour',9,test_id,autre));
    raise exception 'preuve étrangère';
  exception when sqlstate 'P7102' then null;
  end;
  demande:=mpp_essai.demander_retour(preuve_a,preuve_b);
  begin
    perform mpp_essai.demander_retour(preuve_a,preuve_b);
    raise exception 'preuve rejouée';
  exception when sqlstate 'P7102' then null;
  end;
  begin
    perform mpp_essai.decider_retour(joueur,demande,true);
    raise exception 'session suspendue utilisable';
  exception when sqlstate 'P7101' then null;
  end;
  perform mpp_essai.decider_retour(chef,demande,false,'Identité à confirmer');
  perform pg_temp.verifier(not exists(select from mpp_essai.effectif where id=profil_test),
    'refus sans accès');
  demande:=mpp_essai.demander_retour(pg_temp.attester('titulaire',4,profil_test,origine),
    pg_temp.attester('retour',9,profil_test,origine));
  perform mpp_essai.decider_retour(chef,demande,true);
  perform pg_temp.verifier((select grade=9 and not strateur from mpp_essai.effectif where id=profil_test)
    and not exists(select from mpp_essai.conservation(admin_test)),'retour au rang plafonné');
  begin
    perform mpp_essai.droits(joueur);
    raise exception 'ancienne session ressuscitée';
  exception when sqlstate 'P7101' then null;
  end;
  begin
    perform mpp_essai.decider_retour(chef,demande,true);
    raise exception 'double validation';
  exception when sqlstate 'P7103' then null;
  end;

  dossier:=mpp_essai.depart(origine);
  begin
    perform mpp_essai.demander_retour(pg_temp.attester('titulaire',9,profil_test,origine),
      pg_temp.attester('retour',3,profil_test,autre));
    raise exception 'usurpation d’une identité déjà associée';
  exception when sqlstate 'P7104' then null;
  end;
  perform pg_temp.avance(48);
  demande:=mpp_essai.demander_retour(pg_temp.attester('titulaire',9,profil_test,origine),
    pg_temp.attester('retour',1,profil_test,rempla));
  begin
    perform mpp_essai.decider_retour(chef,demande,true);
    raise exception 'grade réel du nouveau compte ignoré';
  exception when insufficient_privilege then null;
  end;
  perform mpp_essai.decider_retour(admin_test,demande,true);
  perform pg_temp.verifier((select phase='remplacement' from mpp_essai.cycles where id=dossier)
    and (select not principal from mpp_essai.jeux where sujet=rempla)
    and (select grade=11 from mpp_essai.effectif where id=profil_test),
    'nouveau secondaire sans héritage ni changement automatique');
  perform mpp_essai.proposer(pg_temp.ouvrir(profil_test),dossier,rempla,0);
  perform mpp_essai.trancher(admin_test,dossier,1,true);
  perform pg_temp.verifier((select grade=9 from mpp_essai.effectif where id=profil_test),
    'pas de promotion au changement de principal');
  dossier:=mpp_essai.depart(rempla);
  demande:=mpp_essai.demander_retour(pg_temp.attester('titulaire',1,profil_test,rempla),
    pg_temp.attester('retour',9,profil_test,rempla));
  perform mpp_essai.decider_retour(admin_test,demande,true);
  perform pg_temp.verifier(mpp_essai.depart(rempla)<>dossier,'un nouveau départ crée un nouveau cycle');
end;
$scenarios$;
rollback to savepoint avant_retours;
release savepoint avant_retours;
\echo MPP-RETOUR PASS identites, refus, grade, conservation, reprise tardive et departs successifs.
