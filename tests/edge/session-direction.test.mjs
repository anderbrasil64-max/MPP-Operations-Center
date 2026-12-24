import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { creerVerification } from "../../supabase/direction/session.ts";
import { cibleAutorisee } from "../../supabase/direction/perimetre.ts";

const source="https://"+"q".repeat(20)+".supabase.co";
const url=source+"/functions/v1/mpp-direction-session";
const preuve=Array.from({ length:3 },()=>randomBytes(20).toString("base64url")).join(".");
const titulaire=randomUUID(),session=randomUUID(),facteur=randomUUID();
const reserve=randomBytes(32).toString("hex");
function demande(route=url,autres={},body="{}"){
  return new Request(route,{method:"POST",body,headers:{authorization:"Bearer "+preuve,
    "content-type":"application/json","content-length": String(body.length),...autres}});
}
function pilote(options={}){
  const appels=[];
  const claims={sub:titulaire,session_id:session,aal:"aal2",aud:"authenticated",
    iss:source+"/auth/v1",exp:Math.floor(Date.now()/1000)+600};
  const traiter=creerVerification(source,options.reserve??reserve,async v=> {
    if(options.erreur)throw Error();
    return v===preuve ? {...claims,...options.claims} : null;
  },async (q,p)=>{
    appels.push(q);
    if(!/^select\b/i.test(q.trim()) || /\b(update|insert|delete|joueurs|discord_id|auth_version|revoque_a)\b/i.test(q))
      throw Error("Lecture inattendue");
    if(q.includes("as titulaire"))return options.revoquee?[]:[{titulaire,session,facteur,confirme:Date.now()-100,...options.identite}];
    assert.deepEqual(p.slice(0,3),[titulaire,facteur,session]);
    if(p[4]!==reserve || options.retrait)return [];
    return [{ferme:!options.ouvert}];
  });
  return {traiter,appels};
}
test("Passerelle privée · titulaire et TOTP frais, aucune donnée joueur",async()=>{
  for(const path of [url,source+"/mpp-direction-session"]){
    const {traiter,appels}=pilote();
    const r=await traiter(demande(path));
    assert.equal(r.status,200);
    assert.deepEqual(await r.json(),{etat:"prive",maintenance:true,decisions:false});
    assert.match(r.headers.get("cache-control"),/no-store/);
    assert.equal(appels.length,2);
  }
});
test("Passerelle privée · refus avant toute lecture sensible",async()=>{
  const {traiter,appels}=pilote();
  for(const req of [new Request(url),demande(url+"/decider"),demande(url+"?a=1"),demande(url,{origin:source}),
    demande(url,{cookie:"x=y"}),demande(url,{"x-mpp-session":"x"}),demande(url,{authorization:""}),
    demande(url,{authorization:"Bearer a.b.c"}),demande(url,{},"[]"),demande(url,{},"{} "),demande(url,{},'{"grade":1}'),
    demande(url,{"content-length":"2"},"{}extra"),demande(url,{"content-type":"text/plain"})]){
    assert.equal((await traiter(req)).status,403);
  }
  assert.equal(appels.length,0);
});
test("Contrôle privé · exclusion figée côté serveur, refus des requêtes de décision et des champs client",async()=>{
  const fiche=randomBytes(32).toString("hex");
  const claims={sub:titulaire,session_id:session,aal:"aal2",aud:"authenticated",iss:source+"/auth/v1",exp:Math.floor(Date.now()/1000)+600};
  let lectures=0;
  const lire=async (q,p)=>{
    lectures++;
    assert.match(q,/^select/i);
    assert.doesNotMatch(q,/\b(insert|update|delete|truncate|alter|drop)\b/i);
    if(q.includes("as titulaire"))return [{titulaire,session,facteur,confirme:Date.now()-50}];
    assert.ok(q.includes("mpp-exclusion-v1:"));
    assert.equal(p[5],fiche);
    return [{ferme:true,personnel:"12"}];
  };
  const garder=creerVerification(source,reserve,async p=>p===preuve?claims:null,lire,fiche);
  const chemin=url+"/controle";
  for(const req of [demande(chemin+"?cible=1"),demande(chemin,{},'{"exclure":1}'),demande(chemin,{origin:source}),
    demande(chemin,{cookie:"x=y"}),demande(chemin+"/decider"),demande(url+"/confirmerPremier"),demande(chemin,{authorization:"Bearer a.b.c"})]){
    assert.equal((await garder(req)).status,403);
  }
  assert.equal(lectures,0);
  for(const adresse of [chemin,source+"/mpp-direction-session/controle"]){
    const r=await garder(demande(adresse));
    assert.equal(r.status,200);
    assert.deepEqual(await r.json(),{etat:"prive",maintenance:true,decisions:false,exclusion:true});
  }
  assert.equal(lectures,4);
});
test("Périmètre du propriétaire · seule une fiche distincte et vérifiable est admissible",()=>{
  assert.equal(cibleAutorisee(12,13),true);
  for(const n of [12,0,-1,NaN,null,undefined,Number.MAX_SAFE_INTEGER+1,"13"]){
    assert.equal(cibleAutorisee(12,n),false);
    assert.equal(cibleAutorisee(n,12),false);
  }
});
test("Passerelle privée · refus du mauvais projet, de la maintenance levée et des sessions périmées",async()=>{
  for(const etat of [{claims:{aal:"aal1"}},{claims:{exp:1}},{claims:{aud:"anon"}},{claims:{iss:"https://autre.invalid"}},
    {identite:{confirme:Date.now()-900001}},{identite:{confirme:Date.now()+10000}},
    {erreur:true},{revoquee:true},{retrait:true},{ouvert:true},{reserve:randomBytes(32).toString("hex")}]){
    const r=await pilote(etat).traiter(demande());
    assert.equal(r.status,403);
    assert.equal(await r.text(),"");
  }
  assert.equal((await pilote({reserve:""}).traiter(demande())).status,503);
});
