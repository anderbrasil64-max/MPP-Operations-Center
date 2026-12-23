import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
test.use({ trace: "off", serviceWorkers: "block", screenshot: "off", video: "off" });

test("La console privée se connecte sans compte de jeu et décide pour le commandant", async ({ page }) => {
  const origine = "https://direction.invalid/";
  const demandes = [];
  await page.route("**/*", async r => {
    const url = r.request().url();
    if (url === origine) return r.fulfill({ contentType:"text/html", body:
      '<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Direction MPP</title><link rel="stylesheet" href="/console.css"></head><body><main></main></body></html>' });
    for (const f of ["console.css", "console.mjs"]) if (url === origine+f)
      return r.fulfill({contentType:f.endsWith(".css") ? "text/css" : "text/javascript", body:await readFile("direction/"+f)});
    demandes.push(url);
    return r.abort();
  });
  await page.goto(origine);
  await page.addScriptTag({path: require.resolve("axe-core/axe.min.js")});
  await page.evaluate(async () => {
    const { ouvrirConsole } = await import("/console.mjs");
    let actif, fait = false;
    ouvrirConsole(document.querySelector("main"), {
      identifier:async () => (actif = Object.freeze({})),
      fermer:async () => { actif=undefined; },
      requete:async (preuve,b) => {
        if(!actif || preuve!==actif) throw Error();
        if(b.action==="file") return { etat:"file",fin:Date.now()+60000,demandes:fait ? [] :
          [{ demande:"demande",grade:1,wot:1,pseudo:"Chef",nom:"Aile <bleue>" }] };
        if (b.action==="decider" && b.accord && b.demande==="demande") { fait=true;return {etat:"ok"}; }
        throw Error();
      }
    });
  });
  const bouton = name => page.getByRole("button",{name,exact:true});
  await bouton("Vérifier mon identité").click();
  await expect(page.getByText("Commandant du clan")).toBeVisible();
  await expect(page.getByText("Discord · Aile <bleue>")).toBeVisible();
  await expect(page.getByText(/Wargaming|Mes présences/)).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(await page.evaluate(async ()=>(await window.axe.run(document,{runOnly:["wcag2a","wcag2aa","wcag21a","wcag21aa"]})).violations.map(v=>v.id))).toEqual([]);
  await bouton("Refuser Chef").click();
  await bouton("Annuler").click();
  await bouton("Valider Chef").click();
  await bouton("Confirmer").click();
  await expect(page.getByText("Liaison validée.")).toBeVisible();
  await bouton("Fermer ma session privée").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Session privée fermée.")).toBeVisible();
  await expect(page.getByText("Liaisons Discord")).toHaveCount(0);
  expect(await page.evaluate(()=>[sessionStorage.length,localStorage.length])).toEqual([0,0]);
  expect(demandes).toEqual([]);
});
