-- Deux dossiers fictifs, aucune adresse ou identité réelle.
begin;
do $simulation$
declare
  j bigint;
  emission_id uuid:=gen_random_uuid();
  info record;
begin
  if current_database() !~ '^mpp_maintenance_[0-9]+_[0-9a-f]{10}$'
     or not mpp_wg.disponible() then raise exception 'Base jetable attendue'; end if;
  for info in select * from (values
     ('TestWgOfficier','Officier','Actif',3,3,'actif',1),
     ('TestWgCandidat','Réserviste','Inactif',9,11,'attente',2))
      as t(pseudo,role_site,statut,wot,grade,etat,compte)
  loop
    insert into public.joueurs(pseudo,roles,statut)
      values(info.pseudo,info.role_site,info.statut) returning id into j;
    insert into mpp_wg.liens(joueur,compte,clan,etat,wot,grade,controle,emission)
      values(j,info.compte,1,info.etat,info.wot,info.grade,clock_timestamp(),emission_id);
    if info.compte=1 then
      insert into app_private.sessions(id,token_hash,joueur_id,niveau,auth_version,expire_a,inactivite_expire_a)
        select emission_id,extensions.gen_random_bytes(32),j,'joueur',auth_version,
          now()+interval '10 minutes',now()+interval '5 minutes' from public.joueurs where id=j;
    end if;
    update mpp_wg.liens set emission=null where joueur=j;
  end loop;
end;
$simulation$;
commit;
