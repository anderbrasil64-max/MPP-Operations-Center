import { test, expect } from "@playwright/test";
import { createRequire } from "node:module";
import { demarrerPreproduction } from "../preproduction/serveur.mjs";

// Le canal HTTP du pilote ne doit pas figurer dans les traces Playwright.
test.use({ trace: "off", serviceWorkers: "block" });

const require = createRequire(import.meta.url);
const cliquer = (page, name) => page.getByRole("button", { name, exact: true }).click();
const statut = (page, texte) => expect(page.getByRole("status")).toHaveText(texte);

test("compétition, choix du compte, modification concurrente et signalement Discord", async ({ page, context, request }) => {
  test.setTimeout(90000);
  expect((await request.get("/supabase/tests/refonte/08_competitions.sql")).status()).toBe(404);
  const essai = await demarrerPreproduction();
  try {
    const chef = await context.newPage();
    await Promise.all([page, chef].map(p => p.addInitScript({ path: require.resolve("axe-core/axe.min.js") })));
    await Promise.all([essai.joueur.ouvrir(page), essai.officier.ouvrir(chef)]);
    await expect(page.locator("summary")).toHaveCount(0);
    await cliquer(page, "Simuler la connexion Wargaming");
    await cliquer(page, "Envoyer ma demande");
    await expect(page.getByRole("heading", { name: "Demande envoyée" })).toBeVisible();
    await cliquer(chef, "Actualiser");
    await cliquer(chef, "Valider le compte");
    await statut(chef, "Compte validé.");
    await cliquer(page, "Actualiser");
    await cliquer(page, "Simuler la reconnexion WoT");
    await cliquer(page, "Demander l’ajout de Sommet");
    await expect(page.getByText("Validation du secondaire en attente.")).toBeVisible();
    await cliquer(chef, "Actualiser");
    await cliquer(chef, "Secondaires (1)");
    await cliquer(chef, "Valider le secondaire");
    await statut(chef, "Secondaire validé.");
    await cliquer(page, "Actualiser");
    await expect(page.getByText("Secondaire validé. Tes droits restent ceux de ton principal.")).toBeVisible();
    await page.locator("summary").focus();
    await page.keyboard.press("Enter");
    const premier = page.locator(".grille article").first();
    const autre = page.locator(".grille article").nth(1);
    await premier.getByLabel("Mon compte").selectOption("Alpin");
    await cliquer(premier, "Enregistrer ma présence");
    await statut(page, "Présence enregistrée.");
    await expect(premier.getByRole("heading")).toBeFocused();
    await autre.getByLabel("Mon compte").selectOption("Sommet");
    await cliquer(autre, "Enregistrer ma présence");
    await expect(page.getByRole("alert")).toContainText("Un seul compte");
    await expect(page.getByRole("alert")).toBeFocused();
    await expect(premier).toContainText("Inscrit avec Alpin");

    await cliquer(chef, "Actualiser");
    await chef.locator("summary").click();
    await expect(chef.locator("article").first()).toContainText("Alpin · Discord à lier");
    await chef.getByLabel("Choix du compte de jeu").selectOption("creneau");
    await cliquer(chef, "Enregistrer les règles");
    await statut(chef, "Règles enregistrées.");
    await cliquer(autre, "Enregistrer ma présence");
    await expect(page.getByRole("alert")).toContainText("Actualise les inscriptions");
    await cliquer(page, "Actualiser");
    await expect(page.getByLabel("Choix du compte de jeu")).toHaveValue("creneau");
    await autre.getByLabel("Mon compte").selectOption("Sommet");
    await cliquer(autre, "Enregistrer ma présence");
    await expect(autre).toContainText("Inscrit avec Sommet");
    await page.getByLabel("Discord obligatoire").uncheck();
    await cliquer(page, "Enregistrer les règles");
    await statut(page, "Règles enregistrées.");
    await expect(page.getByText(/Discord à lier/)).toHaveCount(0);
    for (const p of [page, chef]) {
      const erreurs = await p.evaluate(async () => {
        const res = await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] });
        return res.violations.map(v => [v.id, v.nodes.map(n => n.target)]);
      });
      expect(erreurs).toEqual([]);
      expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
    await autre.getByLabel("Mon compte").selectOption("");
    await cliquer(autre, "Annuler mon inscription");
    await statut(page, "Inscription annulée.");
    await expect(autre).toContainText("Pas d’inscription");
    await page.getByLabel("Ouvrir les inscriptions").uncheck();
    await cliquer(page, "Enregistrer les règles");
    await expect(page.getByText("Inscriptions closes")).toBeVisible();
    await expect(page.getByLabel("Mon compte", { exact: true })).toHaveCount(0);
  } finally {
    await essai.fermer();
  }
});
