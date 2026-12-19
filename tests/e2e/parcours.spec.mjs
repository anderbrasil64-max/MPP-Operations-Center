import { test, expect } from "@playwright/test";
import { createRequire } from "node:module";
import { creerEssai } from "../parcours/service.mjs";
import { chemin, ouvrirOnglet } from "../parcours/onglet.mjs";

const require = createRequire(import.meta.url);
async function afficher(page, session) {
  await page.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
  await ouvrirOnglet(page, session);
}

const bouton = (page, name) => page.getByRole("button", { name, exact: true });
const cliquer = (page, name) => bouton(page, name).click();
const titre = (page, name) => expect(page.getByRole("heading", { name, exact: true })).toBeVisible();

async function verifier(page) {
  const erreurs = await page.evaluate(async () => {
    const res = await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] });
    return res.violations.map(v => [v.id, v.nodes.map(n => n.target)]);
  });
  expect(erreurs).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test("première inscription, validation au clavier puis liaison indépendante", async ({ page, context, request }) => {
  for (const url of [chemin, "/tests/parcours/index.html", "/tests/parcours/interface.mjs", "/tests/parcours/service.mjs"]) {
    expect((await request.get(url)).status()).toBe(404);
  }
  const essai = creerEssai();
  essai.ajouter("Alpin", 4, "alpin.test");
  essai.ajouter("Guide", 3, "guide.test", true);
  await afficher(page, essai.ouvrir("Alpin"));
  await verifier(page);
  await page.keyboard.press("Tab");
  await expect(bouton(page, "Simuler la connexion Wargaming")).toBeFocused();
  await page.keyboard.press("Enter");
  await titre(page, "Créer mon compte");
  await expect(page.getByText("Officier de combat", { exact: true })).toBeVisible();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  await titre(page, "Demande envoyée");
  await expect(bouton(page, "Simuler la vérification Discord")).toHaveCount(0);
  const chef = await context.newPage();
  await afficher(chef, essai.ouvrir("Guide"));
  await titre(chef, "Demandes en attente");
  await expect(chef.getByLabel("Grade à attribuer")).toHaveValue("4");
  await verifier(chef);
  await chef.getByLabel("Grade à attribuer").focus();
  await chef.keyboard.press("Tab");
  await expect(chef.getByLabel("Strateur")).toBeFocused();
  await chef.keyboard.press("Space");
  await chef.keyboard.press("Tab");
  await chef.keyboard.press("Tab");
  await expect(bouton(chef, "Valider le compte")).toBeFocused();
  await chef.keyboard.press("Enter");
  await expect(chef.getByRole("status")).toHaveText("Compte validé.");
  await cliquer(page, "Actualiser");
  await titre(page, "Mon espace MPP");
  await expect(page.getByText("Officier de combat · Strateur")).toBeVisible();
  await expect(page.getByText("Demandes en attente")).toHaveCount(0);
  await cliquer(page, "Simuler la vérification Discord");
  await titre(page, "Confirmer mon Discord");
  await cliquer(page, "Demander la liaison Discord");
  await titre(page, "Liaison en attente");
  await cliquer(chef, "Actualiser");
  await cliquer(chef, "Discord (1)");
  await expect(chef.getByText("alpin.test")).toBeVisible();
  await expect(chef.getByRole("combobox")).toHaveCount(0);
  await verifier(chef);
  await cliquer(chef, "Valider la liaison");
  await expect(chef.getByRole("status")).toHaveText("Liaison validée.");
  await cliquer(page, "Actualiser");
  await titre(page, "Discord lié");
  await verifier(page);
});

test("refus motivé, nouvel examen par la direction et accès limité du réserviste", async ({ page, context }) => {
  const essai = creerEssai();
  essai.ajouter("Crête", 3, "crete.test");
  await afficher(page, essai.ouvrir("Crête"));
  await cliquer(page, "Simuler la connexion Wargaming");
  await cliquer(page, "Envoyer ma demande");
  await titre(page, "Demande envoyée");
  const admin = await context.newPage();
  await afficher(admin, essai.administrer());
  await expect(admin.locator(".compteurs strong")).toHaveText(["0", "0", "0"]);
  await cliquer(admin, "Refuser");
  const motif = admin.getByLabel("Motif du refus");
  await expect(motif).toBeFocused();
  await admin.keyboard.press("Escape");
  await expect(bouton(admin, "Refuser")).toBeFocused();
  await cliquer(admin, "Refuser");
  await verifier(admin);
  await motif.fill("  ");
  await cliquer(admin, "Confirmer le refus");
  await expect(motif).toBeVisible();
  const texte = "Compte principal à confirmer <b>avant inscription</b>";
  await motif.fill(texte);
  await cliquer(admin, "Confirmer le refus");
  await expect(admin.getByRole("status")).toHaveText("Refus enregistré.");
  await cliquer(page, "Actualiser");
  await titre(page, "Inscription refusée");
  await expect(page.getByText(texte)).toBeVisible();
  await expect(page.locator("b")).toHaveCount(0);
  await cliquer(page, "Simuler la connexion Wargaming");
  await cliquer(page, "Envoyer ma demande");
  await titre(page, "Demande envoyée");
  await cliquer(admin, "Actualiser");
  const choix = admin.getByLabel("Grade à attribuer");
  await choix.selectOption("4");
  await admin.getByLabel("Strateur").check();
  await choix.selectOption("11");
  await expect(admin.getByLabel("Strateur")).toBeHidden();
  await cliquer(admin, "Valider le compte");
  await expect(admin.locator(".compteurs strong")).toHaveText(["1", "0", "0"]);
  await cliquer(page, "Actualiser");
  await expect(page.getByText("Réserviste", { exact: true })).toBeVisible();
  await expect(bouton(page, "Simuler la vérification Discord")).toBeVisible();
  await verifier(page);
});

test("décision périmée puis révocation sans conserver les commandes", async ({ page, context }) => {
  const essai = creerEssai();
  essai.ajouter("Lac", 9, "lac.test");
  const candidat = essai.ouvrir("Lac");
  candidat.traiter({ action: "wot" });
  candidat.traiter({ action: "inscrire" });
  const session = essai.administrer();
  await afficher(page, session);
  const autre = await context.newPage();
  await afficher(autre, essai.administrer());
  await cliquer(autre, "Valider le compte");
  await expect(autre.getByRole("status")).toHaveText("Compte validé.");
  await cliquer(page, "Valider le compte");
  await expect(page.getByRole("alert")).toBeFocused();
  await expect(page.getByRole("alert")).toContainText("demande a changé");
  await cliquer(page, "Actualiser");
  await expect(page.locator(".compteurs strong")).toHaveText(["1", "1", "0"]);
  session.revoquer();
  await cliquer(page, "Actualiser");
  await expect(page.getByRole("alert")).toContainText("Session terminée");
  await expect(page.locator("main")).toBeEmpty();
});

test("refuser puis redemander une liaison conserve le compte et ses droits", async ({ page, context }) => {
  const essai = creerEssai();
  essai.ajouter("Alpin", 11, "alpin.test", true);
  essai.ajouter("Guide", 3, "guide.test", true);
  await afficher(page, essai.ouvrir("Alpin"));
  const chef = await context.newPage();
  await afficher(chef, essai.ouvrir("Guide"));
  for (const accepter of [false, true]) {
    await cliquer(page, "Simuler la vérification Discord");
    await cliquer(page, "Demander la liaison Discord");
    await titre(page, "Liaison en attente");
    await cliquer(chef, "Actualiser");
    await chef.getByRole("link", { name: "Examiner les demandes (1)" }).click();
    await cliquer(chef, "Discord (1)");
    if (accepter) {
      await cliquer(chef, "Valider la liaison");
      await expect(chef.getByRole("status")).toHaveText("Liaison validée.");
    } else {
      await cliquer(chef, "Refuser");
      await chef.getByLabel("Motif du refus").fill("Identité à confirmer");
      await cliquer(chef, "Confirmer le refus");
      await expect(chef.getByRole("status")).toHaveText("Refus enregistré.");
    }
    await cliquer(page, "Actualiser");
    await titre(page, accepter ? "Discord lié" : "Liaison refusée");
    if (!accepter) await expect(page.getByText("Identité à confirmer")).toBeVisible();
    await expect(page.getByText("Réserviste", { exact: true })).toBeVisible();
    await expect(page.getByText("Compte validé", { exact: true })).toBeVisible();
    await expect(chef.locator(".compteurs strong")).toHaveText(["2", "1", accepter ? "1" : "0"]);
  }
});
