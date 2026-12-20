import { test, expect } from "@playwright/test";
import { createRequire } from "node:module";
import { creerRegistre } from "../parcours/registre.mjs";
import { ouvrirOnglet } from "../parcours/onglet.mjs";

const require = createRequire(import.meta.url);
const cliquer = (page, name) => page.getByRole("button", { name, exact: true }).click();
const voir = (page, s) => expect(page.getByText(s, { exact: true })).toBeVisible();
const retour = "Vérifier mes identités et demander un réexamen";

async function accessible(page) {
  const erreurs = await page.evaluate(async () => {
    const resultat = await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] });
    return resultat.violations.map(v => v.id);
  });
  expect(erreurs).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test("suspension, refus, réactivation et dossier hors délai sans secondaire", async ({ page, context }) => {
  test.setTimeout(120000);
  const essai = await creerRegistre();
  try {
    const chef = await context.newPage();
    await Promise.all([page, chef].map(p => p.addInitScript({ path: require.resolve("axe-core/axe.min.js") })));
    await Promise.all([ouvrirOnglet(page, essai.joueur), ouvrirOnglet(chef, essai.officier)]);
    await cliquer(page, "Simuler la connexion Wargaming");
    await cliquer(page, "Envoyer ma demande");
    await voir(page, "Demande envoyée");
    await cliquer(chef, "Actualiser");
    await cliquer(chef, "Valider le compte");
    await voir(chef, "Compte validé.");
    await essai.suspendre();
    await cliquer(page, "Actualiser");
    await voir(page, "Compte suspendu");
    await accessible(page);
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: retour })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByText(/Un responsable examine/)).toBeVisible();
    await cliquer(chef, "Actualiser");
    await cliquer(chef, "Réexamens (1)");
    await accessible(chef);
    await cliquer(chef, "Refuser");
    await chef.getByLabel("Motif du refus").fill("Identité à compléter");
    await cliquer(chef, "Confirmer le refus");
    await voir(chef, "Refus enregistré.");
    await cliquer(page, "Actualiser");
    await voir(page, "Identité à compléter");
    await cliquer(page, retour);
    await expect(page.getByText(/Un responsable examine/)).toBeVisible();
    await cliquer(chef, "Actualiser");
    await cliquer(chef, "Valider le réexamen");
    await voir(chef, "Réexamen validé.");
    await cliquer(page, "Actualiser");
    await cliquer(page, "Simuler la reconnexion WoT");
    await voir(page, "Mon espace MPP");
    await essai.depart();
    await essai.avancer(48);
    await cliquer(page, "Actualiser");
    await cliquer(page, "Simuler la reconnexion WoT");
    await voir(page, "Délai de remplacement écoulé");
    await cliquer(page, retour);
    await voir(page, "Réexamen en cours");
    await cliquer(chef, "Actualiser");
    await cliquer(chef, "Valider le réexamen");
    await voir(chef, "Réexamen validé.");
    await cliquer(page, "Actualiser");
    await cliquer(page, "Simuler la reconnexion WoT");
    await voir(page, "Remplacer mon principal");
    await voir(page, "48 h");
    await cliquer(page, "Proposer Sommet comme principal");
    await voir(page, "Changement à l’examen");
    await cliquer(chef, "Actualiser");
    await cliquer(chef, "Principaux (1)");
    await cliquer(chef, "Valider le changement");
    await voir(chef, "Changement validé.");
    await cliquer(page, "Actualiser");
    await cliquer(page, "Simuler la reconnexion WoT");
    await expect(page.getByRole("heading", { name: "Reconfirmer mes présences" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Reconfirmer mes présences" })).toBeEnabled();
    await accessible(page);
    await cliquer(page, "Reconfirmer mes présences");
    await voir(page, "Changement terminé");
    await cliquer(page, "Simuler la vérification Discord");
    await cliquer(page, "Demander la liaison Discord");
    await voir(page, "Validation de la liaison en attente.");
    await cliquer(chef, "Actualiser");
    await cliquer(chef, "Discord (1)");
    await cliquer(chef, "Valider la liaison");
    await voir(chef, "Liaison validée.");
    await cliquer(page, "Actualiser");
    await expect(page.getByRole("heading", { name: "Liaison Discord" })).toHaveCount(0);
  } finally {
    await essai.fermer();
  }
});
