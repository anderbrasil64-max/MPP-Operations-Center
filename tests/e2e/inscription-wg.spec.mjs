import { expect, test } from "@playwright/test";
import { randomInt } from "node:crypto";
import { demarrerPreproduction } from "../preproduction/serveur.mjs";
import { preparerConstat } from "../preproduction/wargaming/adhesion.ts";
import { dossierInscription } from "../preproduction/wargaming/inscription.mjs";

test.use({ trace: "off", screenshot: "off", video: "off" });
test("Inscription WoT contrôlée, décision séparée et liaison Discord simulée", async ({ page, browser }) => {
  test.setTimeout(90000);
  const compte = randomInt(10000000, 20000000);
  const clan = randomInt(10000, 50000);
  const constat = await preparerConstat(compte, clan, Date.now(), {
    status: "ok",
    data: {
      [compte]: {
        account_id: compte,
        role: "personnel_officer",
        clan: { tag: "-MPP1", clan_id: clan },
      },
    },
  });
  const dossier = dossierInscription(constat);
  const banc = await demarrerPreproduction(undefined, {
    adhesion: dossier.adhesion,
  });
  const officier = await browser.newPage({ serviceWorkers: "block" });
  const clic = async (p, nom) => {
    const [rep] = await Promise.all([
      p.waitForResponse((r) =>
        r.request().method() === "POST" && r.url().endsWith("/essai-mpp/action")
      ),
      p.getByRole("button", { name: nom, exact: true }).click(),
    ]);
    await rep.finished();
    await p.locator("main[aria-busy=false]").waitFor({ state: "attached" });
    expect(rep.status()).toBe(200);
  };
  try {
    await Promise.all([
      banc.joueur.ouvrir(page),
      banc.officier.ouvrir(officier),
    ]);
    expect(await dossier.verifierMembre(compte + 1)).toBe(false);
    expect(await dossier.verifierMembre(compte)).toBe(true);
    await clic(page, "Simuler la connexion Wargaming");
    await expect(page.getByText("Officier du personnel", { exact: true }))
      .toBeVisible();
    await clic(page, "Envoyer ma demande");
    await expect(page.getByRole("heading", { name: "Demande envoyée" }))
      .toBeVisible();
    await expect(page.getByRole("button", { name: "Valider le compte" }))
      .toHaveCount(0);
    await clic(officier, "Actualiser");
    await clic(officier, "Valider le compte");
    await clic(page, "Actualiser");
    expect(await dossier.verifierMembre(compte)).toBe(true);
    await clic(page, "Simuler la reconnexion WoT");
    await expect(page.getByRole("heading", { name: "Mon espace MPP" }))
      .toBeVisible();
    await clic(page, "Simuler la vérification Discord");
    await clic(page, "Demander la liaison Discord");
    await expect(page.getByRole("heading", { name: "Liaison en attente" }))
      .toBeVisible();
    await clic(officier, "Actualiser");
    // Changer le filtre est local, sans transaction HTTP.
    await officier.getByRole("button", { name: "Discord (1)", exact: true }).click();
    await clic(officier, "Valider la liaison");
    await clic(page, "Actualiser");
    await expect(page.getByRole("heading", { name: "Discord lié" }))
      .toBeVisible();
  } finally {
    dossier.fermer();
    await officier.close();
    await banc.fermer();
  }
});
