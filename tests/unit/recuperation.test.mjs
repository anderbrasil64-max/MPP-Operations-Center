import test from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { baseIntegree, empreintes, fichier } from "../preproduction/base.mjs";
import { recuperation, verifierConnexion } from "../preproduction/continuite.mjs";
import { identitesSimulees, trousseSimulee } from "../preproduction/identites.mjs";
import { demarrerPreproduction } from "../preproduction/serveur.mjs";
import { conserverBase, verifierRecuperation, verifierRedemarrage } from "../preproduction/verification-reprise.mjs";

const lire = { action: "lire" };
const interdit = { status: 403 };

test("Récupération · aucune élévation HTTP et une seule consommation pour deux demandes", async t => {
  const base = await baseIntegree();
  const essai = await demarrerPreproduction(async () => base);
  t.after(() => essai.fermer());
  await verifierRecuperation(essai, base.db);
});

test("Récupération · perte, secours, nouveau facteur et remplacement du secours sont contrôlés séparément", async t => {
  let refus;
  let ancien;
  const essai = await demarrerPreproduction(undefined, {
    simuler({ service, usage, confirmer }) {
      if (refus === service) return confirmer("autre");
      if (usage === "recuperation" && service === "secours") {
        if (refus === "rejouer") return ancien;
        ancien = confirmer();
        return ancien;
      }
      return confirmer();
    }
  });
  t.after(() => essai.fermer());
  const admin = await essai.connecterProprietaire();
  refus = "proprietaire";
  await assert.rejects(essai.signalerPerte(), interdit);
  assert.equal((await admin.envoyer(lire)).status, 200);
  refus = "confirmation";
  await essai.signalerPerte();
  for (refus of ["proprietaire", "secours", "nouveau-facteur", "nouveau-secours", "rejouer"]) {
    await assert.rejects(essai.recupererProprietaire(), interdit);
    await assert.rejects(essai.connecterProprietaire(), interdit);
    assert.equal((await admin.envoyer(lire)).status, 401);
  }
  refus = "confirmation";
  await essai.recupererProprietaire();
  await assert.rejects(essai.connecterProprietaire(), interdit);
  refus = null;
  const privee = await essai.connecterProprietaire();
  assert.equal((await privee.envoyer(lire)).body.technique, true);
});

test("Récupération · facteurs périmés et confirmations d’une autre opération sont refusés", () => {
  let temps = 0;
  let preuve;
  const identites = identitesSimulees({
    maintenant: () => temps,
    simuler({ service, usage, confirmer }) {
      if (service !== "proprietaire") return confirmer();
      if (usage === "connexion") return preuve;
      preuve = confirmer();
      return preuve;
    }
  });
  const tentative = identites.preparerRecuperation();
  temps += 60000;
  assert.throws(tentative.verifier, interdit);
  const perte = identites.preparerPerte();
  assert.throws(identites.preparerProprietaire(), interdit);
  assert.throws(perte, interdit);
});

test("Récupération · les anciens moyens ne reviennent pas lors d’une seconde perte", async t => {
  const trousse = trousseSimulee();
  const ancien = identitesSimulees({ trousse });
  const base = await baseIntegree();
  const essai = await demarrerPreproduction(async () => base, { trousse });
  t.after(() => essai.fermer());
  const execution = fn => base.db.transaction(fn);
  const tentative = ancien.preparerProprietaire();
  await essai.signalerPerte();
  await essai.recupererProprietaire();
  await assert.rejects(execution(tx => verifierConnexion(tx, tentative)), interdit);
  await assert.rejects(execution(tx => verifierConnexion(tx, ancien.preparerProprietaire())), interdit);
  await essai.signalerPerte();
  await assert.rejects(recuperation(execution, ancien).recupererProprietaire(), interdit);
  await assert.rejects(essai.connecterProprietaire(), interdit);
  await essai.recupererProprietaire();
  const actif = await essai.connecterProprietaire();
  assert.equal((await actif.envoyer(lire)).status, 200);
});

test("Récupération · une transaction annulée ne consomme pas le secours et ne crée aucune session", async t => {
  let interruption = false;
  const { db, retirer } = await baseIntegree();
  const service = {
    transaction: fn => db.transaction(async tx => {
      const rep = await fn(tx);
      if (interruption) throw new Error("Arrêt simulé");
      return rep;
    }),
    close: () => db.close()
  };
  const essai = await demarrerPreproduction(async () => ({ db: service, retirer }));
  t.after(() => essai.fermer());
  const admin = await essai.connecterProprietaire();
  interruption = true;
  await assert.rejects(essai.signalerPerte(), /Arrêt simulé/);
  interruption = false;
  assert.equal((await admin.envoyer(lire)).status, 200);
  await essai.signalerPerte();
  interruption = true;
  await assert.rejects(essai.recupererProprietaire(), /Arrêt simulé/);
  interruption = false;
  await assert.rejects(essai.connecterProprietaire(), interdit);
  await essai.avancer(0, true);
  await assert.rejects(essai.recupererProprietaire(), { status: 409 });
  await essai.avancer(0);
  await essai.recupererProprietaire();
  assert.equal((await admin.envoyer(lire)).status, 401);
  const { rows } = await db.query("select bool_and(revoquee) as fin from mpp_essai.sessions where technique");
  assert.equal(rows[0].fin, true);
});

test("Reprise · redémarrage du moteur en mémoire, pause et refus de réinscription du propriétaire", async () => {
  const { db } = await baseIntegree();
  const trousse = trousseSimulee();
  const avant = await empreintes(db);
  let loadDataDir;
  let database;
  try {
    const essai = await demarrerPreproduction(conserverBase(db), { trousse });
    try {
      await essai.synchroniser(9);
      for (const joueur of [essai.joueur, essai.coequipier]) {
        assert.equal((await joueur.envoyer({ action: "wot" })).status, 200);
        assert.equal((await joueur.envoyer({ action: "inscrire" })).status, 200);
      }
      const dossiers = (await essai.officier.envoyer(lire)).body.demandes;
      assert.equal(dossiers.length, 2);
      for (const { id, wot } of dossiers) {
        const rep = await essai.officier.envoyer({ action: "valider", id, grade: wot, strateur: false });
        assert.equal(rep.status, 200);
      }
      await essai.signalerPerte();
      await essai.recupererProprietaire();
      const canal = await essai.connecterProprietaire();
      await essai.avancer(0, true);
      await canal.revoquer();
    } finally {
      await essai.fermer();
    }
    database = (await db.query("select current_database() as nom")).rows[0].nom;
    loadDataDir = await db.dumpDataDir("none");
  } finally {
    await db.close();
  }

  // Image des seules fixtures, transmise en mémoire sans écrire de fichier.
  const relance = await PGlite.create({ database, loadDataDir, extensions: { pgcrypto } });
  try {
    const fabrique = conserverBase(relance);
    await assert.rejects(demarrerPreproduction(fabrique), { status: 409 });
    await assert.rejects(demarrerPreproduction(fabrique, { reprise: true }), { status: 409 });
    const essai = await demarrerPreproduction(fabrique, { reprise: true, leverPause: true, trousse });
    try {
      const { rows } = await relance.query(
        "select bool_and(revoquee) as fin from mpp_essai.sessions where technique");
      assert.equal(rows[0].fin, true);
      assert.equal((await essai.joueur.envoyer(lire)).body.reconnexion, true);
      assert.equal((await essai.joueur.envoyer({ action: "reconnexion" })).body.joueur.grade, 9);
      assert.deepEqual((await essai.officier.envoyer(lire)).body.stats, [3, 3, 0]);
    } finally {
      await essai.fermer();
    }
    await verifierRedemarrage(relance, trousse);
    // Perte simulée de la seule ligne d’ancrage dans la copie en mémoire.
    await relance.query("delete from mpp_continuite.banc");
    await assert.rejects(demarrerPreproduction(fabrique), { status: 409 });
    await assert.rejects(demarrerPreproduction(fabrique, { reprise: true, trousse }), interdit);
    assert.equal((await relance.query("select * from mpp_continuite.banc")).rows.length, 0);
    await fichier(relance, "tests/preproduction/retrait.sql");
    assert.ok(isDeepStrictEqual(avant, await empreintes(relance)));
  } finally {
    await relance.close();
  }
});
