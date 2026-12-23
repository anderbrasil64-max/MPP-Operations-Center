import { test, expect } from "@playwright/test";
import { createRequire } from "node:module";
import { demarrerPreproduction } from "../preproduction/serveur.mjs";

// Le canal HTTP du pilote ne doit pas figurer dans les traces Playwright.
test.use({ trace: "off", serviceWorkers: "block" });

const require = createRequire(import.meta.url);
const cliquer = (page, name) => page.getByRole("button", { name, exact: true }).click();
const statut = (page, texte) => expect(page.getByRole("status")).toHaveText(texte);

test("préproduction locale, une URL partagée ne transmet pas les droits de l’administrateur", async ({ page, context }) => {
  test.setTimeout(90000);
  const essai = await demarrerPreproduction();
  try {
    const direction = await essai.connecterProprietaire();
    const admin = await context.newPage();
    await Promise.all([essai.joueur.ouvrir(page), direction.ouvrir(admin)]);
    await expect(admin.getByText("Délais et rappels")).toBeVisible();
    expect(page.url()).toBe(admin.url());
    expect(await admin.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie.length]))
      .toEqual([0, 0, 0]);
    expect((await context.cookies()).length).toBe(0);

    // Ouvrir la même adresse dans le même contexte, sans identité attribuée par le pilote.
    const visiteur = await context.newPage();
    await visiteur.goto(admin.url());
    await expect(visiteur.getByRole("alert")).toHaveText("Session de simulation terminée.");
    await expect(visiteur.locator("main")).toBeEmpty();
    await expect(page.getByText("Délais et rappels")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Simuler la connexion Wargaming" })).toBeVisible();

    direction.revoquer();
    await cliquer(admin, "Actualiser");
    await expect(admin.getByRole("alert")).toHaveText("Session de simulation terminée.");
    await expect(admin.locator("main")).toBeEmpty();
    await cliquer(page, "Simuler la connexion Wargaming");
    await expect(page.getByRole("button", { name: "Envoyer ma demande" })).toBeVisible();
  } finally {
    await essai.fermer();
  }
});

test("administration séparée, premier officier, délais et suspension", async ({ page, context, request }) => {
  test.setTimeout(90000);
  expect((await request.get("/tests/parcours/administration.mjs")).status()).toBe(404);
  const essai = await demarrerPreproduction();
  try {
    const direction = await essai.connecterProprietaire();
    await essai.synchroniser(3);
    const chef = await context.newPage();
    const admin = await context.newPage();
    await admin.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
    await Promise.all([essai.joueur.ouvrir(page), essai.officier.ouvrir(chef),
      direction.ouvrir(admin)]);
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
    const reexamen = admin.getByText("12 janvier 2030", { exact: true });
    await expect(reexamen).toBeVisible();
    await admin.getByLabel("Réexamen des suspensions en jours").fill("30");
    await cliquer(admin, "Enregistrer les délais");
    await statut(admin, "Délais enregistrés.");
    await expect(admin.getByLabel("Réexamen des suspensions en jours")).toHaveValue("30");
    await expect(reexamen).toBeVisible();
    await essai.avancer(240);
    await cliquer(admin, "Actualiser");
    await expect(admin.getByText("Dossier à examiner. Aucune suppression automatique.")).toBeVisible();
    await cliquer(page, "Actualiser");
    await expect(page.getByRole("heading", { name: "Compte suspendu" })).toBeVisible();
  } finally {
    await essai.fermer();
  }
});

test("délais courts, pause sans gel et rappels uniques dans l’historique du joueur", async ({ page, context }) => {
  test.setTimeout(90000);
  const essai = await demarrerPreproduction();
  const messages = page.locator(".historique article strong");
  const voir = texte => expect(page.getByText(texte, { exact: true })).toBeVisible();
  try {
    const direction = await essai.connecterProprietaire();
    // Partir d’un joueur dont le secondaire et la liaison sont déjà validés.
    await essai.synchroniser(9);
    for (const [type, actions] of [["compte", ["wot", "inscrire"]], ["discord", ["verifier", "lier"]],
      ["secondaire", ["secondaire"]]]) {
      for (const action of actions) expect((await essai.joueur.envoyer({ action })).status).toBe(200);
      const { demandes } = (await essai.officier.envoyer({ action: "lire" })).body;
      const { id } = demandes.find(d => d.type === type);
      const choix = type === "compte" ? { grade: 9, strateur: false } : {};
      expect((await essai.officier.envoyer({ action: "valider", id, ...choix })).status).toBe(200);
      if (type === "compte") expect((await essai.joueur.envoyer({ action: "reconnexion" })).status).toBe(200);
    }

    const admin = await context.newPage();
    await direction.ouvrir(admin);
    await admin.getByLabel("Remplacement du principal en heures").fill("8");
    await admin.getByLabel("Reconfirmation en heures").fill("6");
    await admin.getByLabel("Geler les délais de réponse pendant la pause").uncheck();
    await cliquer(admin, "Enregistrer les délais");
    await statut(admin, "Délais enregistrés.");
    await essai.depart();
    await essai.joueur.ouvrir(page);
    await cliquer(page, "Simuler la reconnexion WoT");
    await voir("8 h");
    await expect(messages).toHaveText(["Principal · Avis"]);
    await essai.avancer(4);
    await cliquer(page, "Actualiser");
    await expect(messages).toHaveText(["Principal · H−4", "Principal · Avis"]);
    await cliquer(page, "Proposer Sommet comme principal");
    await voir("Changement à l’examen");
    await cliquer(admin, "Actualiser");
    await cliquer(admin, "Principaux (1)");
    await cliquer(admin, "Valider le changement");
    await statut(admin, "Changement validé.");
    await cliquer(page, "Actualiser");
    await cliquer(page, "Simuler la reconnexion WoT");
    await voir("6 h");
    await expect(messages.first()).toHaveText("Présences · Avis");
    await essai.avancer(0, true);
    await essai.avancer(4, true);
    await cliquer(page, "Actualiser");
    await voir("Simulation en pause");
    await essai.avancer(0);
    await essai.avancer(0);
    await cliquer(page, "Actualiser");
    await voir("2 h");
    await expect(messages).toHaveText(["Présences · H−2", "Présences · Avis", "Principal · H−4", "Principal · Avis"]);
    await expect(page.locator(".historique article").first()).toContainText("Délai restant, pause comprise · 2 h.");
  } finally {
    await essai.fermer();
  }
});

test("Strateur temporaire, expiration pendant une pause et promotion WoT validée", async ({ page, context }) => {
  test.setTimeout(90000);
  const essai = await demarrerPreproduction();
  const grade = nom => expect(page.getByText(nom, { exact: true })).toBeVisible();
  const decision = async acteur => {
    await acteur.getByLabel("Motif de la décision").fill("Affectation fictive");
    await cliquer(acteur, "Confirmer le grade");
    await statut(acteur, "Décision enregistrée. Nouvelle connexion requise.");
    await cliquer(page, "Actualiser");
    await cliquer(page, "Simuler la reconnexion WoT");
    await grade("Officier de combat · Strateur");
  };
  try {
    const direction = await essai.connecterProprietaire();
    await essai.synchroniser(9);
    const chef = await context.newPage();
    const admin = await context.newPage();
    await Promise.all([essai.joueur.ouvrir(page), essai.officier.ouvrir(chef)]);
    await cliquer(page, "Simuler la connexion Wargaming");
    await cliquer(page, "Envoyer ma demande");
    await expect(page.getByRole("heading", { name: "Demande envoyée" })).toBeVisible();
    await cliquer(chef, "Actualiser");
    await cliquer(chef, "Valider le compte");
    await statut(chef, "Compte validé.");
    await expect(chef.getByLabel("Grade exceptionnel")).toHaveCount(0);

    await direction.ouvrir(admin);
    await expect(admin.getByLabel("Décision sur le grade")).toHaveValue("temporaire");
    await expect(admin.getByLabel("Durée de la dérogation en jours")).toHaveValue("1");
    const choix = admin.getByLabel("Grade exceptionnel");
    const strateur = admin.getByLabel("Strateur");
    await choix.selectOption("4");
    await strateur.check();
    await choix.selectOption("3");
    await expect(strateur).toBeHidden();
    await choix.selectOption("4");
    await expect(strateur).not.toBeChecked();
    await strateur.check();
    await decision(admin);
    await page.getByText("Compétition · Coupe alpine").click();
    await page.getByLabel("Ouvrir les inscriptions").uncheck();
    await essai.avancer(23, true);
    await essai.avancer(1, false);
    await cliquer(page, "Enregistrer les règles");
    await expect(page.getByRole("alert")).toHaveText("Action interdite.");
    await cliquer(page, "Actualiser");
    await grade("Soldat");
    await expect(page.getByLabel("Ouvrir les inscriptions")).toHaveCount(0);

    await essai.synchroniser(4);
    await cliquer(page, "Actualiser");
    await cliquer(page, "Simuler la reconnexion WoT");
    await grade("Soldat");
    await cliquer(chef, "Actualiser");
    await expect(chef.getByLabel("Décision sur le grade")).toHaveValue("promotion");
    await chef.getByLabel("Strateur").check();
    await decision(chef);
    await essai.synchroniser(9);
    await cliquer(page, "Actualiser");
    await cliquer(page, "Simuler la reconnexion WoT");
    await grade("Soldat");
    await expect(page.getByLabel("Ouvrir les inscriptions")).toHaveCount(0);
  } finally {
    await essai.fermer();
  }
});
