import test from "node:test";
import assert from "node:assert/strict";
import { baseIntegree } from "../preproduction/base.mjs";
import { recuperation } from "../preproduction/continuite.mjs";
import { identitesSimulees, trousseSimulee } from "../preproduction/identites.mjs";
import { avecCoupure } from "../preproduction/interruption.mjs";
import { demarrerPreproduction } from "../preproduction/serveur.mjs";
import { verifierInterruption } from "../preproduction/verification-interruption.mjs";
import { conserverBase } from "../preproduction/verification-reprise.mjs";

const interdit = { status: 403 };
const lire = { action: "lire" };

async function banc(t, { reserve = true, simuler } = {}) {
  const { db, retirer } = await baseIntegree();
  const trousse = trousseSimulee({ reserve });
  const { fabrique, couper } = avecCoupure(conserverBase(db));
  let courant;
  const ouvrir = async (reprise = false) => {
    await courant?.fermer();
    courant = undefined;
    courant = await demarrerPreproduction(fabrique, { trousse, simuler, reprise });
    return courant;
  };
  t.after(async () => {
    try {
      await courant?.fermer();
      await retirer();
    } finally {
      await db.close();
    }
  });
  const etat = async () => (await db.query("select etat from mpp_continuite.banc")).rows[0].etat;
  return { db, trousse, couper, etat, essai: await ouvrir(), relancer: () => ouvrir(true) };
}

test("Coupure · une seule réserve, puis une seule reprise et une connexion distincte", async () => {
  const { db, retirer } = await baseIntegree();
  try {
    const trousse = trousseSimulee({ reserve: true });
    const initial = await demarrerPreproduction(conserverBase(db), { trousse });
    await initial.fermer();
    await verifierInterruption(db, trousse);
    await retirer();
  } finally {
    await db.close();
  }
});

test("Coupure · sans réserve préalable la double perte reste fermée après redémarrage", async t => {
  const { essai, relancer, etat } = await banc(t, { reserve: false });
  const privee = await essai.connecterProprietaire();
  await essai.signalerDoublePerte();
  assert.equal((await privee.envoyer(lire)).status, 401);
  const suivant = await relancer();
  for (const action of ["utiliserReserve", "signalerPerte", "recupererProprietaire",
    "reprendreRecuperation", "connecterProprietaire"]) {
    await assert.rejects(suivant[action](), interdit);
  }
  assert.equal(await etat(), "double_perte");
  assert.equal((await suivant.officier.envoyer(lire)).status, 200);
});

test("Coupure · annulation avant le premier commit, aucun remplacement prématuré", async t => {
  const { essai, relancer, couper, etat } = await banc(t);
  await essai.signalerDoublePerte();
  await couper(essai.utiliserReserve, { avant: true });
  assert.equal(await etat(), "double_perte");
  const suite = await relancer();
  await assert.rejects(suite.reprendreRecuperation(), interdit);
  await assert.rejects(suite.connecterProprietaire(), interdit);
  await suite.utiliserReserve();
  assert.equal((await (await suite.connecterProprietaire()).envoyer(lire)).status, 200);
});

test("Coupure · perte simple après le premier commit, ancien secours inutilisable", async t => {
  const { essai, relancer, couper, etat } = await banc(t, { reserve: false });
  await essai.signalerPerte();
  await couper(essai.recupererProprietaire);
  const suite = await relancer();
  assert.equal(await etat(), "confirmation");
  await assert.rejects(suite.recupererProprietaire(), interdit);
  await assert.rejects(suite.connecterProprietaire(), interdit);
  await assert.rejects(suite.signalerDoublePerte(), interdit);
  await suite.reprendreRecuperation();
  await assert.rejects(suite.reprendreRecuperation(), interdit);
  assert.equal((await (await suite.connecterProprietaire()).envoyer(lire)).body.technique, true);
});

test("Coupure · échec du second commit après adoption, seules les nouvelles preuves fonctionnent", async t => {
  const { essai, couper, relancer, etat } = await banc(t);
  await essai.signalerDoublePerte();
  await couper(essai.utiliserReserve, { numero: 2, avant: true });
  assert.equal(await etat(), "confirmation");
  await assert.rejects(essai.connecterProprietaire(), interdit);
  const suite = await relancer();
  await assert.rejects(suite.utiliserReserve(), interdit);
  await suite.reprendreRecuperation();
  assert.equal(await etat(), "actif");
  assert.equal((await (await suite.connecterProprietaire()).envoyer(lire)).status, 200);
});

test("Coupure · réponse finale perdue, aucun rejeu ni connexion automatique", async t => {
  const { db, essai, couper, relancer, etat } = await banc(t);
  await essai.signalerDoublePerte();
  await couper(essai.utiliserReserve, { numero: 2 });
  assert.equal(await etat(), "actif");
  const suite = await relancer();
  await assert.rejects(suite.utiliserReserve(), interdit);
  await assert.rejects(suite.reprendreRecuperation(), interdit);
  const resultat = await db.query("select count(*)=0 as ferme from mpp_essai.sessions where technique and not revoquee");
  assert.ok(resultat.rows[0].ferme);
  assert.equal((await (await suite.connecterProprietaire()).envoyer(lire)).body.technique, true);
});

test("Coupure · contrôle indépendant des preuves et refus de la réserve du cycle précédent", async t => {
  let refuser;
  const { db, trousse, essai, couper, etat } = await banc(t, {
    simuler: ({ service, confirmer }) => service === refuser ? null : confirmer()
  });
  const ancien = identitesSimulees({ trousse });
  const perime = recuperation(fn => db.transaction(fn), ancien);
  refuser = "proprietaire";
  await assert.rejects(essai.signalerDoublePerte(), interdit);
  refuser = null;
  await essai.signalerDoublePerte();
  const remplacements = ["proprietaire", "nouveau-facteur", "nouveau-secours", "nouvelle-reserve"];
  for (refuser of [...remplacements, "reserve"]) {
    await assert.rejects(essai.utiliserReserve(), interdit);
    assert.equal(await etat(), "double_perte");
  }
  refuser = "secours";
  await couper(essai.utiliserReserve);
  for (refuser of remplacements) {
    await assert.rejects(essai.reprendreRecuperation(), interdit);
    assert.equal(await etat(), "confirmation");
  }
  refuser = null;
  await essai.reprendreRecuperation();
  await essai.signalerDoublePerte();
  await assert.rejects(perime.utiliserReserve(), interdit);
  assert.equal(await etat(), "double_perte");
  await essai.utiliserReserve();
  assert.equal(await etat(), "actif");
});

test("Coupure · reprise avec preuves expirées ou rejouées refusée", () => {
  let heure = 0;
  let preuve;
  const identites = identitesSimulees({
    maintenant: () => heure,
    simuler({ service, confirmer }) {
      if (service !== "proprietaire") return confirmer();
      preuve ??= confirmer();
      return preuve;
    }
  });
  const debut = identites.preparerReprise();
  heure = 60000;
  assert.throws(debut.verifier, interdit);
  assert.throws(debut.adopter, interdit);
  assert.throws(identites.preparerReprise().verifier, interdit);
});
