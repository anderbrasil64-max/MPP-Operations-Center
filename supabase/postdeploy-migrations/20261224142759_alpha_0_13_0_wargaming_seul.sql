-- Wargaming EU seul pour les joueurs. Aucune suppression de donnée dans la migration.
-- L'opération de remise à zéro, autorisée séparément, reste hors du registre.
begin;
set local search_path = '';
set local lock_timeout='4s';
set local statement_timeout='25s';
do $pre$
begin
  if current_user <> 'postgres' or session_user <> current_user
    or not exists(select from app_private.release_state where release_name='alpha_0_13_0' and phase=6)
    or not exists(select from mpp_maintenance.etat where manuelle and operation is null for update)
    or cardinality(mpp_maintenance.cibles()) <> 19 or mpp_wg.disponible()
    or to_regclass('mpp_wg.remises') is null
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
-- Les éventuelles lignes anciennes restent intactes jusqu'à l'opération distincte.
-- Toute écriture nouvelle est immédiatement soumise à cette règle.
alter table public.joueurs add constraint mpp_joueurs_wg_seul
  check (mot_de_passe is null and mot_de_passe_hash is null and code_acces_hash is null) not valid;
drop function mpp_wg.ouvrir(bytea,bytea,text,bytea,integer,bigint);
create function mpp_wg.ouvrir(ticket bytea, navigateur bytea, nouvelle bytea,
  lecture integer, date_lecture bigint)
returns text language plpgsql security invoker set search_path='' as $f$
declare
  p mpp_wg.preuves%rowtype;
  l mpp_wg.liens%rowtype;
  j public.joueurs%rowtype;
  issue uuid:=gen_random_uuid();
  instant timestamptz:=to_timestamp(date_lecture/1000.0);
  reponse text;
begin
  if not mpp_wg.disponible() then return 'maintenance'; end if;
  update mpp_wg.preuves set utilise=true where empreinte=ticket and onglet=navigateur and not utilise
    and cree>clock_timestamp()-interval '90 seconds' returning * into p;
  if not found or octet_length(nouvelle) is distinct from 32 then return 'refus'; end if;
  if instant is null or instant not between clock_timestamp()-interval '30 seconds' and clock_timestamp()+interval '5 seconds'
     or lecture is null or lecture not between 0 and 11 then return 'indisponible'; end if;
  perform pg_advisory_xact_lock(hashtextextended('identite-wg:'||p.compte::text,0));
  select * into l from mpp_wg.liens where compte=p.compte;
  if found then
    if l.clan<>p.clan or l.revision<>p.revision then return 'refus'; end if;
    reponse:=mpp_wg.observer(p.compte,p.clan,lecture,l.revision,date_lecture);
    if reponse='absent' and lecture>0 and lecture=p.rang and instant>=l.controle then
      update mpp_wg.liens set etat='attente',wot=lecture,grade=11,dossier=gen_random_uuid(),
        promotion_refusee=false,controle=instant,revision=revision+1 where joueur=l.joueur;
      insert into mpp_wg.decisions(dossier,joueur,motif,avant,apres) values(l.dossier,l.joueur,'retour',11,11);
      return 'attente';
    end if;
    if reponse<>'actif' then return reponse; end if;
    if lecture<>p.rang then return 'refus'; end if;
    select * into strict j from public.joueurs where id=l.joueur for update;
    if j.statut<>'Actif' or j.roles<>mpp_wg.role_site(l.grade) then return 'refus'; end if;
    update mpp_wg.liens set emission=issue where joueur=l.joueur;
    insert into app_private.sessions(id,token_hash,joueur_id,niveau,auth_version,expire_a,inactivite_expire_a)
      values(issue,nouvelle,l.joueur,'joueur',j.auth_version,clock_timestamp()+interval '2 hours',
          clock_timestamp()+interval '10 minutes');
    update mpp_wg.liens set emission=null where joueur=l.joueur;
    update public.joueurs set derniere_connexion=clock_timestamp() where id=l.joueur;
    return 'actif';
  end if;
  if lecture<>p.rang or p.revision<>0 then return 'refus'; end if;
  perform pg_advisory_xact_lock(hashtextextended('pseudo-wg:'||lower(p.pseudo),0));
  -- Une ressemblance de nom ne prouve jamais l'identité. Un compte connu
  -- a déjà été retrouvé par son numéro EU dans la branche précédente.
  if exists(select from public.joueurs where lower(btrim(pseudo))=lower(p.pseudo)) then
    return 'refus';
  end if;
  insert into public.joueurs(pseudo,roles,statut) values(p.pseudo,'Réserviste','Inactif') returning * into j;
  insert into mpp_wg.liens(joueur,compte,clan,etat,wot,controle)
    values(j.id,p.compte,p.clan,'attente',lecture,instant);
  return 'attente';
end;
$f$;
revoke all on function mpp_wg.ouvrir(bytea,bytea,bytea,integer,bigint) from public, anon, authenticated, service_role;
select mpp_maintenance.integrite();
commit;
