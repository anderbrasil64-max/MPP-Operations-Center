import { test, expect } from "@playwright/test";
import { baseIntegree } from "../preproduction/base.mjs";
import { trousseSimulee } from "../preproduction/identites.mjs";
import { avecCoupure } from "../preproduction/interruption.mjs";
import { demarrerPreproduction } from "../preproduction/serveur.mjs";

test.use({ trace: "off", serviceWorkers: "block", screenshot: "off", video: "off" });

test("perte du facteur et récupération, les anciens onglets restent sans accès privé", async ({ page, context }) => {
  test.setTimeout(90000);
  let secoursDisponible = false;
  const essai = await demarrerPreproduction(undefined, {
    simuler: ({ service, confirmer }) => service === "secours" && !secoursDisponible ? null : confirmer()
  });
  const guide = await context.newPage();
  const membre = await context.newPage();
  const actualiser = p => p.getByRole("button", { name: "Actualiser" }).click();
  const prive = p => p.getByRole("region", { name: "Session privée" });
  try {
    const initial = await essai.connecterProprietaire();
    await Promise.all([initial.ouvrir(page), essai.officier.ouvrir(guide), essai.joueur.ouvrir(membre)]);
    await expect(prive(page)).toBeVisible();
    await expect(prive(guide)).toHaveCount(0);
    await expect(prive(membre)).toHaveCount(0);

    await essai.signalerPerte();
    await actualiser(page);
    await expect(page.getByRole("alert")).toBeFocused();
    await expect(page.locator("main")).toBeEmpty();
    await expect(essai.recupererProprietaire()).rejects.toMatchObject({ status: 403 });
    await expect(essai.connecterProprietaire()).rejects.toMatchObject({ status: 403 });

    // Les opérations des membres continuent pendant la perte du facteur.
    await membre.getByRole("button", { name: "Simuler la connexion Wargaming" }).click();
    await membre.getByRole("button", { name: "Envoyer ma demande" }).click();
    await expect(membre.getByRole("heading", { name: "Demande envoyée" })).toBeVisible();
    await actualiser(guide);
    await expect(guide.getByRole("button", { name: "Comptes (1)" })).toBeVisible();

    secoursDisponible = true;
    await essai.recupererProprietaire();
    await page.reload();
    await expect(page.getByRole("alert")).toHaveText("Session de simulation terminée.");
    const nouvelle = await context.newPage();
    const privee = await essai.connecterProprietaire();
    await privee.ouvrir(nouvelle);
    await expect(prive(nouvelle)).toBeVisible();
    await expect(nouvelle.getByRole("article", { name: "Alpin" })).toBeVisible();
    await actualiser(page);
    await expect(page.locator("main")).toBeEmpty();
    await expect(prive(guide)).toHaveCount(0);
    await expect(prive(membre)).toHaveCount(0);
    expect(await nouvelle.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie.length]))
      .toEqual([0, 0, 0]);
    expect(await context.cookies()).toHaveLength(0);
  } finally {
    await essai.fermer();
  }
});

test("double perte et coupure, la reprise ne rend aucun privilège aux anciens onglets", async ({ page, context }) => {
  test.setTimeout(90000);
  const { fabrique, couper } = avecCoupure(baseIntegree);
  const essai = await demarrerPreproduction(fabrique, { trousse: trousseSimulee({ reserve: true }) });
  const guide = await context.newPage();
  const prive = p => p.getByRole("region", { name: "Session privée" });
  try {
    const initial = await essai.connecterProprietaire();
    await Promise.all([initial.ouvrir(page), essai.officier.ouvrir(guide)]);
    await expect(prive(page)).toBeVisible();
    await essai.signalerDoublePerte();
    await page.getByRole("button", { name: "Actualiser" }).press("Enter");
    await expect(page.getByRole("alert")).toBeFocused();
    await expect(page.locator("main")).toBeEmpty();
    await expect(essai.recupererProprietaire()).rejects.toMatchObject({ status: 403 });
    await couper(essai.utiliserReserve);
    await expect(essai.connecterProprietaire()).rejects.toMatchObject({ status: 403 });
    await guide.getByRole("button", { name: "Actualiser" }).press("Enter");
    await expect(guide.getByText("Guide · Officier du personnel")).toBeVisible();
    await expect(prive(guide)).toHaveCount(0);

    await essai.reprendreRecuperation();
    await expect(essai.reprendreRecuperation()).rejects.toMatchObject({ status: 403 });
    await page.reload();
    await expect(page.getByRole("alert")).toHaveText("Session de simulation terminée.");
    const nouvelle = await context.newPage();
    const privee = await essai.connecterProprietaire();
    await privee.ouvrir(nouvelle);
    await expect(prive(nouvelle)).toBeVisible();
    await expect(prive(guide)).toHaveCount(0);
    await expect(page.locator("main")).toBeEmpty();
    for (const onglet of [page, guide, nouvelle]) {
      expect(await onglet.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
    }
    expect(await context.cookies()).toHaveLength(0);
  } finally {
    await essai.fermer();
  }
});
