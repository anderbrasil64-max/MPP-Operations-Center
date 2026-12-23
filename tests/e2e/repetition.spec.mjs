import { test, expect } from "@playwright/test";
import { createRequire } from "node:module";
import { baseIntegree, fichier } from "../preproduction/base.mjs";
import { trousseSimulee } from "../preproduction/identites.mjs";
import { installer, reinitialiser, enroler, rouvrir } from "../socle/parcours.mjs";
import { verifierDirectionHttp } from "../socle/direction.mjs";
import { verifierRepetition } from "../preproduction/repetition.mjs";

test.use({ trace: "off", video: "off", screenshot: "off", serviceWorkers: "block" });
const require = createRequire(import.meta.url);
const direction = page => page.getByRole("region", { name: "Session privée" });
const actualiser = page => page.getByRole("button", { name: "Actualiser", exact: true }).press("Enter");
const titre = (page, name) => expect(page.getByRole("heading", { name, level: 1, exact: true })).toBeVisible();

async function verifierPage(page) {
  const erreurs = await page.evaluate(async () => {
    const resultat = await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] });
    return resultat.violations.map(v => v.id);
  });
  expect(erreurs).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

for (const socle of [false, true]) {
  const etape = socle ? "socle privé après remise à zéro" : "répétition du clan";
  test(etape + " · sessions cloisonnées et reconfirmation au clavier après reprise",
    async ({ context }) => verifierParcours(context, socle));
}

async function verifierParcours(context, socle) {
  test.setTimeout(120000);
  const { db, retirer } = await baseIntegree();
  const onglets = new Map();
  async function ouvrir(canal) {
    const page = await context.newPage();
    await page.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
    await canal.ouvrir(page);
    await expect(page.locator("main")).toHaveAttribute("aria-busy", "false");
    onglets.set(canal, page);
    return page;
  }
  async function effectif(canal, prive) {
    const page = await ouvrir(canal);
    await expect(page.locator(".compteurs strong")).toHaveText(["6", "5", "6"]);
    await expect(direction(page)).toHaveCount(prive ? 1 : 0);
    return page;
  }
  async function observer(etape, serveur, admin) {
    const [premier, second, guide] = serveur.clan;
    if (etape === "inscriptions") {
      const directionPrivee = await effectif(admin, true);
      await expect(directionPrivee.getByRole("region", { name: "Messages privés Discord" })).toHaveCount(0);
      const officier = await effectif(guide, false);
      if (socle) {
        const mp = officier.getByRole("region", { name: "Messages privés Discord" });
        await expect(mp).toContainText("Désactivée");
        for (const [action, suivante] of [["Autoriser les MP", "Désactiver les MP"], ["Désactiver les MP", "Autoriser les MP"]]) {
          await mp.getByRole("button", { name: action }).press("Enter");
          await expect(mp.getByRole("button", { name: suivante })).toBeFocused();
          await expect(officier.locator(".compteurs strong")).toHaveText(["6", "5", "6"]);
          await verifierPage(officier);
        }
      }
      await officier.locator(".coupe summary").press("Enter");
      await expect(officier.locator(".grille article").nth(1).locator(".repere")).toHaveText("3 présents");
      await verifierPage(officier);
    } else if (etape === "pause") {
      const prive = onglets.get(admin);
      await actualiser(prive);
      await expect(prive.locator("#erreur")).toHaveText("Session de simulation terminée.");
      await expect(prive.locator("main")).toBeEmpty();
      const officier = onglets.get(guide);
      await actualiser(officier);
      await titre(officier, "Simulation en pause");
      await expect(officier.locator("main button, .coupe, .compteurs")).toHaveCount(0);
      await verifierPage(officier);
    } else if (etape === "rappels") {
      for (const joueur of [premier, second]) {
        const page = await ouvrir(joueur);
        await titre(page, "Reconfirmer mes présences");
        await expect(direction(page)).toHaveCount(0);
        await expect(page.locator(".historique article")).toHaveCount(6);
        if (socle) {
          await expect(page.getByRole("heading", { name: "Avis du site" })).toBeVisible();
          await expect(page.getByRole("button", { name: "Autoriser les MP" })).toBeVisible();
        }
        for (const seuil of [12, 2]) {
          await expect(page.getByText("Présences · H−" + seuil, { exact: true })).toBeVisible();
        }
      }
      await verifierPage(onglets.get(premier));
    } else if (etape === "fin") {
      const silencieux = onglets.get(second);
      await actualiser(silencieux);
      await titre(silencieux, "Délai de réponse écoulé");
      await expect(silencieux.getByRole("button", { name: "Reconfirmer mes présences" })).toHaveCount(0);
      await verifierPage(silencieux);
      const prive = await effectif(admin, true);
      const responsable = await effectif(guide, false);
      await responsable.locator(".coupe summary").press("Enter");
      const places = responsable.locator(".grille article");
      await expect(places.nth(1).locator(".repere")).toHaveText("2 présents");
      expect((await places.nth(1).locator("small").allTextContents()).sort()).toEqual(["Guide", "Sommet"]);
      await expect(places.nth(2).locator("small")).toHaveText(["Glacier"]);
      await verifierPage(prive);
    }
  }
  async function confirmer(canal) {
    const page = onglets.get(canal);
    const bouton = page.getByRole("button", { name: "Reconfirmer mes présences", exact: true });
    await bouton.press("Enter");
    await titre(page, "Changement terminé");
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    await expect(bouton).toHaveCount(0);
    await verifierPage(page);
  }
  try {
    if (!socle) {
      try { await verifierRepetition(db, { observer, confirmer }); } finally { await retirer(); }
      return;
    }
    const charger = chemin => fichier(db, chemin);
    const trousse = trousseSimulee({ reserve: true });
    try { await verifierRepetition(db); } finally { await retirer(); }
    await installer(db, charger);
    await reinitialiser(db);
    const proprietaire = await enroler(db, trousse);
    await rouvrir(db, proprietaire, { inscriptionHttp: true });
    await verifierDirectionHttp(db, charger, trousse, { observer, confirmer });
  } finally {
    await db.close();
  }
}
