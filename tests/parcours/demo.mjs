// Démonstration isolée depuis la racine du dépôt, avec Chromium Playwright.
// Les transitions temporelles appartiennent au terminal, jamais aux formulaires.
import { createInterface } from "node:readline";
import { chromium } from "@playwright/test";
import { demarrerPreproduction } from "../preproduction/serveur.mjs";

const controle = process.argv.includes("--verifier");
const essai = await demarrerPreproduction();
let navigateur;
let terminal;
try {
  navigateur = await chromium.launch({ headless: controle });
  const contexte = await navigateur.newContext({ serviceWorkers: "block" });
  const joueur = await contexte.newPage();
  const officier = await contexte.newPage();
  const administration = await contexte.newPage();
  const coequipier = await contexte.newPage();
  const pages = [joueur, officier, administration, coequipier];
  await Promise.all([
    essai.joueur.ouvrir(joueur),
    essai.officier.ouvrir(officier),
    essai.administration.ouvrir(administration),
    essai.coequipier.ouvrir(coequipier)
  ]);
  await joueur.bringToFront();
  if (controle) {
    await administration.getByRole("heading", { name: "Délais et rappels" }).waitFor();
    await joueur.getByText("Alpin", { exact: true }).waitFor();
    await coequipier.getByText("Aurore", { exact: true }).waitFor();
    await officier.getByText("Guide · Officier du personnel").waitFor();
    console.info("Préproduction locale vérifiée. Quatre onglets dont deux joueurs distincts.");
  } else await interagir(pages);
} finally {
  terminal?.close();
  try { await navigateur?.close(); } finally { await essai.fermer(); }
}

async function interagir(pages) {
  console.info("1 · Alpin    2 · Guide    3 · Administration    4 · Aurore");
  console.info("Actualise les onglets après chaque décision. Pour le second joueur, tape aurore rang 3, aurore depart ou aurore suspendre.");
  console.info("Tape rang 3 avant la première demande pour simuler un officier du personnel. Après validation, rang 9 simule une rétrogradation.");
  console.info("Après validation du secondaire, tape depart. Puis +12 pour avancer de 12 h, pause ou reprise.");
  console.info("La commande doublon simule un départ avec conflit. Ferme les quatre onglets pour terminer.");
  terminal = createInterface({ input: process.stdin });
  let pause = false;
  terminal.on("line", async ligne => {
    const texte = ligne.trim().toLowerCase();
    const cible = texte.startsWith("aurore ") ? 1 : 0;
    const ordre = cible ? texte.slice(7).trim() : texte;
    try {
      if (ordre === "depart") await essai.depart(false, cible);
      else if (ordre === "doublon") await essai.depart(true, cible);
      else if (/^rang (?:[1-9]|10|11)$/.test(ordre)) await essai.synchroniser(Number(ordre.slice(5)), cible);
      else if (ordre === "suspendre") await essai.suspendre(cible);
      else if (cible) return console.info("Horloge commune aux deux joueurs. Tape la commande seule.");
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
