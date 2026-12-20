import { test, expect } from "@playwright/test";
import { createRequire } from "node:module";
import { creerRegistre } from "../parcours/registre.mjs";
import { ouvrirOnglet } from "../parcours/onglet.mjs";

const require = createRequire(import.meta.url);
const cliquer = (page, name) => page.getByRole("button", { name, exact: true }).click();
const statut = (page, texte) => expect(page.getByRole("status")).toHaveText(texte);

test("administration séparée, premier officier, délais et suspension", async ({ page, context, request }) => {
  test.setTimeout(90000);
  expect((await request.get("/tests/parcours/administration.mjs")).status()).toBe(404);
  const essai = await creerRegistre({ avecAdministration: true });
  try {
    await essai.synchroniser(3);
    const chef = await context.newPage();
    const admin = await context.newPage();
    await admin.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
    await Promise.all([ouvrirOnglet(page, essai.joueur), ouvrirOnglet(chef, essai.officier),
      ouvrirOnglet(admin, essai.administration)]);
    await expect(admin.locator(".compteurs strong")).toHaveText(["1", "1", "0"]);
    await expect(chef.getByText("Administration privée")).toHaveCount(0);
    await expect(page.getByText("Délais et rappels")).toHaveCount(0);
    await cliquer(page, "Simuler la connexion Wargaming");
    await cliquer(page, "Envoyer ma demande");
    await expect(page.getByRole("heading", { name: "Demande envoyée" })).toBeVisible();
    await cliquer(chef, "Actualiser");
    await expect(chef.getByRole("button", { name: "Comptes (0)" })).toBeVisible();
    await cliquer(admin, "Actualiser");
    await expect(admin.getByLabel("Grade à attribuer")).toHaveValue("3");
    await cliquer(admin, "Valider le compte");
    await statut(admin, "Compte validé.");
    await expect(admin.locator(".compteurs strong")).toHaveText(["2", "2", "0"]);
    await cliquer(page, "Actualiser");
    await cliquer(page, "Simuler la reconnexion WoT");
    await expect(page.getByText("Officier du personnel", { exact: true })).toBeVisible();
    await admin.getByLabel("Réexamen des suspensions en jours").fill("10");
    await admin.getByLabel("Présences · H−12").uncheck();
    await cliquer(admin, "Enregistrer les délais");
    await statut(admin, "Délais enregistrés.");
    await expect(admin.getByLabel("Présences · H−12")).not.toBeChecked();
    await expect(admin.getByLabel("Présences · H−2")).toBeChecked();
    const erreurs = await admin.evaluate(async () => {
      const res = await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] });
      return res.violations.map(v => [v.id, v.nodes.map(n => n.target)]);
    });
    expect(erreurs).toEqual([]);
    expect(await admin.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await admin.getByLabel("Motif de la décision").fill("Essai de remplacement");
    await cliquer(admin, "Confirmer le grade");
    await statut(admin, "Décision enregistrée. Nouvelle connexion requise.");
    await expect(admin.getByLabel("Décision sur le grade")).toHaveValue("retrait");
    await cliquer(page, "Actualiser");
    await cliquer(page, "Simuler la reconnexion WoT");
    await expect(page.getByText("Commandant en second", { exact: true })).toBeVisible();
    await admin.getByText("Suspendre le compte · Alpin").click();
    await cliquer(admin, "Confirmer la suspension");
    await statut(admin, "Compte suspendu.");
    await expect(admin.locator(".compteurs strong")).toHaveText(["1", "1", "0"]);
    await essai.avancer(240);
    await cliquer(admin, "Actualiser");
    await expect(admin.getByText("Dossier à examiner. Aucune suppression automatique.")).toBeVisible();
    await cliquer(page, "Actualiser");
    await expect(page.getByRole("heading", { name: "Compte suspendu" })).toBeVisible();
  } finally {
    await essai.fermer();
  }
});
