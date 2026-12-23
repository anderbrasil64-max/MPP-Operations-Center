import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { creerDirection } from "../../supabase/direction/console.ts";
import { fournisseurDirection } from "../../supabase/direction/identite.ts";
import { origine } from "../preproduction/fournisseurs-wg.mjs";

export async function verifierDirection({ sessions, joueurs, lire, banc, clan, consulter, post }) {
  // Cette base jetable a déjà validé les onze grades et les demandes signées fictives.
  const [base] = await lire("select current_database() ~ '^mpp_maintenance_[0-9]+_[a-f0-9]{10}$' " +
    "and to_regnamespace('supabase_migrations') is null and to_regnamespace('auth') is null as ok");
  assert.ok(base.ok);
  const titulaire=randomUUID(), facteur=randomUUID(), session=randomUUID();
  const ticket=randomBytes(48).toString("base64url");
  const [ancien]=await lire("select count(*)::int as nb from public.joueurs");
  const [officier]=await lire("select joueur from mpp_wg.liens where compte=$1",[joueurs[3].n]);
  await lire("create schema auth");
  await lire("create table auth.users(id uuid, email_confirmed_at timestamptz, is_anonymous boolean, deleted_at timestamptz, banned_until timestamptz)");
  await lire("create table auth.sessions(id uuid,user_id uuid,factor_id uuid,aal text,created_at timestamptz,not_after timestamptz)");
  await lire("create table auth.mfa_factors(id uuid,user_id uuid,factor_type text,status text,last_challenged_at timestamptz)");
  await lire("create table auth.mfa_amr_claims(session_id uuid,authentication_method text,updated_at timestamptz)");
  await lire("insert into auth.users values($1,now(),false,null,null)",[titulaire]);
  await lire("insert into auth.sessions values($1,$2,$3,'aal2',now()-interval '1 minute',null)",[session,titulaire,facteur]);
  await lire("insert into auth.mfa_factors values($1,$2,'totp','verified',now())",[facteur,titulaire]);
  await lire("insert into auth.mfa_amr_claims values($1,'totp',now())",[session]);
  const claims={sub:titulaire,session_id:session,aal:"aal2",aud:"authenticated",iss:origine+"/auth/v1",exp:Math.floor(Date.now()/1000)+900};
  let appels=0,controle;
  const config={ titulaire,facteur,clan,exclure:Number(officier.joueur),transaction:banc.config.transaction,
    authentifier:fournisseurDirection(origine,async p=> p===ticket ? claims : null),
    consulter:async (n,usage) => {
      appels++;
      assert.equal(n, joueurs[1].n);
      if(controle)await controle();
      return consulter(n,usage);
    }
  };
  const traiter=creerDirection(config);
  const ouvrir = (preuve=ticket) => traiter(preuve,{action:"file"});
  for(const s of sessions.slice(1))assert.equal((await ouvrir(s)).etat,"refus");
  assert.equal((await post("moi",{},ticket)).status,403);
  for(const variante of [{titulaire:randomUUID()},{facteur:randomUUID()}])
    assert.equal((await creerDirection({...config,...variante})(ticket,{action:"file"})).etat,"refus");
  for(const [k,v] of Object.entries({aal:"aal1",session_id:randomUUID(),exp:1,iss:"https://autre.invalid"})){
    const initial=claims[k];claims[k]=v;
    assert.equal((await ouvrir()).etat,"refus");
    claims[k]=initial;
  }
  await lire("update auth.mfa_amr_claims set updated_at=now()-interval '16 minutes'");
  assert.equal((await ouvrir()).etat,"refus");
  await lire("update auth.mfa_amr_claims set updated_at=now()");
  const file=await ouvrir();
  assert.equal(file.etat,"file");
  assert.equal(appels,0);
  assert.ok(!file.demandes.some(d=>d.pseudo===joueurs[3].nom));
  const chef=file.demandes.find(d=>d.pseudo===joueurs[1].nom);
  assert.equal(chef.grade,1);
  const decision={action:"decider",demande:chef.demande,accord:true};
  assert.equal((await traiter(ticket,{...decision,grade:0})).etat,"refus");
  assert.equal((await traiter(ticket,{action:"presence"})).etat,"refus");
  assert.equal((await post("clan",{...decision,action:"deciderDiscord"},sessions[1])).status,403);
  joueurs[1].panne=true;
  assert.equal((await traiter(ticket,decision)).etat,"indisponible");
  joueurs[1].panne=false;
  controle=async()=>lire("update auth.sessions set not_after=now()");
  assert.equal((await traiter(ticket,decision)).etat,"refus");
  await lire("update auth.sessions set not_after=null");
  controle=null;
  assert.equal((await traiter(ticket,decision)).etat,"ok");
  assert.equal((await traiter(ticket,decision)).etat,"refus");
  const [apres]=await lire("select count(*)::int as nb from public.joueurs");
  assert.equal(apres.nb,ancien.nb);
  const [resultat]=await lire("select j.discord_id is not null as lie,l.grade from mpp_wg.liens l join public.joueurs j on j.id=l.joueur where l.compte=$1",[joueurs[1].n]);
  assert.equal(resultat.lie,true);
  assert.equal(resultat.grade,1);
  await lire("update auth.mfa_factors set status='unverified'");
  assert.equal((await ouvrir()).etat,"refus");
  await lire("drop table auth.mfa_amr_claims, auth.mfa_factors, auth.sessions, auth.users");
  await lire("drop schema auth");
}
