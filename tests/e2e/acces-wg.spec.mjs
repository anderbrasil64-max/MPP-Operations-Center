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


async function naviguer(page, nom) {
  const menu = page.locator("#navigation-clan");
  await expect(page.locator("#barre-clan")).toBeVisible();
  if (page.viewportSize().width < 980 && !(await menu.isVisible())) await bouton(page, "Menu").click();
  await bouton(menu, nom).click();
}
const pilotage = {
  etat: "ok", joueurs: { total: 4, actifs: 4, inactifs: 0, suspendus: 0, semaine: 2, mois: 4, anciens: 0, jamais: 0 },
  competitions: { ouvertes: 0, brouillons: 0, fermees: 0, archivees: 0 }
};

async function verifierVue(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const erreurs = await page.evaluate(async () =>
    (await window.axe.run(document)).violations.map(v => ({
      id:v.id, cibles:v.nodes.map(n => [n.target, n.any.map(a => a.id === "color-contrast" ? a.data : null)])
    })));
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
      if (!ouvert && nom === "js/config.js") {
        body = config.replace("accesWargamingOuvert: true", "accesWargamingOuvert: false");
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
        Object.keys(b).sort().join() !== "ticket,verificateur") suivi.erreurs.push("preuve");
      ticket = null;
      return suivi.etat === "actif" ? repondre({ etat: "actif", session }) : repondre({ etat: suivi.etat }, 202);
    }
    if (req.headers()["x-mpp-session"] !== session) suivi.erreurs.push("session");
    if (suivi.panne) return repondre({ etat: "indisponible" }, 503);
    if (suivi.revoque) return repondre({ etat: "refus" }, 403);
    if (action === "moi") return repondre({
      etat: "actif", pseudo: "Eclaireur_07", grade: suivi.grade, wot: suivi.wot, repere: suivi.repere,
      droits: { valider: suivi.valider, discord: true, presence: suivi.droitsForces || suivi.grade < 11,
        competitions: suivi.droitsForces || suivi.grade <= 4, presencesGenerales: suivi.droitsForces || suivi.grade <= 4 }
    });
    if (action === "clan" && b.action === "tableau") return repondre(pilotage);
    if (action === "clan" && b.action === "effectif") return repondre({ etat:"ok", membres:[] });
    if (action === "clan" && suivi.clan) return suivi.clan(b, repondre);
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

test("La version à livrer ne propose que Wargaming sans démarrer de connexion automatique", async ({ page }) => {
  const suivi = await simuler(page);
  await page.goto(site);
  await expect(connecter(page)).toBeEnabled();
  await expect(reprendre(page)).toHaveCount(0);
  await expect(page.getByText(/Maintenance en cours/)).toHaveCount(0);
  await verifierVue(page);
  expect(suivi.appels).toEqual([]);
  expect(suivi.erreurs).toEqual([]);
});

test("Le repli en maintenance bloque la connexion et les appels de compte", async ({ page }) => {
  const suivi = await simuler(page, false);
  await page.goto(site + "?ouvrir=1#mpp-wg=refus");
  await expect(connecter(page)).toBeDisabled();
  await expect(reprendre(page)).toHaveCount(0);
  await expect(page.getByText(/Maintenance en cours/)).toBeVisible();
  expect(page.url() === site).toBe(true);
  await verifierVue(page);
  expect(suivi.appels).toEqual([]);
  expect(suivi.erreurs).toEqual([]);
});

test("Première connexion par Wargaming seul, retour nettoyé sans mot de passe", async ({ page }) => {
  const suivi = await simuler(page);
  suivi.etat = "attente";
  await page.goto(site);
  await connecter(page).click();
  await expect(titre(page, "En attente de validation")).toBeVisible();
  expect(page.url() === site).toBe(true);
  await expect(page.locator("input[type=password]")).toHaveCount(0);
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
  expect(suivi.appels).toEqual(["depart", "ouvrir"]);
  expect(suivi.erreurs).toEqual([]);
});

test("Retour hors onglet et ancien marqueur de reprise ignoré", async ({ page }) => {
  const suivi = await simuler(page);
  await page.goto(site);
  await page.evaluate(() => sessionStorage.setItem("mpp.wg.reprise", "oui"));
  await page.goto(site + "?retour=1#mpp-wg=" + alea());
  await expect(page.getByRole("alert")).toContainText("Accès refusé");
  await expect(page.locator("input[type=password]")).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
  expect(suivi.appels).toEqual([]);
  expect(suivi.erreurs).toEqual([]);
});

test("Un officier peut annuler, valider ou refuser les demandes puis se déconnecter", async ({ page }) => {
  const suivi = await simuler(page);
  suivi.dossiers.push({ pseudo: "Chef_51", grade: 11, wot: 1 }, { pseudo: "Pair_02", grade: 11, wot: 3 });
  await page.goto(site);
  await connecter(page).click();
  await bouton(page, "Demandes à valider · 2").click();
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
  await expect(page.locator(".fiche-joueur").getByText("Eclaireur_07", { exact:true })).toHaveCount(0);
  suivi.panne = false;
  suivi.grade = 3;
  suivi.valider = false;
  await bouton(page, "Réessayer").click();
  await expect(page.locator(".fiche-joueur").getByText("Eclaireur_07", { exact:true })).toBeVisible();
  suivi.revoque = true;
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("Accès refusé");
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
  expect(suivi.appels).not.toContain("file");
  expect(suivi.erreurs).toEqual([]);
});

test("Navigation des onze grades et limites même si les droits affichés sont trop larges", async ({ page }) => {
  const suivi = await simuler(page);
  await page.goto(site);
  for (let grade = 1; grade <= 11; grade++) {
    suivi.grade = grade;
    suivi.wot = grade;
    suivi.droitsForces = true;
    if (grade === 1) await connecter(page).click();
    else await bouton(page, "Actualiser").click();
    await expect(page.locator(".fiche-joueur").getByText("Eclaireur_07", { exact:true })).toBeVisible();
    const nav = page.locator("#navigation-clan");
    if (page.viewportSize().width < 980) await bouton(page, "Menu").click();
    await expect(bouton(nav, "Liaison Discord")).toHaveCount(1);
    await expect(bouton(nav, "Calendrier personnel")).toHaveCount(grade < 11 ? 1 : 0);
    await expect(bouton(nav, "Mes compétitions")).toHaveCount(grade < 11 ? 1 : 0);
    await expect(bouton(nav, "Paramètres des rappels Discord")).toHaveCount(grade < 11 ? 1 : 0);
    await expect(bouton(nav, "Espace officier")).toHaveCount(grade <= 4 ? 1 : 0);
    await expect(nav.getByText("Gestion du clan")).toHaveCount(0);
    await expect(nav.getByText("Code personnel")).toHaveCount(0);
    if (page.viewportSize().width < 980) await page.keyboard.press("Escape");
    await expect(page.getByText(/Demandes à valider/)).toHaveCount(grade <= 3 ? 1 : 0);
  }
  expect(suivi.appels.filter(a => a === "file")).toHaveLength(3);
  expect(suivi.erreurs).toEqual([]);
});

async function confirmerDepuisDirection(page, parametres, chef) {
  const { simulationDirection } = await import("../preproduction/direction-jetable.mjs");
  const { lire } = parametres;
  const direction = await simulationDirection(parametres);
  const prive = await page.context().newPage();
  const origine = "https://direction.invalid/";
  const erreurs = [];
  try {
    await prive.route("**/*", async r => {
      const url = r.request().url();
      if (url === origine) return r.fulfill({ contentType:"text/html", body:
        '<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Accès privé MPP</title><link rel="stylesheet" href="/console.css"></head><body><main></main></body></html>' });
      for (const f of ["console.css", "console.mjs"]) if (url === origine+f)
        return r.fulfill({ contentType: f.endsWith(".css") ? "text/css" : "text/javascript", body: await readFile("direction/"+f) });
      erreurs.push("requête inattendue");
      return r.abort();
    });
    await prive.goto(origine);
    await prive.addScriptTag({ path: axe });
    // L'identité et la base restent dans le processus du test. La page ne
    // reçoit que les réponses destinées à l'interface et une référence brève.
    await prive.exposeFunction("controleDirectionJetable", direction.appeler);
    await prive.evaluate(async () => {
      const { ouvrirConsole } = await import("/console.mjs");
      let ouvert;
      ouvrirConsole(document.querySelector("main"), {
        identifier: async () => (ouvert = Object.freeze({})),
        fermer: async () => { ouvert = undefined; },
        requete: async (canal, b) => {
          if (!ouvert || ouvert !== canal) throw Error();
          return window.controleDirectionJetable(b);
        }
      });
    });
    const examiner = bouton(prive, "Examiner le dossier du commandant");
    const confirmer = bouton(prive, "Confirmer la simulation pour " + chef.nom);
    await bouton(prive, "Vérifier mon identité").click();
    await examiner.click();
    await expect(titre(prive, chef.nom)).toBeVisible();
    await expect(prive.getByText("Simulation sur une copie · Aucun droit réel")).toBeVisible();
    await verifierVue(prive);
    await bouton(prive, "Annuler").click();
    await expect(prive.getByText("Simulation annulée.")).toBeVisible();
    expect(await lire("select grade,etat from mpp_wg.liens where compte=$1", [chef.n]))
      .toEqual([{ grade: 11, etat: "attente" }]);
    await examiner.click();
    await confirmer.focus();
    await prive.keyboard.press("Enter");
    await expect(prive.getByText("Simulation réussie. Aucun droit réel attribué.")).toBeVisible();
    await expect(examiner).toHaveCount(0);
    expect(await lire("select grade,etat from mpp_wg.liens where compte=$1", [chef.n]))
      .toEqual([{ grade: 1, etat: "actif" }]);
    expect(await lire("select 1 from app_private.sessions where revoque_a is null")).toEqual([]);
    await bouton(prive, "Fermer ma session privée").click();
    await expect(prive.getByText("Session privée fermée.")).toBeVisible();
    expect(await prive.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
    expect(erreurs).toEqual([]);
  } finally {
    await prive.close();
    await direction.fermer();
  }
}

test("Du navigateur au schéma MPP, compte neuf, premier commandant, décision et départ", async ({ page }) => {
  test.setTimeout(120000);
  const { baseJetableVide, fichier, reconstruirePhaseSix } = await import("../preproduction/base.mjs");
  const { preparerPremierCommandant } = await import("../preproduction/premier-commandant.mjs");
  const { fournisseursFictifs, origine, migration, retourSigne } = await import("../preproduction/fournisseurs-wg.mjs");
  const { creerComptes } = await import("../../supabase/wargaming/comptes.ts");
  const { clan, joueur, consulter, envoyer } = fournisseursFictifs();
  const chef = joueur(1, 1), membre = joueur(2, 4);
  const db = await baseJetableVide(true);
  const lire = async (q, p = []) => (await db.query(q, p)).rows;
  let visiteur = membre;
  try {
    const verifier = await reconstruirePhaseSix(db);
    await fichier(db, "supabase/tests/maintenance/00_simuler_planificateur.sql");
    await fichier(db, "supabase/maintenance/20261218170304_mpp_maintenance_write_guard.sql");
    await lire("select mpp_maintenance.piloter('fermer')");
    await fichier(db, migration);
    await verifier();
    const { fermeture, ouvertureSansTaches } = await import("../preproduction/fermeture-rpc.mjs");
    await fichier(db, fermeture);
    await fichier(db, "supabase/postdeploy-migrations/20261224133134_alpha_0_13_0_notifications_privees.sql");
    await fichier(db, "supabase/postdeploy-migrations/20261224142759_alpha_0_13_0_wargaming_seul.sql");
    await fichier(db, "supabase/postdeploy-migrations/20261227180825_alpha_0_15_0_couleur_compte.sql");
    await fichier(db, ouvertureSansTaches);

    // Exécuter le vrai gestionnaire HTTP et son SQL. Seuls les deux
    // fournisseurs distants et le transport HTTPS restent simulés.
    const { activitesJetables } = await import("../preproduction/activites-wg.mjs");
    const banc = activitesJetables(db);
    const traiter = creerComptes({ origine, clan, lire, consulter, envoyer, ...banc.config });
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
    await connecter(page).click();
    await expect(titre(page, "En attente de validation")).toBeVisible();
    expect((await lire("select roles,statut from public.joueurs where pseudo=$1", [membre.nom]))[0])
      .toEqual({ roles: "Réserviste", statut: "Inactif" });
    await expect(preparerPremierCommandant({ db, clan, consulter })).rejects.toThrow("Désignation impossible");

    visiteur = chef;
    const officier = await page.context().newPage();
    await officier.goto(site);
    await connecter(officier).click();
    await expect(titre(officier, "En attente de validation")).toBeVisible();
    await expect(officier.getByRole("timer")).toContainText("Temps restant");
    await expect(page.getByRole("timer")).toHaveCount(0);
    const [profilPrive] = await lire("select id from public.joueurs where pseudo=$1", [membre.nom]);
    await confirmerDepuisDirection(page, { db, lire, banc, clan, consulter, exclure: Number(profilPrive.id) }, chef);
    await expect(titre(officier, "En attente de validation")).toBeVisible();
    await bouton(officier, "Retour à l’accueil").click();
    await connecter(officier).click();
    await bouton(officier, "Demandes à valider · 1").click();
    await bouton(officier, "Valider " + membre.nom).click();
    await officier.getByRole("dialog").getByRole("button", { name: "Valider" }).click();
    await expect(officier.getByText("Compte validé.")).toBeVisible();

    visiteur = membre;
    await bouton(page, "Retour à l’accueil").click();
    await connecter(page).click();
    await expect(page.locator(".fiche-joueur").getByText(membre.nom, { exact:true })).toBeVisible();
    await expect(page.getByText("Officier de combat", { exact: true })).toHaveCount(1);
    await expect(page.getByText(/Demandes à valider/)).toHaveCount(0);
    await naviguer(page, "Apparence");
    const palette = page.getByRole("dialog");
    await bouton(palette, "Bleu glacier").click();
    await expect(page.locator("html")).toHaveAttribute("data-accent", "bleu");
    await page.keyboard.press("Escape");
    await expect(page.locator("html")).toHaveAttribute("data-accent", "orange");
    await naviguer(page, "Apparence");
    await palette.getByLabel("Code hexadécimal").fill("#042");
    await expect(bouton(palette, "Enregistrer")).toBeDisabled();
    await palette.getByLabel("Code hexadécimal").fill("#082F61");
    await verifierVue(page);
    await bouton(palette, "Enregistrer").click();
    await expect(page.getByText("Couleur enregistrée sur ton compte.")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-accent", "personnel");
    expect(await page.evaluate(() => localStorage.length)).toBe(0);
    await bouton(page, "Se déconnecter").click();
    await expect(connecter(page)).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-accent", "orange");
    await connecter(page).click();
    await expect(page.locator("html")).toHaveAttribute("data-accent", "personnel");
    await naviguer(page, "Espace officier");
    await expect(titre(page, "Tableau de bord officier")).toBeVisible();
    await verifierVue(page);
    await naviguer(page, "Apparence");
    await expect(palette.getByLabel("Couleur personnalisée")).toHaveValue("#082f61");
    await bouton(palette, "Menthe").click();
    await bouton(palette, "Enregistrer").click();
    await expect(page.getByText("Couleur enregistrée sur ton compte.")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-accent", "menthe");
    await naviguer(page, "Aujourd’hui");
    await expect(page.getByText("Aucune compétition prévue aujourd’hui.")).toBeVisible();
    await verifierVue(page);
    await naviguer(page, "Effectif");
    await expect(page.getByRole("rowheader", { name: membre.nom })).toBeVisible();
    await page.getByLabel("Rechercher").fill("Introuvable");
    await expect(page.getByText("Aucun joueur trouvé.")).toBeVisible();
    await page.getByLabel("Rechercher").fill("Officier de combat");
    await expect(page.getByRole("rowheader", { name: membre.nom })).toBeVisible();
    await verifierVue(page);
    await naviguer(page, "Compétitions du clan");
    await bouton(page, "Nouvelle compétition").click();
    await page.getByLabel("Nom de la compétition").fill("Coupe des Alpes");
    await page.getByLabel("Description", { exact: true }).fill("Batailles en équipe");
    await page.getByLabel("État des inscriptions").selectOption("Ouverte");
    await page.getByLabel("Date de jeu").fill(new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10));
    await page.getByLabel("Horaires de Paris").fill("20:30, 21:15, 22:00");
    await verifierVue(page);
    await bouton(page, "Créer la compétition").click();
    await expect(page.getByText("Compétition créée.")).toBeVisible();
    const coupe = page.locator(".competition-card").filter({ hasText:"Coupe des Alpes" });
    await bouton(coupe, "Dates").click();
    await expect(bouton(coupe, "Ajouter une date")).toBeVisible();
    await bouton(coupe, "Dates").click();
    await bouton(coupe, "Fermer").click();
    await bouton(page.getByRole("dialog"), "Fermer").click();
    await expect(page.getByText("Inscriptions fermées.")).toBeVisible();
    await bouton(coupe, "Ouvrir").click();
    await bouton(page.getByRole("dialog"), "Ouvrir").click();
    await expect(page.getByText("Inscriptions ouvertes.")).toBeVisible();
    await naviguer(page, "Journal d’activité");
    await page.getByLabel("Filtrer le journal").fill("créée");
    await expect(page.getByRole("cell", { name: "Coupe des Alpes" })).toHaveCount(1);
    await verifierVue(page);
    await naviguer(page, "Compétitions du clan");
    await verifierVue(page);
    await bouton(page, "Nouvelle compétition").click();
    await page.getByLabel("Nom de la compétition").fill("Ligue des sommets");
    await page.getByLabel("État des inscriptions").selectOption("Ouverte");
    await page.getByLabel("Plusieurs jours", { exact: true }).check();
    const dans = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    const lundi = 35 + (8 - new Date(dans(35)).getUTCDay()) % 7;
    await page.getByLabel("Date de début").fill(dans(lundi - 1));
    await page.getByLabel("Date de fin incluse").fill(dans(lundi + 9));
    await page.getByLabel("Lundi", { exact: true }).check();
    await page.getByLabel("Mercredi", { exact: true }).check();
    await page.getByLabel("Horaires de Paris").fill("20:30, 21:15");
    await expect(page.locator(".apercu-dates strong")).toHaveText("4 journées · 20:30 · 21:15");
    await verifierVue(page);
    await bouton(page, "Créer la compétition").click();
    await expect(page.getByText("Compétition créée pour 4 journées.")).toBeVisible();
    const calendrier = await lire(`select d.date_competition::text as date, d.horaires from public.dates_competition d
      join public.competitions c on c.id=d.competition_id where c.nom=$1 order by d.date_competition`, ["Ligue des sommets"]);
    expect(calendrier).toEqual([0, 2, 7, 9].map(n => ({ date: dans(lundi + n), horaires: "20:30,21:15" })));
    await naviguer(page, "Espace joueur");
    await expect(page.locator("html")).toHaveAttribute("data-accent", "menthe");
    await expect(bouton(page, "Consulter mes compétitions")).toBeVisible();
    await naviguer(page, "Calendrier personnel");
    await expect(page.getByRole("region", { name: "Calendrier mensuel" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Répondre|Reconfirmer|Enregistrer ma présence/ })).toHaveCount(0);
    await verifierVue(page);
    await naviguer(page, "Mes compétitions");
    await expect(page.locator(".competition-card")).toHaveCount(2);
    await bouton(page, "Ouvrir Ligue des sommets").click();
    await expect(page.getByRole("button", { name: /Répondre pour Ligue des sommets/ })).toHaveCount(4);
    await bouton(page, "Retour aux compétitions").click();
    await bouton(page, "Ouvrir Coupe des Alpes").click();
    await page.getByRole("button", { name: /Répondre pour Coupe des Alpes/ }).click();
    await page.getByLabel("Ma réponse").selectOption("Présent");
    await page.getByLabel("22:00").uncheck();
    await verifierVue(page);
    await bouton(page, "Enregistrer ma présence").click();
    await expect(page.getByText("Réponse enregistrée pour Coupe des Alpes.")).toBeVisible();
    await bouton(page, "Retour au profil").click();
    await naviguer(page, "Espace officier");
    await naviguer(page, "Par compétition");
    await page.locator("section.wg-carte").filter({ hasText: "Coupe des Alpes" }).getByRole("button", { name: "Consulter les présences" }).click();
    await expect(page.getByText("Présent · 20:30 · 21:15")).toBeVisible();
    await expect(page.locator(".creneau strong")).toHaveText(["Présents · 1", "Présents · 1", "Présents · 0"]);
    await page.getByLabel("Effectif visé par créneau").fill("3");
    await expect(page.locator(".manque")).toHaveText(["À pourvoir · 2","À pourvoir · 2","À pourvoir · 3"]);
    await page.getByLabel("Disponibilité", { exact:true }).selectOption("22:00");
    await expect(page.locator(".wg-feuille li:visible")).toHaveCount(0);
    await verifierVue(page);
    await bouton(page, "Retour aux dates").click();
    await naviguer(page, "Espace joueur");
    await naviguer(page, "Liaison Discord");
    await expect(titre(page, "Discord non lié")).toBeVisible();
    await verifierVue(page);
    await bouton(page, "Obtenir un code").click();
    const code = await page.locator(".wg-code").textContent();
    expect(await banc.lier(code, "123456789012345678", "TesteurAlpes")).toBe(true);
    await bouton(page, "Vérifier ma demande").click();
    await expect(page.getByText("Un supérieur doit valider ta demande.")).toBeVisible();
    await expect(page.locator(".wg-code")).toHaveCount(0);
    await naviguer(officier, "Espace joueur");
    await naviguer(officier, "Liaison Discord");
    await expect(officier.getByText("Discord · TesteurAlpes")).toBeVisible();
    await bouton(officier, "Valider la liaison").click();
    await officier.getByRole("dialog").getByRole("button", { name: "Valider" }).click();
    await expect(officier.getByText("Liaison validée.")).toBeVisible();
    await officier.close();
    await bouton(page, "Actualiser").click();
    await expect(titre(page, "Discord lié")).toBeVisible();
    await expect(bouton(page, "Obtenir un code")).toHaveCount(0);
    await bouton(page, "Retour au profil").click();
    await naviguer(page, "Paramètres des rappels Discord");
    await expect(titre(page, "Rappels désactivés")).toBeVisible();
    await verifierVue(page);
    for (const choix of ["Activer", "Désactiver"]) {
      await bouton(page, choix + " les rappels").click();
      await page.getByRole("dialog").getByRole("button", { name: choix, exact: true }).click();
      await expect(titre(page, choix === "Activer" ? "Rappels activés" : "Rappels désactivés")).toBeVisible();
      await verifierVue(page);
    }
    await lire(`insert into mpp_wg.suivis(joueur,jour,dossier,presence,modification,fin)
       select joueur_id,date_competition_id,gen_random_uuid(),id,derniere_modification,mpp_wg.heure_utile()+interval '24 hours'
       from public.presences where joueur_id=$1`, [profilPrive.id]);
    await bouton(page, "Retour au profil").click();
    await naviguer(page, "Mes compétitions");
    await bouton(page, "Ouvrir Coupe des Alpes").click();
    await bouton(page, "Reconfirmer ma présence").click();
    await page.getByRole("dialog").getByRole("button", { name: "Reconfirmer", exact: true }).click();
    await expect(page.getByText("Présence reconfirmée.")).toBeVisible();
    expect(await lire("select 1 from mpp_wg.suivis")).toEqual([]);
    await lire("update public.dates_competition set date_competition=current_date-2 where id in (select date_competition_id from public.presences where joueur_id=$1)", [profilPrive.id]);
    await bouton(page, "Retour au profil").click();
    await page.locator(".historique-mpp summary").click();
    await expect(page.locator(".historique-mpp .wg-feuille")).toContainText("Coupe des Alpes");
    await expect(page.locator(".chiffres-mpp strong")).toHaveText(["1","0","0"]);
    await naviguer(page, "Mes compétitions");
    banc.verifier();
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

test("La couleur reste visible pendant la sauvegarde et revient à son état initial en cas de panne", async ({ page }) => {
  const suivi = await simuler(page);
  const requete = Promise.withResolvers();
  const envois = [];
  suivi.clan = async (b, r) => {
    envois.push(b.action);
    await requete.promise;
    return r({ etat:"indisponible" }, 503);
  };
  await page.goto(site);
  await connecter(page).click();
  await naviguer(page, "Apparence");
  const palette = page.getByRole("dialog");
  await bouton(palette, "Menthe").click();
  await bouton(palette, "Enregistrer").click();
  try {
    await expect(palette).toContainText("Enregistrement de la couleur…");
    await expect(bouton(palette, "Enregistrer")).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(palette).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-accent", "menthe");
  } finally { requete.resolve(); }
  await expect(palette).toHaveCount(0);
  await expect(page.getByText(/Enregistrement non confirmé/)).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-accent", "orange");
  expect(envois).toEqual(["apparence"]);
  expect(suivi.erreurs).toEqual([]);
});

test("Calendrier sans inscription, suivi du jour et retour à l’espace joueur", async ({ page }) => {
  const suivi = await simuler(page);
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone:"Europe/Paris" }).format(new Date());
  const jour = { jour:1, competition:1, date, horaires:"20:30,21:15", nom:"Défi montagnard", ouverture:"Ouverte",
    statut:"Présent", dispos:"20:30", suivi:{ minutes:30 } };
  const membres = [{ pseudo:"Eclaireur_07", statut:"Présent", horaires:"20:30" },
    { pseudo:"Vega_62", statut:"Non renseigné", horaires:"" }];
  const actions = [];
  suivi.clan = (b, r) => {
    actions.push(b.action);
    if (b.action === "planning") return r({ etat:"ok", jours:[jour, { ...jour, jour:2, competition:2, nom:"Entraînement", statut:"Absent", dispos:"" }] });
    if (b.action === "aujourdhui") return r({ etat:"ok", jours:[{ ...jour, membres }] });
    return r({}, 403);
  };
  await page.goto(site);
  await connecter(page).click();
  await naviguer(page, "Calendrier personnel");
  await page.locator(".mois-mpp button").press("Enter");
  await expect(page.locator(".jour-personnel .wg-ligne")).toHaveCount(2);
  await expect(page.locator(".jour-personnel")).toContainText("Présent · 20:30");
  await expect(page.locator(".jour-personnel .wg-ligne").last().locator("span")).toHaveText("Absent");
  await expect(page.locator("#contenu form, #contenu input, #contenu select")).toHaveCount(0);
  await expect(page.locator("#contenu")).not.toContainText(/Répondre|Reconfirmer|Enregistrer ma présence/);
  await verifierVue(page);
  await bouton(page, "Mois suivant").click();
  await expect(page.getByText("Aucune compétition prévue ce mois-ci.")).toBeVisible();
  await bouton(page, "Mois précédent").click();
  expect(actions).toEqual(["planning"]);
  await naviguer(page, "Espace officier");
  await expect(page.locator("#navigation-clan .nav-item .button-label")).toHaveText([
    "Vue d’ensemble", "Aujourd’hui", "Par compétition", "Effectif", "Compétitions du clan", "Journal d’activité",
    "Espace joueur", "Apparence"
  ]);
  await naviguer(page, "Aujourd’hui");
  await expect(page.locator(".wg-vue > .totaux-clan strong")).toHaveText(["1","1","0","0","1"]);
  await verifierVue(page);
  await bouton(page, "Voir les sans réponse").click();
  await expect(page.getByRole("rowheader", { name:"Vega_62" })).toBeVisible();
  await expect(page.getByRole("rowheader", { name:"Eclaireur_07" })).toHaveCount(0);
  await naviguer(page, "Espace joueur");
  await expect(page.locator("#navigation-clan .nav-item .button-label")).toHaveText([
    "Accueil du clan", "Mes compétitions", "Calendrier personnel", "Liaison Discord",
    "Paramètres des rappels Discord", "Espace officier", "Apparence"
  ]);
  expect(suivi.erreurs).toEqual([]);
});

test("Période, sélection au clavier, reprise du brouillon et retour à une journée", async ({ page }) => {
  const suivi = await simuler(page);
  suivi.repere = alea();
  const envois = [];
  suivi.clan = (b, r) => {
    if (b.action === "accueil") return r({ etat: "ok", jours: [], historique: [], lie: true, active: true });
    if (b.action === "competitions") return r({ etat: "ok", competitions: [] });
    if (["creerSerie", "creer"].includes(b.action)) {
      envois.push(b);
      return r({ etat: "ok" });
    }
    return r({}, 403);
  };
  await page.goto(site);
  await connecter(page).click();
  await naviguer(page, "Espace officier");
  await naviguer(page, "Compétitions du clan");
  await bouton(page, "Nouvelle compétition").click();
  const champ = name => page.getByLabel(name, { exact: true });
  await expect(champ("Une journée")).toBeChecked();
  await champ("Nom de la compétition").fill("Ligue hebdomadaire");
  await champ("Date de jeu").fill("2030-01-01");
  await champ("Horaires de Paris").fill("21:15, 20:30");
  await champ("Une journée").press("ArrowRight");
  await expect(champ("Plusieurs jours")).toBeChecked();
  await champ("Date de fin incluse").fill("2030-01-02");
  await bouton(page, "Créer la compétition").click();
  await expect(page.getByRole("alert")).toContainText("Sélectionne au moins");
  await champ("Lundi").press("Space");
  await expect(page.locator(".apercu-dates")).toContainText("Aucun jour coché");
  await bouton(page, "Créer la compétition").click();
  expect(envois).toHaveLength(0);
  await champ("Date de fin incluse").fill("2030-01-14");
  await bouton(page, "Tout cocher").click();
  await expect(page.locator(".apercu-dates strong")).toContainText("14 journées");
  await page.locator(".apercu-dates summary").click();
  await expect(page.locator(".liste-dates li:visible")).toHaveCount(14);
  await bouton(page, "Tout décocher").click();
  await champ("Lundi").check();
  await champ("Mercredi").check();
  await bouton(page, "Annuler").click();
  await bouton(page, "Reprendre le brouillon").click();
  await expect(champ("Date de fin incluse")).toHaveValue("2030-01-14");
  for (const nom of ["Plusieurs jours", "Lundi", "Mercredi"]) await expect(champ(nom)).toBeChecked();
  await expect(page.locator(".apercu-dates strong")).toHaveText("4 journées · 20:30 · 21:15");
  expect(await page.locator(".liste-dates time").evaluateAll(els => els.map(el => el.dateTime)))
    .toEqual(["2030-01-02", "2030-01-07", "2030-01-09", "2030-01-14"]);
  await champ("Date de fin incluse").fill("2029-12-31");
  await expect(page.locator(".apercu-dates")).toContainText("La fin doit");
  await champ("Une journée").check();
  await expect(champ("Date de fin incluse")).toBeHidden();
  await bouton(page, "Créer la compétition").click();
  await expect(page.getByText("Compétition créée.")).toBeVisible();
  expect(envois).toHaveLength(1);
  expect(envois[0]).toMatchObject({ action: "creer", date: "2030-01-01" });
  expect(envois[0].fin).toBeUndefined();
  expect(envois[0].jours).toBeUndefined();
  expect(suivi.erreurs).toEqual([]);
});

test("Brouillon après expiration et panne, reprise réservée au dossier et sans double création", async ({ page }) => {
  const suivi = await simuler(page);
  suivi.repere = alea();
  const envois = [];
  suivi.clan = (b, r) => {
    if (b.action === "accueil") return r({ etat: "ok", jours: [], historique: [], lie: true, active: true });
    if (b.action === "competitions") return r({ etat: "ok", competitions: [] });
    if (b.action === "creer") {
      envois.push(b.operation);
      return envois.length === 1 ? r({ etat: "indisponible" }, 503) : r({ etat: "ok" });
    }
    return r({}, 403);
  };
  await page.clock.install();
  await page.goto(site);
  await connecter(page).click();
  await naviguer(page, "Espace officier");
  await naviguer(page, "Compétitions du clan");
  await bouton(page, "Nouvelle compétition").click();
  const nom = page.getByLabel("Nom de la compétition");
  await nom.fill("Défi des officiers");
  await page.getByLabel("Date de jeu").fill("2030-01-15");
  await page.getByLabel("Horaires de Paris").fill("20:30, 21:15");
  await page.clock.fastForward(545000);
  await bouton(page, "Poursuivre la session").click();
  await expect(page.locator(".preavis-mpp")).toHaveCount(0);
  await page.clock.fastForward(580000);
  await page.getByLabel("Description", { exact: true }).fill("Défense");
  await page.clock.fastForward(21000);
  await connecter(page).click();
  await bouton(page, "Reprendre le brouillon").click();
  await expect(nom).toHaveValue("Défi des officiers");
  await expect(page.getByLabel("Description", { exact: true })).toHaveValue("Défense");
  await bouton(page, "Créer la compétition").click();
  await bouton(page, "Réessayer").click();
  await bouton(page, "Reprendre le brouillon").click();
  await expect(nom).toHaveValue("Défi des officiers");
  await bouton(page, "Créer la compétition").click();
  await expect(page.getByText("Compétition créée.")).toBeVisible();
  expect(envois).toHaveLength(2);
  expect(envois[0]).toBe(envois[1]);
  await bouton(page, "Nouvelle compétition").click();
  await nom.fill("Autre brouillon");
  suivi.repere = alea();
  await page.reload();
  await expect(page.locator(".fiche-joueur").getByText("Eclaireur_07", { exact:true })).toBeVisible();
  await expect(bouton(page, "Reprendre le brouillon")).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("mpp.competition.brouillon"))).toBeNull();
  expect(suivi.erreurs).toEqual([]);
});
