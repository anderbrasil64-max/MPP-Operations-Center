// Depuis la racine, avec Chromium Playwright installé : node tests/parcours/demo.mjs
// Deux onglets simulés. Utiliser Actualiser pour récupérer la décision de l'autre onglet.
import { chromium } from "@playwright/test";
import { creerEssai } from "./service.mjs";
import { ouvrirOnglet } from "./onglet.mjs";

const essai = creerEssai();
essai.ajouter("Alpin", 4, "alpin.test");
essai.ajouter("Guide", 3, "guide.test", true);

const navigateur = await chromium.launch({ headless: false });
try {
  const contexte = await navigateur.newContext({ serviceWorkers: "block" });
  const joueur = await contexte.newPage();
  const officier = await contexte.newPage();
  await Promise.all([
    ouvrirOnglet(joueur, essai.ouvrir("Alpin")),
    ouvrirOnglet(officier, essai.ouvrir("Guide"))
  ]);
  await joueur.bringToFront();
  console.info("Simulation MPP ouverte. Onglet 1 · joueur. Onglet 2 · officier. Actualise après chaque décision.");
  await Promise.all([joueur, officier].map(page => page.isClosed() ? undefined :
    new Promise(resolve => page.once("close", resolve))));
} finally {
  await navigateur.close();
}
