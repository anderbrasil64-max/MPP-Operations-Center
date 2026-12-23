import { expect, test } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname, join } from "node:path";

test.use({ trace: "off", screenshot: "off", video: "off", serviceWorkers: "block" });
const site = "https://mpp-clan.fr/";
const alea = () => randomBytes(32).toString("hex");
const axe = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const types = {
  ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".html": "text/html", ".webp": "image/webp", ".jpg": "image/jpeg"
};
const bouton = (page, name) => page.getByRole("button", { name, exact: true });
const connecter = (page) => bouton(page, "Continuer avec Wargaming");
const reprendre = (page) => bouton(page, "Reprendre mon compte MPP");
const titre = (page, name) => page.getByRole("heading", { name, exact: true });

async function verifierVue(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const erreurs = await page.evaluate(async () =>
    (await window.axe.run(document)).violations.map((v) => v.id));
  expect(erreurs).toEqual([]);
}

// Charger l'artefact compilé, y compris sa CSP. Aucun accès au vrai site,
// à Supabase ou au fournisseur d'identité ne doit sortir de cette interception.
async function simuler(page, ouvert = true, serviceLocal = null) {
  await page.addInitScript({ path: axe });
  const contenu = (nom) => readFile(join("site-dist", nom));
  const config = (await contenu("js/config.js")).toString();
  const service = config.match(/supabaseUrl: "([^"]+)"/)[1] + "/functions/v1/mpp-comptes-wg/";
  const cors = {
    "access-control-allow-origin": site.slice(0, -1),
    "access-control-allow-headers": "content-type,x-mpp-session",
    "access-control-allow-methods": "POST, OPTIONS"
  };
  const session = alea();
  let empreinte, ticket;
  const suivi = {
    appels: [], erreurs: [], etat: "actif", grade: 3, wot: 3, valider: true,
    dossiers: [
      { dossier: randomUUID(), pseudo: "Alpin_27", grade: 11, wot: 4, revision: 1 },
      { dossier: randomUUID(), pseudo: "Delta_42", grade: 10, wot: 9, revision: 2 }
    ]
  };
  page.on("pageerror", () => suivi.erreurs.push("script"));
  await page.context().route("**/*", async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.origin === site.slice(0, -1)) {
      const nom = u.pathname.slice(1) || "index.html";
      const type = types[extname(nom)];
      if (!type || !/^[a-zA-Z0-9_./-]+$/.test(nom) || nom.includes("..")) return route.abort();
      let body = await contenu(nom);
      if (ouvert && nom === "js/config.js") {
        body = config.replace("accesWargamingOuvert: false", "accesWargamingOuvert: true");
      }
      return route.fulfill({ contentType: type, body });
    }
    if (!u.href.startsWith(service)) {
      suivi.erreurs.push("hors parcours");
      return route.abort();
    }
    if (serviceLocal) return serviceLocal(route, u);
    if (req.method() === "OPTIONS") return route.fulfill({ headers: cors, status: 204 });
    const action = u.pathname.split("/").at(-1);
    suivi.appels.push(action);
    if (action === "depart") {
      empreinte = u.searchParams.get("onglet");
      ticket = alea();
      return route.fulfill({ contentType: "text/html",
        body: '<!doctype html><meta http-equiv="refresh" content="0;url=' + site + "#mpp-wg=" + ticket + '">' });
    }
    const repondre = (json, status = 200) => route.fulfill({ json, status, headers: cors });
    const b = req.postDataJSON();
    if (action === "ouvrir") {
      if (!ticket || b.ticket !== ticket ||
        createHash("sha256").update(b.verificateur).digest("hex") !== empreinte ||
        b.ancienCode !== suivi.preuve) suivi.erreurs.push("preuve");
      ticket = null;
      return suivi.etat === "actif" ? repondre({ etat: "actif", session }) : repondre({ etat: suivi.etat }, 202);
    }
    if (req.headers()["x-mpp-session"] !== session) suivi.erreurs.push("session");
    if (suivi.panne) return repondre({ etat: "indisponible" }, 503);
    if (suivi.revoque) return repondre({ etat: "refus" }, 403);
    if (action === "moi") return repondre({
      etat: "actif", pseudo: "Eclaireur_07", grade: suivi.grade, wot: suivi.wot, droits: { valider: suivi.valider }
    });
    if (action === "file") return repondre({ etat: "file", dossiers: suivi.dossiers });
    if (action === "decider") {
      const d = suivi.dossiers.find((x) => x.dossier === b.dossier && x.revision === b.revision);
      if (!d || Object.keys(b).sort().join() !== "accord,dossier,revision") {
        suivi.erreurs.push("dossier");
        return repondre({ etat: "refus" }, 403);
      }
      suivi.dossiers = suivi.dossiers.filter((x) => x !== d);
      return repondre({ etat: b.accord ? "validation" : "rejet_promotion" });
    }
    if (action === "fermer") return repondre({ etat: "ferme" });
    suivi.erreurs.push("route");
    return route.abort();
  });
  return suivi;
}

test("Le site livré reste fermé et ne lance aucun appel de compte", async ({ page }) => {
  const suivi = await simuler(page, false);
  await page.goto(site + "?ouvrir=1#mpp-wg=refus");
  await expect(connecter(page)).toBeDisabled();
  await expect(reprendre(page)).toBeDisabled();
  await expect(page.getByText(/Maintenance en cours/)).toBeVisible();
  expect(page.url() === site).toBe(true);
  await verifierVue(page);
  expect(suivi.appels).toEqual([]);
  expect(suivi.erreurs).toEqual([]);
});

test("Reprise d’une fiche, retour nettoyé, code éphémère et attente sans session", async ({ page }) => {
  const suivi = await simuler(page);
  suivi.etat = "preuve_requise";
  await page.goto(site);
  await expect(connecter(page)).toBeEnabled();
  await verifierVue(page);
  await connecter(page).click();
  await expect(page.getByRole("alert")).toContainText("Pour reprendre ta fiche");
  suivi.etat = "attente";
  suivi.preuve = alea();
  await reprendre(page).click();
  const champ = page.getByLabel("Ancien code MPP", { exact: true });
  await expect(champ).toHaveAttribute("type", "password");
  expect(page.url() === site).toBe(true);
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
  await champ.fill(suivi.preuve);
  await champ.press("Enter");
  await expect(titre(page, "En attente de validation")).toBeVisible();
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
  expect(suivi.appels).toEqual(["depart", "ouvrir", "depart", "ouvrir"]);
  expect(suivi.erreurs).toEqual([]);
});

test("Reprise abandonnée ou expirée et retour sur un autre onglet", async ({ page }) => {
  const suivi = await simuler(page);
  await page.clock.install();
  await page.goto(site + "#mpp-wg=" + alea());
  await expect(page.getByRole("alert")).toContainText("Accès refusé");
  await reprendre(page).click();
  await bouton(page, "Annuler").click();
  await reprendre(page).click();
  await expect(page.getByLabel("Ancien code MPP", { exact: true })).toBeVisible();
  await page.clock.fastForward(91000);
  await expect(page.getByRole("alert")).toContainText("délai de reprise");
  expect(suivi.appels).toEqual(["depart", "depart"]);
  expect(suivi.erreurs).toEqual([]);
});

test("Un officier peut annuler, valider ou refuser les demandes puis se déconnecter", async ({ page }) => {
  const suivi = await simuler(page);
  suivi.dossiers.push({ pseudo: "Chef_51", grade: 11, wot: 1 }, { pseudo: "Pair_02", grade: 11, wot: 3 });
  await page.goto(site);
  await connecter(page).click();
  await expect(titre(page, "Demandes à valider · 2")).toBeVisible();
  await verifierVue(page);
  await bouton(page, "Valider Alpin_27").click();
  await page.keyboard.press("Escape");
  expect(suivi.appels).not.toContain("decider");
  await bouton(page, "Valider Alpin_27").click();
  await page.getByRole("dialog").getByRole("button", { name: "Valider" }).click();
  await expect(page.getByText("Compte validé.")).toBeVisible();
  await bouton(page, "Refuser Delta_42").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Refuser" }).click();
  await expect(page.getByText("Promotion refusée.")).toBeVisible();
  await expect(page.getByText("Aucune demande en attente.")).toBeVisible();
  expect(suivi.appels.filter((x) => x === "decider")).toHaveLength(2);
  await bouton(page, "Se déconnecter").click();
  await expect(page.getByText("Tu es déconnecté.")).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
  expect(suivi.erreurs).toEqual([]);
});

test("Une promotion ne donne aucun droit avant validation, une panne diffère du départ", async ({ page }) => {
  const suivi = await simuler(page);
  suivi.grade = 4;
  await page.goto(site);
  await connecter(page).click();
  await expect(page.getByText("Officier de combat")).toBeVisible();
  await expect(page.getByText(/promotion n’est pas validée/)).toBeVisible();
  suivi.panne = true;
  await bouton(page, "Actualiser").click();
  await expect(titre(page, "Vérification indisponible")).toBeVisible();
  await expect(titre(page, "Eclaireur_07")).toHaveCount(0);
  suivi.panne = false;
  suivi.grade = 3;
  suivi.valider = false;
  await bouton(page, "Réessayer").click();
  await expect(titre(page, "Eclaireur_07")).toBeVisible();
  suivi.revoque = true;
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("Accès refusé");
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
  expect(suivi.appels).not.toContain("file");
  expect(suivi.erreurs).toEqual([]);
});

test("Du navigateur au schéma MPP, reprise, premier commandant, décision et départ", async ({ page }) => {
  test.setTimeout(120000);
  const { baseJetableVide, fichier, reconstruirePhaseSix } = await import("../preproduction/base.mjs");
  const { preparerPremierCommandant } = await import("../preproduction/premier-commandant.mjs");
  const { fournisseursFictifs, origine, migration, retourSigne } = await import("../preproduction/fournisseurs-wg.mjs");
  const { creerComptes } = await import("../../supabase/wargaming/comptes.ts");
  const { clan, joueur, consulter, envoyer } = fournisseursFictifs();
  const chef = joueur(1, 1), membre = joueur(2, 4);
  const db = await baseJetableVide(true);
  const lire = async (q, p = []) => (await db.query(q, p)).rows;
  const ancien = alea();
  let visiteur = membre;
  try {
    const verifier = await reconstruirePhaseSix(db);
    await fichier(db, "supabase/tests/maintenance/00_simuler_planificateur.sql");
    await fichier(db, "supabase/maintenance/20261218170304_mpp_maintenance_write_guard.sql");
    await lire("select mpp_maintenance.piloter('fermer')");
    await fichier(db, migration);
    await verifier();
    await lire("select mpp_maintenance.piloter('ouvrir')");
    await lire("insert into public.joueurs(pseudo,roles,statut,code_acces_hash) " +
      "values($1,'SuperAdmin','Actif',app_private.credential_hash($2))", [membre.nom, ancien]);

    // Exécuter le vrai gestionnaire HTTP et son SQL. Seuls les deux
    // fournisseurs distants et le transport HTTPS restent simulés.
    const traiter = creerComptes({ origine, clan, lire, consulter, envoyer });
    const suivi = await simuler(page, true, async (route, u) => {
      const req = route.request();
      const cible = origine + u.pathname + u.search;
      const rep = await traiter(new Request(cible, {
        method: req.method(), headers: req.headers(), body: req.postDataBuffer()
      }));
      if (u.pathname.endsWith("/depart")) {
        const retour = await retourSigne(traiter, visiteur, rep);
        const destination = new URL(retour.headers.get("location"));
        if (destination.origin + "/" !== site || !/^#mpp-wg=[a-f0-9]{64}$/.test(destination.hash)) {
          throw new Error("Retour OpenID simulé refusé");
        }
        return route.fulfill({ contentType: "text/html",
          body: '<!doctype html><meta http-equiv="refresh" content="0;url=' + site + destination.hash + '">' });
      }
      return route.fulfill({
        status: rep.status, headers: Object.fromEntries(rep.headers), body: await rep.text()
      });
    });

    await page.goto(site);
    await reprendre(page).click();
    await page.getByLabel("Ancien code MPP", { exact: true }).fill(ancien);
    await bouton(page, "Vérifier mon code").click();
    await expect(titre(page, "En attente de validation")).toBeVisible();
    expect((await lire("select roles,statut from public.joueurs where pseudo=$1", [membre.nom]))[0])
      .toEqual({ roles: "Réserviste", statut: "Inactif" });
    await expect(preparerPremierCommandant({ db, clan, consulter })).rejects.toThrow("Désignation impossible");

    visiteur = chef;
    const officier = await page.context().newPage();
    await officier.goto(site);
    await connecter(officier).click();
    await expect(titre(officier, "En attente de validation")).toBeVisible();
    const dossier = await preparerPremierCommandant({ db, clan, consulter });
    expect(dossier.pseudo).toBe(chef.nom);
    await dossier.confirmer({ accord: true, reference: dossier.reference });
    await bouton(officier, "Retour à l’accueil").click();
    await connecter(officier).click();
    await bouton(officier, "Valider " + membre.nom).click();
    await officier.getByRole("dialog").getByRole("button", { name: "Valider" }).click();
    await expect(officier.getByText("Compte validé.")).toBeVisible();
    await officier.close();

    visiteur = membre;
    await bouton(page, "Retour à l’accueil").click();
    await connecter(page).click();
    await expect(titre(page, membre.nom)).toBeVisible();
    await expect(page.getByText("Officier de combat", { exact: true })).toHaveCount(2);
    await expect(page.getByText(/Demandes à valider/)).toHaveCount(0);
    membre.panne = true;
    await bouton(page, "Actualiser").click();
    await expect(titre(page, "Vérification indisponible")).toBeVisible();
    expect((await lire("select etat from mpp_wg.liens where compte=$1", [membre.n]))[0].etat).toBe("actif");
    membre.panne = false;
    membre.rang = 0;
    await bouton(page, "Réessayer").click();
    await expect(page.getByRole("alert")).toContainText("Accès refusé");
    expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
    expect((await lire("select etat,grade from mpp_wg.liens where compte=$1", [membre.n]))[0])
      .toEqual({ etat: "absent", grade: 11 });
    expect(suivi.erreurs).toEqual([]);
  } finally {
    await db.close();
  }
});
