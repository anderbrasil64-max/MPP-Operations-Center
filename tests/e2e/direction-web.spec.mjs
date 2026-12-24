import { expect, test } from "@playwright/test";
import { randomBytes, randomUUID, randomInt } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname, join } from "node:path";

test.use({ trace: "off", screenshot: "off", video: "off", serviceWorkers: "block" });
const site = "https://mpp-clan.fr";
const axe = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const types = { ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".html": "text/html", ".webp": "image/webp", ".jpg": "image/jpeg" };
const bouton = (page, name) => page.getByRole("button", { name, exact: true });
const acces = (page) => bouton(page, "Administration");
const titre = (page, name) => page.getByRole("heading", { name, exact: true });
const aléa = () => randomBytes(32).toString("hex");
async function verifier(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length, location.hash.length, location.search.length])).toEqual([0, 0, 0, 0]);
  expect(await page.evaluate(async () => (await window.axe.run(document)).violations.map(v => v.id))).toEqual([]);
}

// Aucune sortie du navigateur. Les jetons et le facteur sont créés pour chaque test.
async function simuler(page) {
  await page.addInitScript({path:axe});
  const config = await readFile("site-dist/js/config.js","utf8");
  const service = config.match(/supabaseUrl: "([^"]+)"/)[1];
  const facteur = randomUUID(), defi = randomUUID(), debut = aléa(), session = aléa();
  const code = String(randomInt(100000,1000000)), secret = aléa(), reference = randomUUID();
  const dossier = { dossier:randomUUID(), pseudo:"Alpin_27", grade:9, promotion:false };
  const discord = { demande:randomUUID(), pseudo:"Polar_04", nom:"Polar", grade:5 };
  const suivi = { code, secret, appels:[], erreurs:[], fin:Date.now()+850000, dossiers:[dossier], demandes:[discord] };
  const cors = { "access-control-allow-origin":site,
    "access-control-allow-headers":"apikey,authorization,content-type,x-mpp-direction",
    "access-control-allow-methods":"POST, OPTIONS, GET" };
  page.on("pageerror", () => suivi.erreurs.push("page"));
  await page.context().route("**/*", async r => {
    const req=r.request(), u = new URL(req.url());
    if (u.origin===site) {
      const fichier = u.pathname.slice(1)||"index.html";
      if (!/^[a-zA-Z0-9_./-]+$/.test(fichier) || fichier.includes("..") || !types[extname(fichier)] || req.method() !== "GET") return r.abort();
      return r.fulfill({ contentType:types[extname(fichier)], body:await readFile(join("site-dist",fichier)) });
    }
    const p = u.pathname, h = req.headers();
    if (u.origin!==service || h["x-mpp-session"] || h.cookie || u.href.includes(secret) || u.href.includes(session)) {
      suivi.erreurs.push("destination"); return r.abort();
    }
    if(req.method()==="OPTIONS") return r.fulfill({status:204,headers:cors});
    const repondre = (json,status=200) => r.fulfill({json,status,headers:cors});
    const corps=req.postDataJSON()||{};
    const verifierPreuve = attendu => { if(h.authorization !== "Bearer "+attendu) suivi.erreurs.push("session"); };
    if (p==="/auth/v1/token") {
      suivi.appels.push("identification");
      if (corps.password!==secret || u.search!=="?grant_type=password") return repondre({},400);
      return repondre({access_token:debut});
    }
    if (p==="/auth/v1/logout") {
      if(u.search!=="?scope=local" || ![debut,session].some(v=>h.authorization==="Bearer "+v)) suivi.erreurs.push("déconnexion");
      suivi.appels.push("sortie");
      return r.fulfill({status:204,headers:cors});
    }
    if(p.startsWith("/auth/v1/")) verifierPreuve(debut);
    if(p==="/auth/v1/user") return repondre({email_confirmed_at:new Date().toISOString(),
      factors:suivi.sansFacteur?[]:[{ id:facteur, status:"verified",factor_type:"totp" }]});
    if (p==="/auth/v1/factors/"+facteur+"/challenge") return repondre({id:defi});
    if (p==="/auth/v1/factors/"+facteur+"/verify") {
      suivi.appels.push("facteur");
      return corps.challenge_id===defi && corps.code===code && !suivi.rejet
        ? repondre({access_token:session}) : repondre({},400);
    }
    if (p==="/functions/v1/mpp-direction-session/direction") {
      verifierPreuve(session);
      if(h["x-mpp-direction"]!=="web" || req.method()!=="POST") suivi.erreurs.push("web");
      suivi.appels.push(corps.action);
      if (suivi.interdit) return repondre({},403);
      if (corps.action==="tableau") return repondre({ etat:"file",dossiers:suivi.dossiers,demandes:suivi.demandes,renouveler:suivi.expire,
        bilan:{actifs:12,lies:7,ouvertes:1},dates:[{nom:"Coupe des Alpes",jour:"2027-01-17"}],fin:suivi.fin });
      if (corps.action==="examinerMembre" && corps.dossier===dossier.dossier)
        return repondre({etat:"apercu",pseudo:dossier.pseudo,grade:9,promotion:false,reference,fin:Date.now()+110000});
      if (corps.action==="confirmerMembre" && corps.reference===reference) {
        if (corps.accord) suivi.dossiers=[];
        return repondre({etat:corps.accord?"valide":"annule"});
      }
      if (corps.action==="decider" && corps.demande===discord.demande) {
        suivi.demandes=[];return repondre({etat:"ok"});
      }
    }
    suivi.erreurs.push("appel");return r.abort();
  });
  return suivi;
}

async function premiere(page,s) {
  await page.goto(site);
  await acces(page).click();
  await page.getByLabel("Adresse e-mail",{exact:true}).fill("test@example.invalid");
  await page.getByLabel("Mot de passe",{exact:true}).fill(s.secret);
  await bouton(page,"Continuer").click();
}
async function seconde(page,s) {
  await page.getByLabel("Code de vérification",{exact:true}).fill(s.code);
  await bouton(page,"Ouvrir l’administration").click();
}

test("Accès privé distinct, validation, annulation et déconnexion",async({page})=>{
  const s=await simuler(page);
  await page.goto(site);
  await expect(page.locator("input")).toHaveCount(0);
  await acces(page).click();
  await expect(titre(page,"Accès privé")).toBeVisible();
  await verifier(page);
  await bouton(page,"Retour à la connexion").click();
  await expect(acces(page)).toBeVisible();
  expect(s.appels).toEqual([]);
  await premiere(page,s);
  await expect(titre(page,"Vérification en deux étapes")).toBeVisible();
  await expect(page.locator("input[type=password]")).toHaveCount(0);
  await verifier(page);
  await seconde(page,s);
  await expect(titre(page,"Tableau de bord")).toBeVisible();
  expect(s.appels).toEqual(["identification","facteur","tableau"]);
  for (const section of [".accueil-grille", ".duo-direction"]) {
    const aligne = await page.locator(section).evaluate(el => {
      const [a,b] = Array.from(el.children, c => c.getBoundingClientRect());
      return innerWidth > 820 ? Math.abs(a.top - b.top) < 1 : Math.abs(a.width - b.width) < 1;
    });
    expect(aligne).toBe(true);
  }
  await verifier(page);
  await bouton(page,"Toutes les demandes").click();
  await expect(titre(page,"File de validation")).toBeVisible();
  await verifier(page);
  await bouton(page,"Examiner Alpin_27").click();
  await page.getByRole("dialog").getByRole("button",{name:"Annuler"}).click();
  await expect(page.getByText("Décision annulée.")).toBeVisible();
  await bouton(page,"Examiner Alpin_27").click();
  await bouton(page,"Valider Alpin_27").click();
  await expect(page.getByText(/Validation enregistrée/)).toBeVisible();
  await expect(bouton(page,"Examiner Alpin_27")).toHaveCount(0);
  await bouton(page,"Valider la liaison de Polar_04").click();
  await bouton(page,"Valider la liaison").click();
  await expect(page.getByText("Liaison Discord validée.")).toBeVisible();
  await bouton(page,"Se déconnecter").click();
  await expect(acces(page)).toBeVisible();
  expect(s.appels.at(-1)).toBe("sortie");
  expect(s.erreurs).toEqual([]);
  await verifier(page);
});

test("Direction fermée sans deuxième facteur ou avec un code refusé",async({page})=>{
  const s=await simuler(page);
  s.sansFacteur=true;
  await premiere(page,s);
  await expect(page.getByRole("alert")).toBeVisible();
  s.sansFacteur=false;s.rejet=true;
  await premiere(page,s);
  await seconde(page,s);
  await expect(page.getByRole("alert")).toBeVisible();
  expect(s.appels).toEqual(["identification","sortie","identification","facteur","sortie"]);
  await expect(page.locator("input")).toHaveCount(0);
  expect(s.erreurs).toEqual([]);
});

test("Un refus du serveur ou une expiration supprime la vue privée",async({page})=>{
  const s=await simuler(page);
  s.interdit=true;
  await premiere(page,s);await seconde(page,s);
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(titre(page,"Tableau de bord")).toHaveCount(0);
  s.interdit=false;
  await page.clock.install();
  await premiere(page,s);await seconde(page,s);
  await expect(titre(page,"Tableau de bord")).toBeVisible();
  await page.clock.fastForward(901000);
  await expect(acces(page)).toBeVisible();
  await expect(page.getByText("Coupe des Alpes",{exact:true})).toHaveCount(0);
  expect(s.erreurs).toEqual([]);
  expect(s.appels.filter(v=>v==="sortie")).toHaveLength(2);
});

test("La file se recharge à l’ouverture, préserve la recherche et affiche les preuves expirées", async ({page})=>{
  const s = await simuler(page);
  const premier = s.dossiers.pop();
  await page.clock.install();
  await premiere(page,s);
  await seconde(page,s);
  await expect(titre(page,"Tableau de bord")).toBeVisible();
  s.dossiers.push(premier);
  await bouton(page,"Toutes les demandes").click();
  await expect(bouton(page,"Examiner Alpin_27")).toBeVisible();
  const recherche = page.getByLabel("Rechercher un membre");
  await recherche.fill("Chef");
  s.expire = [{ pseudo: "Chef_01" }];
  await page.clock.fastForward(26000);
  await expect(page.getByText("Reconnexion Wargaming requise")).toBeVisible();
  await expect(recherche).toHaveValue("Chef");
  await expect(bouton(page,"Examiner Chef_01")).not.toBeVisible();
  await verifier(page);
  await page.clock.fastForward(900000);
  await expect(acces(page)).toBeVisible();
  expect(s.appels).not.toContain("confirmerMembre");
});
