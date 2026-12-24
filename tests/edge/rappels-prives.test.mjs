import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { distribuer } from "../../supabase/wargaming/distribution.ts";
import { mesRappels, suivis, reconfirmer } from "../../supabase/wargaming/rappels.ts";
import { test } from "node:test";
import { baseJetableVide, fichier, reconstruirePhaseSix } from "../preproduction/base.mjs";
import { migration } from "../preproduction/fournisseurs-wg.mjs";
import { fermeture, ouvertureSansTaches } from "../preproduction/fermeture-rpc.mjs";
import { botPrive } from "../../supabase/wargaming/bot-prive.ts";

test("Rappels privés et reconfirmation sur une base jetable", async () => {
  const db = await baseJetableVide(true);
  try {
    const verifier = await reconstruirePhaseSix(db);
    await fichier(db, "supabase/tests/maintenance/00_simuler_planificateur.sql");
    await fichier(db, "supabase/maintenance/20261218170304_mpp_maintenance_write_guard.sql");
    await db.query("select mpp_maintenance.piloter('fermer')");
    await fichier(db, migration);
    await verifier();
    await fichier(db, fermeture);
    await fichier(db, "supabase/postdeploy-migrations/20261224133134_alpha_0_13_0_notifications_privees.sql");
    await assert.rejects(db.exec("delete from mpp_wg.remises where false"), {code:"PT503"});
    await fichier(db, ouvertureSansTaches);
    await scenario(db);
  } finally { await db.close(); }
});

async function scenario(db) {
 const lire = base => async (s,p=[]) => (await base.query(s,p)).rows;
 const q=lire(db),q2=lire(db);
 const [j]=await q("insert into public.joueurs(pseudo,roles,statut) values('Membre_Essai','Soldat','Actif') returning id");
 const m={joueur:Number(j.id),grade:8},joueur=m.joueur;
 const id=String(BigInt('10000000000000000')+BigInt(Math.floor(Math.random()*1e6)));
 const clan=13337;
 await q("insert into mpp_wg.liens(joueur,compte,clan,etat,wot,grade,controle) values($1,48932,$2,'actif',8,8,clock_timestamp())",[joueur,clan]);
 const valider=()=>q("insert into mpp_wg.decisions(joueur,dossier,motif,avant,apres) values($1,gen_random_uuid(),'validation',11,8)",[joueur]);
 await valider();
 assert.equal((await mesRappels(q,m,{action:'preferences'})).lie,false);
 await q("update public.joueurs set discord_id=$1 where id=$2",[id,joueur]);
 assert.equal((await mesRappels(q,m,{action:'preferences'})).lie,false);
 const [lien]=await q(`insert into public.discord_link_requests(joueur_id,pseudo,code_hash,statut,discord_id,discord_username,created_at,used_at,validated_at,validated_by,expires_at)
 values($1,'Membre_Essai',$2,'validee',$3,'Membre fictif',clock_timestamp(),clock_timestamp(),clock_timestamp(),'Officier_Essai',clock_timestamp()+interval '10 minutes') returning id`,[joueur,randomBytes(32).toString('hex'),id]);
 const preference=()=>mesRappels(q,m,{action:'preferences'});
 const modifier=(revision,active)=>mesRappels(q,m,{action:'modifierRappels',revision,active});
 assert.deepEqual(await preference(),{etat:"ok",lie:true,active:false,revision:null});
 const evenement=async (heure,etat="Présent")=>{
  const [competition]=await q("insert into public.competitions(nom,description,statut,roles_autorises,cree_par,fermeture_auto_active,notification_presence_active,rappel_presence_active) values($1,'Test','Ouverte','Officier,Strateur,Soldat,Recrue','Officier_Essai',false,false,false) returning id",["Tournoi_"+randomUUID().slice(0,8)]);
  const [d]=await q(`insert into public.dates_competition(competition_id,date_competition,horaires)
   select $1,h::date,to_char(h,'HH24:MI') from (select (clock_timestamp()+$2::int*interval '1 hour'-interval '2 minutes') at time zone 'Europe/Paris' as h) t returning id,date_competition::text as jour,horaires`,[competition.id,heure]);
  await q(`insert into public.presences(competition_id,joueur_id,pseudo,date_competition_id,date_competition,statut,horaires_disponibles,derniere_modification)
     values($1,$2,'Membre_Essai',$3,$4::date,$5,$6,clock_timestamp())`,[competition.id,joueur,d.id,d.jour,etat,d.horaires]);
  return Number(d.id);
 };
 const d12=await evenement(12),d2=await evenement(2,"Remplaçant"),dAutre=await evenement(36);
 await evenement(2,"Absent");
 let cas="envoye",appels=[],inclan=true,canaux=0;
 const fabrique=(requete)=>({q:requete,clan,verifier:async(n,g)=>inclan&&n===48932&&g===8,canal:async d=>{assert.equal(d,id);canaux++;return "local"},transmettre:async (c,t)=>{assert.equal(c,"local");appels.push(t);if(cas==="panne")throw Error("fictive");return cas}});
 const traiter=(r=q)=>distribuer(fabrique(r));
 await traiter();assert.equal(canaux,0);
 await modifier(null,true);
 await assert.rejects(modifier(null,false));
 assert.equal((await preference()).active,true);
 inclan=false;await traiter();assert.equal(canaux,0);inclan=true;
 const courant=await preference();await modifier(courant.revision,false);
 await traiter();assert.equal(canaux,0);
 await modifier((await preference()).revision,true);
 await Promise.all([traiter(),traiter(q2)]);
 assert.deepEqual(appels.sort(),['h12','h2']);
 await traiter();assert.equal(appels.length,2);
 cas="panne";await evenement(2);await traiter();await traiter();
 assert.equal(appels.length,3);
 assert.equal((await q("select count(*)::int as n from mpp_wg.remises where etat='incertain'"))[0].n,1);
 cas="reessai";await evenement(12);await traiter();await traiter();
 assert.equal(appels.length,4);
 await q("update mpp_wg.remises set modifie=clock_timestamp()-interval '61 seconds' where etat='reessai'");
 cas="envoye";await traiter();assert.equal(appels.length,5);
 await valider();const liste=await suivis(q,m);
 assert.equal(liste.length,5);
 await Promise.all([traiter(),traiter(q2)]);assert.equal(appels.filter(t=>t==='confirmation').length,1);
 const suivi=liste.find(s=>Number(s.jour)===d12);
 assert.ok(Number(suivi.minutes)>=1439);
 await assert.rejects(reconfirmer(q,m,{jour:d12,dossier:randomUUID()}));
 await reconfirmer(q,m,suivi);await assert.rejects(reconfirmer(q,m,suivi));
 await q("update public.presences set derniere_modification=clock_timestamp() where date_competition_id=$1",[dAutre]);
 await q("update mpp_wg.suivis set fin=mpp_wg.heure_utile()-interval '1 second'");
 assert.equal((await q("select mpp_wg.actualiser_suivis() as n"))[0].n,3);
 const statut=async d=>(await q("select statut from public.presences where date_competition_id=$1",[d]))[0].statut;
 assert.equal(await statut(d12),"Présent");assert.equal(await statut(d2),"Non renseigné");assert.equal(await statut(dAutre),"Présent");
 await evenement(2);await q("update public.discord_link_requests set validated_at=null where id=$1",[lien.id]);
 await traiter();assert.equal(appels.length,6);
 await q("select mpp_maintenance.piloter('fermer')");
 const maintenant=async()=>String((await q("select mpp_wg.heure_utile() as t"))[0].t);
 const t=await maintenant();
 await q("select pg_sleep(0.02)");
 assert.equal(await maintenant(),t);
 assert.equal((await traiter()).etat,"maintenance");
}

test("Bot privé simulé, identité Discord, mentions et livraison incertaine",async()=>{
 const id="123456789012345678",cible="123456789012345679";
 let mode=200,tiers=false;
 const bot=botPrive(randomBytes(24).toString("hex"),async (u,o)=>{
   assert.equal(o.redirect,"error");
   const corps=JSON.parse(o.body);
   if(u.endsWith("/users/@me/channels")){
     assert.equal(corps.recipient_id,id);
     return Response.json({type:1,id:cible,recipients:[{id:tiers?cible:id}]});
   }
   assert.ok(u.endsWith("/channels/"+cible+"/messages"));
   assert.deepEqual(corps.allowed_mentions,{parse:[]});
   assert.equal(corps.enforce_nonce,true);
   assert.equal(corps.nonce.length,25);
   return Response.json({channel_id:cible,id},{status:mode});
 });
 assert.equal(await bot.canal(id),cible);
 tiers=true;
 assert.equal(await bot.canal(id),null);
 for(const [code,etat] of [[200,"envoye"],[429,"reessai"],[502,"incertain"],[403,"refuse"]]){
   mode=code;
   assert.equal(await bot.transmettre(cible,"h2",randomUUID()),etat);
 }
 assert.equal(await bot.transmettre(cible,"inconnu",randomUUID()),"refuse");
});
