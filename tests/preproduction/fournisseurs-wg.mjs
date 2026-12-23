// Transport de qualification en mémoire partagé par les tests serveur et navigateur.
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomInt } from "node:crypto";
import { consulterOvh } from "../../supabase/wargaming/liaison.ts";
import { nomComptes } from "../../supabase/wargaming/controle.ts";

export const origine = "https://" + "a".repeat(20) + ".supabase.co";
export const racine = origine + "/functions/v1/" + nomComptes + "/";
const ns = "http://specs.openid.net/auth/2.0",
  op = "https://eu.wargaming.net/id/openid/";
const alea = () => randomBytes(32).toString("hex");
export const migration =
  "supabase/postdeploy-migrations/20261223203433_alpha_0_13_0_comptes_wargaming.sql";
const roles = [
  "",
  "commander",
  "executive_officer",
  "personnel_officer",
  "combat_officer",
  "intelligence_officer",
  "quartermaster",
  "recruitment_officer",
  "junior_officer",
  "private",
  "recruit",
  "reservist",
];

export function fournisseursFictifs() {
  const clan = randomInt(1000000, 2000000);
  const base = randomInt(10000000, 20000000);
  const profils = new Map();
  const joueur = (n, rang) => {
    const j = { n: base + n, rang, nom: "EssaiMPP_" + n };
    profils.set(j.n, j);
    return j;
  };
  const secret = randomBytes(32);
  const mac = (sens, texte) =>
    createHmac("sha256", secret).update("mpp/v1/" + sens + "\n" + texte).digest(
      "hex",
    );
  const consulter = consulterOvh(clan, secret.toString("hex"), async (s, m) => {
    if (m !== mac("demande", s)) throw new Error("Canal");
    const [, date, id, n, c] = JSON.parse(s);
    const j = profils.get(n);
    if (!j || j.panne) throw new Error("Indisponible");
    const texte = JSON.stringify([
      id,
      date,
      n,
      c,
      j.rang ? "-MPP1" : "hors_clan",
      j.rang ? roles[j.rang] : null,
    ]);
    return { texte, signature: j.invalide ? alea() : mac("reponse", texte) };
  });
  const envoyer = async (url, options) => {
    if (
      url === op && options.body.get("openid.mode") === "check_authentication"
    ) {
      return new Response("ns:" + ns + "\nis_valid:true\n");
    }
    if (
      options.method !== "GET" || !url.startsWith("https://eu.wargaming.net/id/")
    ) throw new Error("Destination");
    return new Response(
      '<xrds:XRDS xmlns:xrds="xri://$xrds" xmlns="xri://$xrd*($v*2.0)"><XRD>' +
        "<Service><Type>" + ns + "/signon</Type><URI>" + op +
        "</URI></Service></XRD></xrds:XRDS>",
      { headers: { "content-type": "application/xrds+xml" } },
    );
  };
  return { clan, joueur, consulter, envoyer };
}

export async function retourSigne(autorisations, j, depart) {
  assert.equal(depart.status, 303);
  const cookie = depart.headers.get("set-cookie").split(";")[0];
  const retour = new URL(
    new URL(depart.headers.get("location")).searchParams.get(
      "openid.return_to",
    ),
  );
  const identite = "https://eu.wargaming.net/id/" + j.n + "-" + j.nom + "/";
  const assertion = {
    ns,
    mode: "id_res",
    op_endpoint: op,
    return_to: retour.href,
    claimed_id: identite,
    identity: identite,
    assoc_handle: alea(),
    sig: alea(),
    signed:
      "op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle",
    response_nonce: new Date().toISOString().slice(0, 19) + "Z" + alea(),
  };
  for (const [k, v] of Object.entries(assertion)) {
    retour.searchParams.set("openid." + k, v);
  }
  return autorisations(new Request(retour, { headers: { cookie } }));
}
