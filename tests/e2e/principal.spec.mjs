import { test, expect } from "@playwright/test";
import { createRequire } from "node:module";
import { demarrerPreproduction } from "../preproduction/serveur.mjs";

// Le canal HTTP du pilote ne doit pas figurer dans les traces Playwright.
test.use({ trace: "off", serviceWorkers: "block" });

const require = createRequire(import.meta.url);
const cliquer = (page, name) => page.getByRole("button", { name, exact: true }).click();
const titre = (page, name) => expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
const texte = (page, contenu) => expect(page.getByText(contenu, { exact: true })).toBeVisible();

async function verifier(page) {
  const erreurs = await page.evaluate(async () => {
    const res = await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] });
    return res.violations.map(v => [v.id, v.nodes.map(n => n.target)]);
  });
  expect(erreurs).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

async function reconnecter(page) {
  await cliquer(page, "Actualiser");
  await titre(page, "Nouvelle connexion requise");
  await cliquer(page, "Simuler la reconnexion WoT");
}

test("WoT, validation, secondaire, principal et présences sur le modèle SQL privé", async ({ page, context, request }, projet) => {
  test.setTimeout(120000);
  for (const chemin of ["/tests/parcours/registre.mjs", "/supabase/tests/refonte/04_principal.sql"]) {
    expect((await request.get(chemin)).status()).toBe(404);
  }
  const essai = await demarrerPreproduction();
  try {
    const chef = await context.newPage();
    await Promise.all([page, chef].map(p => p.addInitScript({ path: require.resolve("axe-core/axe.min.js") })));
    await Promise.all([essai.joueur.ouvrir(page), essai.officier.ouvrir(chef)]);
    await cliquer(page, "Simuler la connexion Wargaming");
    await cliquer(page, "Envoyer ma demande");
    await titre(page, "Demande envoyée");
    await cliquer(chef, "Actualiser");
    await texte(chef, "Comptes (1)");
    await chef.getByLabel("Strateur").check();
    await cliquer(chef, "Valider le compte");
    await texte(chef, "Compte validé.");
    await reconnecter(page);
    await texte(page, "Officier de combat · Strateur");
    await cliquer(page, "Simuler la vérification Discord");
    await cliquer(page, "Demander la liaison Discord");
    await titre(page, "Liaison en attente");
    await cliquer(chef, "Actualiser");
    await cliquer(chef, "Discord (1)");
    await cliquer(chef, "Valider la liaison");
    await texte(chef, "Liaison validée.");
    await cliquer(page, "Actualiser");
    await titre(page, "Discord lié");
    await cliquer(page, "Demander l’ajout de Sommet");
    await texte(page, "Validation du secondaire en attente.");
    await cliquer(chef, "Actualiser");
    await cliquer(chef, "Secondaires (1)");
    await cliquer(chef, "Valider le secondaire");
    await texte(chef, "Secondaire validé.");
    await cliquer(page, "Actualiser");
    await texte(page, "Secondaire validé. Tes droits restent ceux de ton principal.");

    const doublon = projet.project.name === "mobile-chromium";
    await essai.depart(doublon);
    await reconnecter(page);
    await titre(page, "Remplacer mon principal");
    await texte(page, "48 h");
    await verifier(page);
    await cliquer(page, "Proposer Sommet comme principal");
    await titre(page, "Changement à l’examen");
    await cliquer(chef, "Actualiser");
    await cliquer(chef, "Principaux (1)");
    await verifier(chef);
    await cliquer(chef, "Refuser");
    const motif = chef.getByLabel("Motif du refus");
    await motif.fill("Compte à vérifier");
    await cliquer(chef, "Confirmer le refus");
    await texte(chef, "Refus enregistré.");
    await cliquer(page, "Actualiser");
    await texte(page, "Compte à vérifier");
    await cliquer(page, "Proposer Sommet comme principal");
    await titre(page, "Changement à l’examen");
    await cliquer(chef, "Actualiser");
    await cliquer(chef, "Valider le changement");
    await texte(chef, "Changement validé.");
    await reconnecter(page);
    await titre(page, "Reconfirmer mes présences");
    await texte(page, "Sommet");
    await texte(page, "Soldat");
    await texte(page, "24 h");
    await expect(page.getByText("À reconfirmer", { exact: true })).toHaveCount(doublon ? 1 : 2);
    if (doublon) await texte(page, "Déjà inscrit sur le nouveau principal");
    await essai.avancer(12, true);
    await cliquer(page, "Actualiser");
    await titre(page, "Simulation en pause");
    expect((await essai.joueur.envoyer({ action: "reconfirmer" })).status).toBe(409);
    await essai.avancer(24);
    await cliquer(page, "Actualiser");
    await texte(page, "12 h");
    await texte(page, "Présences · H−12");
    await essai.avancer(10);
    await essai.avancer(0);
    await cliquer(page, "Actualiser");
    await texte(page, "2 h");
    await texte(page, "Présences · H−2");
    await expect(page.locator(".historique article").first()).toContainText("Délai restant hors pause · 2 h.");
    await verifier(page);
    if (projet.project.name === "tablet-chromium") {
      await essai.avancer(2);
      await cliquer(page, "Actualiser");
      await titre(page, "Délai de réponse écoulé");
      await expect(page.getByText("Annulée", { exact: true })).toHaveCount(2);
      expect((await essai.joueur.envoyer({ action: "reconfirmer" })).status).toBe(409);
    } else {
      await page.keyboard.press("Tab");
      const nom = doublon ? "Garder mes inscriptions et confirmer le reste" : "Reconfirmer mes présences";
      await expect(page.getByRole("button", { name: nom })).toBeFocused();
      await page.keyboard.press("Enter");
      await titre(page, "Changement terminé");
      await expect(page.getByText("Confirmée", { exact: true })).toHaveCount(doublon ? 1 : 2);
      if (doublon) await texte(page, "Annulée");
    }
    await verifier(page);
  } finally {
    await essai.fermer();
  }
});
