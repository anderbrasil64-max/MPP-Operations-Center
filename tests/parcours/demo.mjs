// Démonstration isolée depuis la racine du dépôt, avec Chromium Playwright.
// Les transitions temporelles appartiennent au terminal, jamais aux formulaires.
import { createInterface } from "node:readline";
import { chromium } from "@playwright/test";
import { creerRegistre } from "./registre.mjs";
import { ouvrirOnglet } from "./onglet.mjs";

const essai = await creerRegistre();
let navigateur;
let terminal;
try {
  navigateur = await chromium.launch({ headless: false });
  const contexte = await navigateur.newContext({ serviceWorkers: "block" });
  const joueur = await contexte.newPage();
  const officier = await contexte.newPage();
  await Promise.all([
    ouvrirOnglet(joueur, essai.joueur),
    ouvrirOnglet(officier, essai.officier)
  ]);
  await joueur.bringToFront();
  console.info("Onglet 1 · joueur. Onglet 2 · officier. Actualise après chaque décision.");
  console.info("Après validation du secondaire, tape depart. Puis +12 pour avancer de 12 h, pause ou reprise.");
  terminal = createInterface({ input: process.stdin });
  let pause = false;
  terminal.on("line", async ligne => {
    const ordre = ligne.trim();
    try {
      if (ordre === "depart") await essai.depart();
      else if (ordre === "doublon") await essai.depart(true);
      else if (ordre === "suspendre") await essai.suspendre();
      else if (ordre === "pause" || ordre === "reprise") {
        pause = ordre === "pause";
        await essai.avancer(0, pause);
      } else if (/^\+\d{1,3}$/.test(ordre)) await essai.avancer(Number(ordre), pause);
      else return console.info("Commandes disponibles · depart, doublon, suspendre, +12, pause, reprise.");
      console.info("Commande traitée. Actualise les deux onglets.");
    } catch {
      console.info("Commande refusée. Vérifie l’étape du parcours et la durée.");
    }
  });
  await Promise.all([joueur, officier].map(page => page.isClosed() ? undefined :
    new Promise(resolve => page.once("close", resolve))));
} finally {
  terminal?.close();
  await navigateur?.close();
  await essai.fermer();
}
