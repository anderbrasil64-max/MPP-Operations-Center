// Scénarios partagés entre le PostgreSQL embarqué et le service 17 jetable.
import assert from "node:assert/strict";
import { demarrerPreproduction } from "./serveur.mjs";

const lire = { action: "lire" };
const interdit = { status: 403 };

export async function verifierRecuperation(essai, db, simultane = lancer => lancer()) {
  const { rows: [droits] } = await db.query(
    "select not has_schema_privilege('mpp_serveur_essai','mpp_continuite','USAGE') " +
    "and not has_table_privilege('mpp_serveur_essai','mpp_continuite.banc','SELECT,INSERT,UPDATE,DELETE') " +
    "and relrowsecurity and relforcerowsecurity as prive from pg_class " +
    "where oid='mpp_continuite.banc'::regclass");
  assert.equal(droits.prive, true);
  const compte = await essai.connecterProprietaire();
  const avant = (await essai.officier.envoyer(lire)).body;
  for (const acteur of [essai.joueur, essai.officier, essai.coequipier, compte]) {
    for (const action of ["signalerPerte", "recupererProprietaire", "connecterProprietaire"]) {
      assert.equal((await acteur.envoyer({ action })).status, 403);
    }
  }
  await assert.rejects(essai.recupererProprietaire(), interdit);
  assert.equal((await compte.envoyer(lire)).status, 200);
  await essai.signalerPerte();
  assert.equal((await compte.envoyer(lire)).status, 401);
  await assert.rejects(essai.connecterProprietaire(), interdit);
  await assert.rejects(essai.signalerPerte(), interdit);

  // Deux requêtes valides tentent de consommer le même secours préenregistré.
  const resultats = await simultane(() => Promise.allSettled([
    essai.recupererProprietaire(), essai.recupererProprietaire()
  ]));
  assert.equal(resultats.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(resultats.find(r => r.status === "rejected")?.reason.status, 403);
  await assert.rejects(essai.recupererProprietaire(), interdit);
  const { rows: [sessions] } = await db.query(
    "select count(*)=0 as ferme from mpp_essai.sessions where technique and not revoquee");
  assert.equal(sessions.ferme, true);
  const nouveau = await essai.connecterProprietaire();
  assert.equal((await nouveau.envoyer(lire)).body.technique, true);
  assert.equal((await compte.envoyer(lire)).status, 401);
  assert.deepEqual((await essai.officier.envoyer(lire)).body, avant);
  await nouveau.revoquer();
}

// Pendant ces essais, le propriétaire de la base la conserve à travers
// plusieurs serveurs HTTP successifs. Chaque registre repart sans cache.
export function conserverBase(db) {
  return async () => ({ db: {
    parallele: db.parallele,
    transaction: (fn, role) => db.transaction(fn, role),
    close: async () => {}
  } });
}

async function verifierEtat(db, pause, privees, joueurs) {
  const { rows: [etat] } = await db.query(
    "select (select pause from mpp_essai.horloge) as pause, " +
    "count(*) filter (where technique)::int as privees, " +
    "count(*) filter (where not technique)::int as joueurs " +
    "from mpp_essai.sessions where not revoquee");
  assert.deepEqual(etat, { pause, privees, joueurs });
}

// Le processus de remplacement ne possède aucun moyen du propriétaire.
export async function remplacerServeur(db, interrompre = false) {
  const fabrique = conserverBase(db);
  await assert.rejects(demarrerPreproduction(fabrique, { reprise: true }), { status: 409 });
  await verifierEtat(db, true, 1, 1);
  const autre = await demarrerPreproduction(fabrique, { reprise: true, leverPause: true });
  try {
    await verifierEtat(db, false, 0, 1);
    await assert.rejects(autre.connecterProprietaire(), interdit);
    await assert.rejects(autre.signalerPerte(), interdit);
    await assert.rejects(autre.recupererProprietaire(), interdit);
    assert.equal((await autre.officier.envoyer(lire)).status, 200);
    await autre.avancer(0, true);
    await autre.officier.revoquer();
    assert.equal((await autre.officier.envoyer(lire)).status, 401);
    await verifierEtat(db, true, 0, 1);
  } finally {
    // Le processus jetable peut s’arrêter ici sans exécuter le nettoyage.
    if (!interrompre) await autre.fermer();
  }
}

export async function verifierRedemarrage(db, trousse, remplacer = () => remplacerServeur(db)) {
  const fabrique = conserverBase(db);
  const initial = await demarrerPreproduction(fabrique, { reprise: true, trousse });
  let avant;
  try {
    const privee = await initial.connecterProprietaire();
    avant = (await initial.officier.envoyer(lire)).body;
    await initial.avancer(0, true);
    await privee.revoquer();
    assert.equal((await privee.envoyer(lire)).status, 401);
  } finally {
    await initial.fermer();
  }
  await verifierEtat(db, true, 1, 1);
  await remplacer();
  await verifierEtat(db, true, 0, 1);
  const final = await demarrerPreproduction(fabrique, { reprise: true, leverPause: true, trousse });
  try {
    await verifierEtat(db, false, 0, 1);
    const guide = (await final.officier.envoyer(lire)).body;
    assert.deepEqual(guide.stats, avant.stats);
    assert.deepEqual(guide.competition, avant.competition);
    const privee = await final.connecterProprietaire();
    assert.equal((await privee.envoyer(lire)).body.technique, true);
    for (const joueur of [final.joueur, final.coequipier]) {
      const rep = await joueur.envoyer(lire);
      assert.equal(rep.body.reconnexion, true);
      const nouvelle = await joueur.envoyer({ action: "reconnexion" });
      assert.equal(nouvelle.status, 200);
      assert.equal(nouvelle.body.technique, undefined);
    }
  } finally {
    await final.fermer();
  }
  await verifierEtat(db, false, 0, 0);
}
