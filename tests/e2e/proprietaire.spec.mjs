import { test, expect } from "@playwright/test";
import { createRequire } from "node:module";
import { demarrerPreproduction } from "../preproduction/serveur.mjs";
import { dureeProprietaire } from "../preproduction/identites.mjs";

test.use({ trace: "off", serviceWorkers: "block", screenshot: "off", video: "off" });
const require = createRequire(import.meta.url);
const quitter = page => page.getByRole("button", { name: "Fermer ma session privée" });
const actualiser = page => page.getByRole("button", { name: "Actualiser" }).click();

async function accessible(page) {
  const erreurs = await page.evaluate(async () => {
    const resultat = await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] });
    return resultat.violations.map(v => v.id);
  });
  expect(erreurs).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test("session privée, déconnexion au clavier, nouvel onglet et séparation de l’officier", async ({ page, context }) => {
  test.setTimeout(90000);
  const essai = await demarrerPreproduction();
  try {
    const guide = await context.newPage();
    await page.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
    const privee = await essai.connecterProprietaire();
    await Promise.all([privee.ouvrir(page), essai.officier.ouvrir(guide)]);
    await expect(quitter(page)).toBeVisible();
    await expect(quitter(guide)).toHaveCount(0);
    await expect(guide.getByText("Guide · Officier du personnel")).toBeVisible();
    await expect(guide.locator(".compteurs strong")).toHaveText(["1", "1", "0"]);
    await expect(guide.getByText("Administration privée")).toHaveCount(0);
    await page.locator(".coupe summary").click();
    await expect(page.getByLabel("Mon compte")).toHaveCount(0);
    await accessible(page);
    await quitter(page).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Session fermée" })).toBeFocused();
    await expect(page.getByText("Délais et rappels")).toHaveCount(0);
    await expect(page).not.toHaveTitle(/Administration/);
    await accessible(page);

    const autre = await context.newPage();
    const nouvelle = await essai.connecterProprietaire();
    await nouvelle.ouvrir(autre);
    await expect(quitter(autre)).toBeVisible();
    await page.reload();
    await expect(page.getByRole("alert")).toHaveText("Session de simulation terminée.");
    await expect(page.locator("main")).toBeEmpty();
    await actualiser(guide);
    await expect(guide.getByText("Guide · Officier du personnel")).toBeVisible();
    await expect(guide.getByText("Délais et rappels")).toHaveCount(0);
    await autre.close();
    await expect.poll(async () => (await nouvelle.envoyer({ action: "lire" })).status).toBe(401);
    expect((await essai.officier.envoyer({ action: "lire" })).status).toBe(200);
  } finally {
    await essai.fermer();
  }
});

test("l’expiration masque les données privées et l’actualisation ne rend aucun droit", async ({ page }) => {
  test.setTimeout(90000);
  let temps = 0;
  const essai = await demarrerPreproduction(undefined, { maintenant: () => temps });
  try {
    await page.clock.install();
    const privee = await essai.connecterProprietaire();
    await privee.ouvrir(page);
    await expect(quitter(page)).toBeVisible();
    temps += dureeProprietaire;
    await page.clock.fastForward(dureeProprietaire);
    await expect(page.locator("main")).toBeEmpty();
    await expect(page.getByRole("alert")).toBeFocused();
    await expect(page).not.toHaveTitle(/Administration/);
    await actualiser(page);
    await expect(page.getByRole("alert")).toHaveText("Session de simulation terminée.");
    await expect(quitter(page)).toHaveCount(0);
    expect((await privee.envoyer({ action: "lire" })).status).toBe(401);
  } finally {
    await essai.fermer();
  }
});
