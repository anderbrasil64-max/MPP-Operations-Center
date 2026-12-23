import { expect, test } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
test.use({
  trace: "off",
  screenshot: "off",
  video: "off",
  serviceWorkers: "block",
});

test("Retour de connexion privé, preuve par onglet et retrait de session après révocation", async ({ page }) => {
  const site = "https://mpp-clan.fr/";
  const origine = "https://" + "a".repeat(20) + ".supabase.co";
  const service = origine + "/functions/v1/mpp-comptes-wg/";
  const source = await readFile("supabase/wargaming/client.mjs", "utf8");
  const ticket = randomBytes(32).toString("hex"),
    session = randomBytes(32).toString("hex");
  let empreinte, prouve = false, controle = false;
  const cors = {
    "access-control-allow-origin": site.slice(0, -1),
    "access-control-allow-headers": "content-type,x-mpp-session",
    "access-control-allow-methods": "POST, OPTIONS",
  };
  // Toutes les navigations et requêtes sont interceptées, sans sortie réseau.
  await page.context().route("**/*", async (route) => {
    const req = route.request(), url = req.url();
    if (url.split("#")[0] === site) {
      return route.fulfill({
        contentType: "text/html",
        body:
          '<!doctype html><html lang="fr"><title>Essai privé</title><button>Se connecter</button><output></output>' +
          '<script type="module">import {clientWargaming} from "/client.mjs";' +
          'const c=clientWargaming("' + origine +
          '"); const statut=document.querySelector("output");' +
          'document.querySelector("button").addEventListener("click",()=>c.commencer());' +
          "statut.textContent=(await c.terminer()).etat; window.consulter=c.moi;</script></html>",
      });
    }
    if (url === site + "client.mjs") {
      return route.fulfill({
        contentType: "application/javascript",
        body: source,
      });
    }
    if (!url.startsWith(service)) return route.abort();
    if (req.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: cors });
    }
    if (url.startsWith(service + "depart?onglet=")) {
      empreinte = new URL(url).searchParams.get("onglet");
      return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><meta http-equiv="refresh" content="0;url=' +
          site + "#mpp-wg=" + ticket + '">',
      });
    }
    if (url === service + "ouvrir") {
      const b = req.postDataJSON();
      prouve = b.ticket === ticket &&
        createHash("sha256").update(b.verificateur).digest("hex") === empreinte;
      return route.fulfill({ json: { etat: "actif", session }, headers: cors });
    }
    if (url === service + "moi") {
      controle = req.headers()["x-mpp-session"] === session;
      return route.fulfill({
        status: 403,
        json: { etat: "refus" },
        headers: cors,
      });
    }
    return route.abort();
  });
  await page.goto(site);
  await expect(page.locator("output")).toHaveText("sans_retour");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.locator("output")).toHaveText("actif");
  expect(prouve).toBe(true);
  expect(page.url() === site).toBe(true);
  expect(
    await page.evaluate(() => [localStorage.length, sessionStorage.length]),
  ).toEqual([0, 1]);
  const autre = await page.context().newPage();
  try {
    await autre.goto(site);
    await expect(autre.locator("output")).toHaveText("sans_retour");
    expect(await autre.evaluate(() => sessionStorage.length)).toBe(0);
  } finally {
    await autre.close();
  }
  expect(await page.evaluate(async () => (await window.consulter()).etat)).toBe(
    "refus",
  );
  expect(controle).toBe(true);
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
});
