// Démonstration isolée depuis la racine du dépôt, avec Chromium Playwright.
// Les transitions temporelles appartiennent au terminal, jamais aux formulaires.
import { createInterface } from "node:readline";
import { chromium } from "@playwright/test";
import { creerRegistre } from "./registre.mjs";
import { ouvrirOnglet } from "./onglet.mjs";

const controle = process.argv.includes("--verifier");
const essai = await creerRegistre({ avecAdministration: true });
let navigateur;
let terminal;
try {
  navigateur = await chromium.launch({ headless: controle });
  const contexte = await navigateur.newContext({ serviceWorkers: "block" });
  const joueur = await contexte.newPage();
  const officier = await contexte.newPage();
  const administration = await contexte.newPage();
  const pages = [joueur, officier, administration];
  await Promise.all([
    ouvrirOnglet(joueur, essai.joueur),
    ouvrirOnglet(officier, essai.officier),
    ouvrirOnglet(administration, essai.administration)
  ]);
  await joueur.bringToFront();
  if (controle) {
    await administration.getByRole("heading", { name: "Délais et rappels" }).waitFor();
    console.info("Les trois onglets sont prêts. Fin de la vérification hors ligne.");
  } else await interagir(pages);
} finally {
  terminal?.close();
  await navigateur?.close();
  await essai.fermer();
}

async function interagir(pages) {
  console.info("Onglet 1 · joueur. Onglet 2 · officier. Onglet 3 · administration. Actualise après chaque décision.");
  console.info("Tape rang 3 avant la première demande pour simuler un officier du personnel. Après validation, rang 9 simule une rétrogradation.");
  console.info("Après validation du secondaire, tape depart. Puis +12 pour avancer de 12 h, pause ou reprise.");
  console.info("La commande doublon simule un départ avec conflit. Ferme les trois onglets pour terminer.");
  terminal = createInterface({ input: process.stdin });
  let pause = false;
  terminal.on("line", async ligne => {
    const ordre = ligne.trim();
    try {
      if (ordre === "depart") await essai.depart();
      else if (ordre === "doublon") await essai.depart(true);
      else if (/^rang (?:[1-9]|10|11)$/.test(ordre)) await essai.synchroniser(Number(ordre.slice(5)));
      else if (ordre === "suspendre") await essai.suspendre();
      else if (ordre === "pause" || ordre === "reprise") {
        await essai.avancer(0, ordre === "pause");
        pause = ordre === "pause";
      } else if (/^\+\d{1,3}$/.test(ordre)) await essai.avancer(Number(ordre), pause);
      else return console.info("Commandes disponibles · rang 1 à 11, depart, doublon, suspendre, +12, pause, reprise.");
      console.info("Commande traitée. Actualise les onglets.");
    } catch {
      console.info("Commande refusée. Vérifie l’étape du parcours et la durée.");
    }
  });
  await Promise.all(pages.map(page => page.isClosed() ? undefined :
    new Promise(resolve => page.once("close", resolve))));
}
