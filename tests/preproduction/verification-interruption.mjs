import assert from "node:assert/strict";
import { demarrerPreproduction } from "./serveur.mjs";
import { avecCoupure } from "./interruption.mjs";
import { conserverBase } from "./verification-reprise.mjs";

const lire = { action: "lire" };
const interdit = { status: 403 };

async function verifierEtat(db, etat) {
  const { rows: [r] } = await db.query("select b.etat, a.revision::integer as revision, " +
    "not exists(select from mpp_essai.sessions where technique and not revoquee) as ferme " +
    "from mpp_continuite.banc b cross join mpp_essai.administration a");
  assert.equal(r.etat, etat);
  assert.ok(r.ferme);
  return r.revision;
}

async function uneSeuleFois(simultane, action) {
  const resultats = await simultane(() => Promise.allSettled([action(), action()]));
  assert.equal(resultats.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(resultats.find(r => r.status === "rejected")?.reason.status, 403);
}

// Le processus de remplacement n’a ni la trousse initiale ni les nouveaux
// moyens déjà enregistrés par le pilote. Son propre moyen ne vaut rien ici.
export async function sansProprietaire(db, interrompre = false) {
  const autre = await demarrerPreproduction(conserverBase(db), { reprise: true });
  try {
    await verifierEtat(db, "confirmation");
    await assert.rejects(autre.reprendreRecuperation(), interdit);
    await assert.rejects(autre.connecterProprietaire(), interdit);
    await assert.rejects(autre.utiliserReserve(), interdit);
    await assert.rejects(autre.signalerDoublePerte(), interdit);
    assert.equal((await autre.officier.envoyer(lire)).status, 200);
    await verifierEtat(db, "confirmation");
  } finally {
    if (!interrompre) await autre.fermer();
  }
}

export async function verifierInterruption(db, trousse, simultane = lancer => lancer(),
  remplacer = () => sansProprietaire(db)) {
  const base = conserverBase(db);
  const { fabrique, couper } = avecCoupure(base);
  const serveur = await demarrerPreproduction(fabrique, { reprise: true, trousse });
  let revision;
  let avant;
  try {
    const privee = await serveur.connecterProprietaire();
    avant = (await serveur.officier.envoyer(lire)).body;
    for (const acteur of [serveur.joueur, serveur.officier, serveur.coequipier, privee]) {
      for (const action of ["signalerDoublePerte", "utiliserReserve", "reprendreRecuperation"]) {
        assert.equal((await acteur.envoyer({ action })).status, 403);
      }
    }
    await serveur.signalerPerte();
    await serveur.signalerDoublePerte();
    assert.equal((await privee.envoyer(lire)).status, 401);
    await assert.rejects(serveur.signalerPerte(), interdit);
    await assert.rejects(serveur.recupererProprietaire(), interdit);
    await assert.rejects(serveur.reprendreRecuperation(), interdit);
    const depart = await verifierEtat(db, "double_perte");
    // Interrompre la réponse du gagnant aussitôt le premier COMMIT effectué.
    await uneSeuleFois(simultane, () => couper(serveur.utiliserReserve));
    revision = await verifierEtat(db, "confirmation");
    assert.equal(revision, depart + 1);
    await assert.rejects(serveur.connecterProprietaire(), interdit);
    await assert.rejects(serveur.utiliserReserve(), interdit);
    await assert.rejects(serveur.recupererProprietaire(), interdit);
    assert.deepEqual((await serveur.officier.envoyer(lire)).body, avant);
  } finally {
    await serveur.fermer();
  }

  await remplacer();
  assert.equal(await verifierEtat(db, "confirmation"), revision);
  const retour = await demarrerPreproduction(base, { reprise: true, trousse });
  try {
    await assert.rejects(retour.connecterProprietaire(), interdit);
    await retour.avancer(0, true);
    await assert.rejects(retour.reprendreRecuperation(), { status: 409 });
    await retour.avancer(0);
    await uneSeuleFois(simultane, retour.reprendreRecuperation);
    await assert.rejects(retour.reprendreRecuperation(), interdit);
    assert.equal(await verifierEtat(db, "actif"), revision);
    const privee = await retour.connecterProprietaire();
    assert.equal((await privee.envoyer(lire)).body.technique, true);
    const guide = (await retour.officier.envoyer(lire)).body;
    assert.deepEqual(guide.stats, avant.stats);
    assert.deepEqual(guide.competition, avant.competition);
  } finally {
    await retour.fermer();
  }
  assert.equal(await verifierEtat(db, "actif"), revision);
}
