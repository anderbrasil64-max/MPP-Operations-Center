// Scénario identique pour la répétition locale et le contrôle PostgreSQL 17.
// Deux processus Chromium distincts, quatre contextes sans cookies communs.
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";

const bouton = (zone, name) => zone.getByRole("button", { name, exact: true });
const dossier = (page, name) => page.getByRole("article", { name, exact: true });

async function agir(page, commande, zone = page) {
  const [reponse] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/essai-mpp/action")),
    bouton(zone, commande).click()
  ]);
  await reponse.finished();
  await page.locator("main[aria-busy=false]").waitFor({ state: "attached" });
  return reponse.status();
}

async function cliquer(...args) {
  assert.equal(await agir(...args), 200, "Action attendue · " + args[1]);
}

const actualiser = (...pages) => Promise.all(pages.map(page => cliquer(page, "Actualiser")));

async function ouvrir(navigateur, canal) {
  const contexte = await navigateur.newContext({ serviceWorkers: "block" });
  const page = await contexte.newPage();
  page.setDefaultTimeout(20000);
  await canal.ouvrir(page);
  return page;
}

export async function verifierNavigateurs(essai, controle) {
  const navigateurs = [];
  let phase = "ouverture";
  // Aucune trace, capture ou sortie des sessions vers le journal de la CI.
  async function paire(fonction, mode, action, attendus, revoquer) {
    const statuts = controle ? await controle.mesurer(fonction, mode, action, revoquer) : await action();
    assert.deepEqual(statuts.sort((a, b) => a - b), attendus);
    if (controle) console.info("[database] MPP-HTTP PASS deux connexions · " + phase);
  }

  try {
    for (let i = 0; i < 2; i++) navigateurs.push(await chromium.launch({ headless: true }));
    const direction = await essai.connecterProprietaire();
    const [alpin, aurore, guide, admin] = await Promise.all([
      ouvrir(navigateurs[0], essai.joueur), ouvrir(navigateurs[1], essai.coequipier),
      ouvrir(navigateurs[0], essai.officier), ouvrir(navigateurs[1], direction)
    ]);
    let erreurs = 0;
    for (const page of [alpin, aurore, guide, admin]) page.on("pageerror", () => { erreurs++; });
    const joueurs = [alpin, aurore];
    const decideurs = [guide, admin];
    phase = "inscriptions indépendantes";
    await Promise.all(joueurs.map(p => cliquer(p, "Simuler la connexion Wargaming")));
    await paire("inscrire", "independant",
      () => Promise.all(joueurs.map(p => agir(p, "Envoyer ma demande"))), [200, 200]);
    await actualiser(...decideurs);
    for (const p of decideurs) await bouton(p, "Comptes (2)").waitFor();

    phase = "validation unique du compte";
    await paire("decider", "unique", () => Promise.all(decideurs.map(p =>
      agir(p, "Valider le compte", dossier(p, "Alpin")))), [200, 409]);
    await actualiser(...decideurs);
    for (const p of decideurs) {
      assert.deepEqual(await p.locator(".compteurs strong").allTextContents(), ["2", "2", "0"]);
      await dossier(p, "Aurore").waitFor();
      assert.equal(await dossier(p, "Alpin").count(), 0);
    }
    await cliquer(guide, "Valider le compte", dossier(guide, "Aurore"));
    await actualiser(...joueurs);
    await Promise.all(joueurs.map(p => cliquer(p, "Simuler la reconnexion WoT")));

    phase = "deux présences sur le même créneau";
    const places = joueurs.map(p => p.locator(".grille article").first());
    for (const [i, p] of joueurs.entries()) {
      await p.locator(".coupe summary").click();
      await places[i].getByLabel("Mon compte").selectOption(i === 0 ? "Alpin" : "Aurore");
    }
    await paire("repondre", "partage", () => Promise.all(joueurs.map((p, i) =>
      agir(p, "Enregistrer ma présence", places[i]))), [200, 200]);
    await actualiser(guide);
    await guide.locator(".coupe summary").click();
    const premiere = guide.locator(".grille article").first();
    await premiere.getByText("2 présents", { exact: true }).waitFor();
    assert.deepEqual((await premiere.locator("small").allTextContents()).sort(),
      ["Alpin · Discord à lier", "Aurore · Discord à lier"]);

    phase = "demandes Discord indépendantes";
    await Promise.all(joueurs.map(p => cliquer(p, "Simuler la vérification Discord")));
    await paire("demander", "independant",
      () => Promise.all(joueurs.map(p => agir(p, "Demander la liaison Discord"))), [200, 200]);
    await actualiser(...decideurs);
    for (const p of decideurs) await bouton(p, "Discord (2)").click();

    phase = "révocation et reprise de la liaison";
    // Le banc natif révoque le canal après l’écriture SQL et avant COMMIT.
    // La répétition embarquée, à connexion unique, le révoque avant l’envoi.
    if (!controle) direction.revoquer();
    await paire("decider", "reprise", () => Promise.all(decideurs.map(p =>
      agir(p, "Valider la liaison", dossier(p, "Aurore")))), [200, 401], direction.revoquer);
    assert.equal(await agir(admin, "Actualiser"), 401);
    assert.equal(await admin.locator("main > *").count(), 0);
    await actualiser(guide, ...joueurs);
    await aurore.getByRole("heading", { name: "Discord lié" }).waitFor();
    await alpin.getByRole("heading", { name: "Liaison en attente" }).waitFor();
    assert.deepEqual(await guide.locator(".compteurs strong").allTextContents(), ["3", "3", "1"]);
    await dossier(guide, "Alpin").waitFor();
    assert.equal(erreurs, 0, "Erreur de script dans le navigateur");
  } catch {
    throw new Error("Échec du parcours multiconnexion · " + phase);
  } finally {
    await Promise.all(navigateurs.map(n => n.close()));
  }
}
