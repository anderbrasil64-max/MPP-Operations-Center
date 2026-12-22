\set ON_ERROR_STOP on
do $controle$
begin
  if current_database() !~ '^mpp_comptes_[0-9]+_[0-9a-f]{10}$'
    or to_regnamespace('supabase_migrations') is not null or to_regnamespace('mpp_essai') is null then
    raise exception 'Scénario hors cible';
  end if;
end;
$controle$;
savepoint avant_reglages;

do $scenarios$
declare
  direction bytea:=pg_temp.ouvrir(null);
  chef bytea;
  j record;
  autre record;
  d uuid;
  preuve uuid;
  t regclass;
  compteur integer:=0;
begin
  select * into strict j from pg_temp.preparer(9,8,true);
  select * into strict autre from pg_temp.preparer(1,8,false);
  chef:=pg_temp.ouvrir(autre.personne);
  preuve:=pg_temp.attester('compte',9);
  begin
    perform mpp_essai.regler_delais(chef,1,24,12,30,false,false,array[2]);
    raise exception 'réglages modifiés par le commandant';
  exception when insufficient_privilege then null;
  end;
  begin
    perform mpp_essai.regler_delais(direction,1,48,24,90,true,true,array[24,24]);
    raise exception 'rappel en double';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform mpp_essai.regler_delais(direction,1,48,0,90,true,true,'{}');
    raise exception 'durée nulle';
  exception when invalid_parameter_value then null;
  end;
  perform mpp_essai.regler_delais(direction,1,36,20,45,true,false,array[4,2]);
  begin
    perform mpp_essai.regler_delais(direction,1,48,24,90,true,true,array[24,4,12,2]);
    raise exception 'écriture périmée';
  exception when sqlstate 'P7103' then null;
  end;
  d:=mpp_essai.depart(j.principal);
  perform pg_temp.avance(12);
  perform pg_temp.verifier((select count(*)=1 and bool_and(seuil=0) from mpp_essai.mp_simules),
    'rappel H-24 désactivé');
  perform mpp_essai.regler_delais(direction,2,72,20,45,true,false,array[4,2]);
  perform pg_temp.avance(20);
  perform pg_temp.verifier((select array_agg(seuil order by emission)=array[0,4] from mpp_essai.mp_simules),
    'durée en cours préservée');
  perform pg_temp.avance(0,true);
  perform pg_temp.avance(90,true);
  begin
    perform mpp_essai.inscrire(preuve);
    raise exception 'inscription en pause';
  exception when sqlstate 'P7201' then null;
  end;
  begin
    perform mpp_essai.regler_delais(direction,3,72,20,45,true,false,'{}');
    raise exception 'modification en pause';
  exception when sqlstate 'P7201' then null;
  end;
  begin
    perform mpp_essai.suspendre(direction,autre.personne);
    raise exception 'suspension pendant la pause';
  exception when sqlstate 'P7201' then null;
  end;
  -- Les instructions sans ligne testent chaque table sans toucher aux données.
  for t in select oid::regclass from pg_class where relnamespace='mpp_essai'::regnamespace
    and relkind='r' and relname<>'horloge' loop
    begin
      execute format('delete from %s where false',t);
      raise exception 'Table non protégée';
    exception when sqlstate 'P7201' then compteur:=compteur+1;
    end;
  end loop;
  perform pg_temp.verifier(compteur>=15 and
    (select utilisee_a is null from mpp_essai.preuves where id=preuve)
    and (select version_regles=3 from mpp_essai.horloge)
    and (select count(*)=2 from mpp_essai.mp_simules),'aucun effet de bord');
  perform pg_temp.avance(0);
  perform pg_temp.verifier((select c.echeance-h.utile=interval '4 hours'
      from mpp_essai.cycles c cross join mpp_essai.horloge h where c.id=d)
    and (select count(*)=2 from mpp_essai.mp_simules),'pause de 90 h sans doublon');
  perform mpp_essai.inscrire(preuve);
  perform mpp_essai.regler_delais(direction,3,72,20,45,true,true,'{}');
  perform mpp_essai.suspendre(direction,autre.personne);
  perform pg_temp.verifier((select reexaminer_le-depuis=interval '45 days'
    from mpp_essai.conservation(direction) where profil=autre.personne),'conservation réglable sans effacement');
end;
$scenarios$;
rollback to savepoint avant_reglages;

-- Seuls les rappels dont l'heure arrive après l'ouverture du délai ont un sens.
do $court$
declare
  direction bytea:=pg_temp.ouvrir(null);
  j record;
  dossier uuid;
begin
  select * into strict j from pg_temp.preparer(9,8,true);
  perform mpp_essai.regler_delais(direction,1,8,6,90,true,false,array[24,4,12,2]);
  dossier:=mpp_essai.depart(j.principal);
  insert into mpp_essai.disponibilites(jeu,debut)
    select j.principal,instant+interval '72 hours' from mpp_essai.horloge;
  perform pg_temp.avance(0);
  perform pg_temp.avance(4);
  perform pg_temp.verifier((select array_agg(seuil order by emission)=array[0,4]
    from mpp_essai.mp_simules where cycle=dossier and phase='remplacement'),'8 h, avis puis H-4');
  perform mpp_essai.proposer(pg_temp.ouvrir(j.personne),dossier,j.secondaire,0);
  perform mpp_essai.trancher(direction,dossier,1,true);
  perform mpp_essai.regler_delais(direction,2,48,24,90,true,false,array[24,4,12,2]);
  perform pg_temp.avance(0);
  perform pg_temp.avance(4);
  perform pg_temp.avance(0);
  perform pg_temp.verifier((select array_agg(seuil order by emission)=array[0,2]
    from mpp_essai.mp_simules where cycle=dossier and phase='confirmation'),'6 h, avis puis H-2 malgré les nouveaux délais');
end;
$court$;
rollback to savepoint avant_reglages;

do $reprise$
declare
  direction bytea:=pg_temp.ouvrir(null);
  j record;
  dossier uuid;
begin
  select * into strict j from pg_temp.preparer(9,8,true);
  perform mpp_essai.regler_delais(direction,1,48,24,90,false,false,array[12]);
  dossier:=mpp_essai.depart(j.principal);
  insert into mpp_essai.disponibilites(jeu,debut)
    select j.principal,instant+interval '72 hours' from mpp_essai.horloge;
  perform mpp_essai.proposer(pg_temp.ouvrir(j.personne),dossier,j.secondaire,0);
  perform mpp_essai.trancher(direction,dossier,1,true);
  perform pg_temp.avance(0,true);
  perform pg_temp.avance(22,true);
  perform pg_temp.verifier((select count(*)=1 from mpp_essai.mp_simules
    where cycle=dossier and phase='confirmation'),'aucun envoi pendant la pause');
  perform pg_temp.avance(0);
  perform pg_temp.avance(0);
  perform pg_temp.verifier((select array_agg(seuil order by emission)=array[0,12]
    and bool_or(seuil=12 and texte like '%Délai restant, pause comprise · 2 h.') from mpp_essai.mp_simules
    where cycle=dossier and phase='confirmation'),'H-12 rattrapé une fois avec le délai restant, H-2 désactivé');
end;
$reprise$;
rollback to savepoint avant_reglages;
release savepoint avant_reglages;
\echo MPP-REGLAGES PASS autorisations, couverture de la pause, durees et rappels.
