// Démonstration isolée depuis la racine du dépôt, avec Chromium Playwright.
// Les transitions temporelles appartiennent au terminal, jamais aux formulaires.
import { createInterface } from "node:readline";
import { chromium } from "@playwright/test";
import { trousseSimulee } from "../preproduction/identites.mjs";
import { baseIntegree } from "../preproduction/base.mjs";
import { avecCoupure } from "../preproduction/interruption.mjs";
import { demarrerPreproduction } from "../preproduction/serveur.mjs";

const controle = process.argv.includes("--verifier");
const { fabrique, couper } = avecCoupure(baseIntegree);
const essai = await demarrerPreproduction(fabrique, { trousse: trousseSimulee({ reserve: true }) });
let navigateur;
let terminal;
try {
  navigateur = await chromium.launch({ headless: controle });
  const contexte = await navigateur.newContext({ serviceWorkers: "block" });
  const joueur = await contexte.newPage();
  const officier = await contexte.newPage();
  const coequipier = await contexte.newPage();
  const pages = [joueur, officier, null, coequipier];
  async function ouvrirAdministration() {
    // Une nouvelle vérification produit un nouvel onglet. Un ancien onglet
    // n’hérite jamais du canal privé, même dans le même contexte Chromium.
    const canal = await essai.connecterProprietaire();
    const page = await contexte.newPage();
    try {
      await canal.ouvrir(page);
      if (pages[2] && !pages[2].isClosed()) await pages[2].close();
      pages[2] = page;
      return page;
    } catch (e) {
      await canal.revoquer();
      await page.close();
      throw e;
    }
  }
  await Promise.all([
    essai.joueur.ouvrir(joueur),
    essai.officier.ouvrir(officier),
    essai.coequipier.ouvrir(coequipier)
  ]);
  await joueur.bringToFront();
  if (controle) {
    const administration = await ouvrirAdministration();
    await administration.getByRole("heading", { name: "Délais et rappels" }).waitFor();
    await joueur.getByText("Alpin", { exact: true }).waitFor();
    await coequipier.getByText("Aurore", { exact: true }).waitFor();
    await officier.getByText("Guide · Officier du personnel").waitFor();
    await administration.getByRole("button", { name: "Fermer ma session privée" }).click();
    await administration.getByRole("heading", { name: "Session fermée" }).waitFor();
    const autre = await ouvrirAdministration();
    await autre.getByRole("heading", { name: "Délais et rappels" }).waitFor();
    await essai.signalerPerte();
    await autre.getByRole("button", { name: "Actualiser" }).click();
    await autre.getByRole("alert").filter({ hasText: "Session de simulation terminée." }).waitFor();
    await essai.recupererProprietaire();
    const restauree = await ouvrirAdministration();
    await restauree.getByRole("heading", { name: "Délais et rappels" }).waitFor();
    await essai.signalerDoublePerte();
    await restauree.getByRole("button", { name: "Actualiser" }).click();
    await restauree.getByRole("alert").filter({ hasText: "Session de simulation terminée." }).waitFor();
    await couper(essai.utiliserReserve);
    await essai.reprendreRecuperation();
    const finale = await ouvrirAdministration();
    await finale.getByRole("heading", { name: "Délais et rappels" }).waitFor();
    console.info("Quatre onglets, perte simple et double, coupure, reprise et nouvelle connexion privée vérifiés.");
  } else await interagir(pages, ouvrirAdministration);
} finally {
  terminal?.close();
  try { await navigateur?.close(); } finally { await essai.fermer(); }
}

async function interagir(pages, ouvrirAdministration) {
  console.info("1 · Alpin    2 · Guide    3 · Administration privée    4 · Aurore");
  console.info("Tape 3 pour simuler la double vérification du propriétaire. Tape admin pour rouvrir une session privée.");
  console.info("Tape perte pour simuler la perte du facteur, puis secours pour le remplacer. Aucune saisie de code réel.");
  console.info("Pour perdre aussi le secours, tape double-perte puis reserve. Le moyen indépendant est simulé dès le départ.");
  console.info("Pour simuler une coupure, tape coupure à la place de reserve après double-perte, puis terminer et admin.");
  console.info("Actualise les onglets après chaque décision. Pour le second joueur, tape aurore rang 3, aurore depart ou aurore suspendre.");
  console.info("Tape rang 3 avant la première demande pour simuler un officier du personnel. Après validation, rang 9 simule une rétrogradation.");
  console.info("Après validation du secondaire, tape depart. Puis +12 pour avancer de 12 h, pause ou reprise.");
  console.info("La commande doublon simule un départ avec conflit. Ferme les onglets pour terminer.");
  terminal = createInterface({ input: process.stdin });
  let pause = false;
  terminal.on("line", async ligne => {
    const texte = ligne.trim().toLowerCase();
    const cible = texte.startsWith("aurore ") ? 1 : 0;
    const ordre = cible ? texte.slice(7).trim() : texte;
    try {
      if (texte === "perte" || texte === "double-perte") {
        if (texte === "double-perte") await essai.signalerDoublePerte();
        else await essai.signalerPerte();
        if (pages[2] && !pages[2].isClosed()) await pages[2].close();
        if (texte === "double-perte") return console.info("Facteur et secours perdus. Tape reserve.");
        return console.info("Facteur déclaré perdu. L’accès privé est coupé. Tape secours pour le récupérer.");
      }
      if (texte === "coupure") {
        await couper(essai.utiliserReserve);
        return console.info("Réponse interrompue après validation. Tape terminer pour confirmer les nouveaux moyens.");
      }
      if (texte === "reserve" || texte === "terminer") {
        if (texte === "reserve") await essai.utiliserReserve();
        else await essai.reprendreRecuperation();
        return console.info("Nouveaux moyens confirmés. Tape admin pour une nouvelle connexion.");
      }
      if (texte === "secours") {
        await essai.recupererProprietaire();
        return console.info("Secours simulé utilisé et remplacé. Tape admin pour une nouvelle connexion.");
      }
      if (texte === "admin" || (texte === "3" && (!pages[2] || pages[2].isClosed()))) {
        await (await ouvrirAdministration()).bringToFront();
        return;
      }
      if (/^[1-4]$/.test(texte)) return await pages[Number(texte) - 1].bringToFront();
      if (ordre === "depart") await essai.depart(false, cible);
      else if (ordre === "doublon") await essai.depart(true, cible);
      else if (/^rang (?:[1-9]|10|11)$/.test(ordre)) await essai.synchroniser(Number(ordre.slice(5)), cible);
      else if (ordre === "suspendre") await essai.suspendre(cible);
      else if (cible) return console.info("Horloge commune aux deux joueurs. Tape la commande seule.");
      else if (ordre === "pause" || ordre === "reprise") {
        await essai.avancer(0, ordre === "pause");
        pause = ordre === "pause";
      } else if (/^\+\d{1,3}$/.test(ordre)) await essai.avancer(Number(ordre), pause);
      else return console.info("Commandes disponibles · 1 à 4, admin, perte, secours, double-perte, reserve, coupure, terminer, rang 1 à 11, depart, doublon, suspendre, +12, pause, reprise.");
      console.info("Commande traitée. Actualise les onglets.");
    } catch {
      console.info("Commande refusée. Vérifie l’étape du parcours et la durée.");
    }
  });
  while (pages.some(page => page && !page.isClosed())) {
    await Promise.all(pages.filter(page => page && !page.isClosed()).map(page =>
      new Promise(resolve => page.once("close", resolve))));
  }
}
