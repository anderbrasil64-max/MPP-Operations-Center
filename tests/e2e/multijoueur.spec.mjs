import { test, expect } from "@playwright/test";
import { createRequire } from "node:module";
import { demarrerPreproduction } from "../preproduction/serveur.mjs";

test.use({ trace: "off", serviceWorkers: "block" });
const require = createRequire(import.meta.url);
const bouton = (zone, name) => zone.getByRole("button", { name, exact: true });
const cliquer = (zone, nom) => bouton(zone, nom).click();
const carte = (page, name) => page.getByRole("article", { name, exact: true });
const lire = page => cliquer(page, "Actualiser");
const statut = (page, texte) => expect(page.getByRole("status")).toHaveText(texte);

async function verifier(page) {
  const erreurs = await page.evaluate(async () => {
    const audit = await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] });
    return audit.violations.map(v => [v.id, v.nodes.map(n => n.target)]);
  });
  expect(erreurs).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

async function inscrire(page) {
  await cliquer(page, "Simuler la connexion Wargaming");
  await cliquer(page, "Envoyer ma demande");
  await expect(page.getByRole("heading", { name: "Demande envoyée" })).toBeVisible();
}

async function reconnecter(page) {
  await lire(page);
  await cliquer(page, "Simuler la reconnexion WoT");
  await expect(page.getByRole("heading", { name: "Mon espace MPP" })).toBeVisible();
}

async function essayer(context, rang, verifierParcours) {
  test.setTimeout(90000);
  const banc = await demarrerPreproduction();
  try {
    await banc.synchroniser(rang);
    const pages = await Promise.all([banc.joueur, banc.coequipier, banc.officier, await banc.connecterProprietaire()]
      .map(async canal => {
        const page = await context.newPage();
        await page.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
        await canal.ouvrir(page);
        return page;
      }));
    const [alpin, aurore, guide, admin] = pages;
    await expect(alpin).toHaveTitle("Alpin · Simulation MPP");
    await expect(aurore).toHaveTitle("Aurore · Simulation MPP");
    await Promise.all([inscrire(alpin), inscrire(aurore)]);
    await Promise.all([lire(guide), lire(admin)]);
    await expect(bouton(admin, "Comptes (2)")).toBeVisible();
    await verifierParcours({ banc, alpin, aurore, guide, admin });
  } finally {
    await banc.fermer();
  }
}

test("deux inscriptions simultanées, écran périmé et suspension du bon joueur au clavier", async ({ context }) => {
  await essayer(context, 9, async ({ alpin, aurore, guide, admin }) => {
    await expect(bouton(guide, "Comptes (2)")).toBeVisible();
    await verifier(guide);
    await cliquer(carte(guide, "Aurore"), "Valider le compte");
    await statut(guide, "Compte validé.");
    await cliquer(carte(admin, "Aurore"), "Valider le compte");
    await expect(admin.getByRole("alert")).toContainText("La demande a changé");
    await expect(admin.getByRole("alert")).toBeFocused();
    await lire(admin);
    await expect(admin.locator(".compteurs strong")).toHaveText(["2", "2", "0"]);
    await cliquer(carte(admin, "Alpin"), "Valider le compte");
    await statut(admin, "Compte validé.");
    await Promise.all([reconnecter(alpin), reconnecter(aurore)]);
    await expect(bouton(aurore, "Demander l’ajout de Glacier")).toBeVisible();
    await expect(bouton(alpin, "Demander l’ajout de Sommet")).toBeVisible();
    await expect(admin.locator(".compteurs strong")).toHaveText(["3", "3", "0"]);
    await verifier(admin);

    const cible = admin.getByRole("region", { name: "Gestion du grade · Aurore" });
    await cible.getByText("Suspendre le compte · Aurore").focus();
    await admin.keyboard.press("Enter");
    await admin.keyboard.press("Tab");
    await expect(bouton(cible, "Confirmer la suspension")).toBeFocused();
    await admin.keyboard.press("Enter");
    await statut(admin, "Compte suspendu.");
    await expect(admin.locator(".compteurs strong")).toHaveText(["2", "2", "0"]);
    await expect(admin.getByRole("heading", { name: "Dossier suspendu · Aurore" })).toBeVisible();
    await cliquer(aurore, "Demander l’ajout de Glacier");
    await expect(aurore.getByRole("alert")).toHaveText("Action interdite.");
    await lire(aurore);
    await expect(aurore.getByRole("heading", { name: "Compte suspendu" })).toBeVisible();
    await cliquer(alpin, "Simuler la vérification Discord");
    await expect(alpin.getByText("alpin.test")).toBeVisible();
  });
});

test("l’officier joueur valide son coéquipier, puis une rétrogradation bloque la liaison en cours", async ({ context }) => {
  await essayer(context, 3, async ({ banc, alpin, aurore, guide, admin }) => {
    await expect(bouton(guide, "Comptes (1)")).toBeVisible();
    await expect(carte(guide, "Alpin")).toHaveCount(0);
    await cliquer(carte(admin, "Alpin"), "Valider le compte");
    await statut(admin, "Compte validé.");
    await reconnecter(alpin);
    await expect(alpin.getByRole("link", { name: "Examiner les demandes (1)" })).toBeVisible();
    await expect(alpin.getByText("Délais et rappels")).toHaveCount(0);
    await verifier(alpin);
    await cliquer(carte(alpin, "Aurore"), "Valider le compte");
    await statut(alpin, "Compte validé.");
    await reconnecter(aurore);
    await Promise.all([alpin, aurore].map(async page => {
      await cliquer(page, "Simuler la vérification Discord");
      await cliquer(page, "Demander la liaison Discord");
      await expect(page.getByRole("heading", { name: "Liaison en attente" })).toBeVisible();
    }));
    await lire(alpin);
    await cliquer(alpin, "Discord (1)");
    await expect(carte(alpin, "Alpin")).toHaveCount(0);
    await expect(carte(alpin, "Aurore")).toContainText("aurore.test");
    await banc.synchroniser(9);
    await cliquer(carte(alpin, "Aurore"), "Valider la liaison");
    await expect(alpin.getByRole("alert")).toHaveText("Action interdite.");
    await lire(alpin);
    await cliquer(alpin, "Simuler la reconnexion WoT");
    await expect(alpin.getByText("Soldat", { exact: true })).toBeVisible();
    await expect(alpin.getByRole("heading", { name: "Demandes en attente" })).toHaveCount(0);
    await lire(guide);
    await cliquer(guide, "Discord (2)");
    await cliquer(carte(guide, "Aurore"), "Valider la liaison");
    await statut(guide, "Liaison validée.");
    await lire(aurore);
    await expect(aurore.getByRole("heading", { name: "Discord lié" })).toBeVisible();
    await expect(alpin.getByRole("heading", { name: "Liaison en attente" })).toBeVisible();
  });
});
