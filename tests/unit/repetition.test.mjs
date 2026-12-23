import test from "node:test";
import assert from "node:assert/strict";
import { creerRegistre } from "../parcours/registre.mjs";
import { baseIntegree } from "../preproduction/base.mjs";
import { avecCoupure } from "../preproduction/interruption.mjs";
import { verifierRepetition } from "../preproduction/repetition.mjs";
import { demarrerPreproduction } from "../preproduction/serveur.mjs";
import { conserverBase } from "../preproduction/verification-reprise.mjs";

const interdit = { status: 403 };
const lire = { action: "lire" };

async function banc(t) {
  const { db, retirer } = await baseIntegree();
  t.after(async () => {
    try { await retirer(); } finally { await db.close(); }
  });
  return { db, base: conserverBase(db) };
}

test("six membres de zéro au bilan, deux principaux, pause et reprise des présences", async t => {
  const { db } = await banc(t);
  await verifierRepetition(db);
});

test("démarrage vide, aucun officier implicite ni commande de pilotage sur les canaux HTTP", async t => {
  await assert.rejects(creerRegistre({ repetition: true }), interdit);
  const { db, base } = await banc(t);
  await assert.rejects(demarrerPreproduction(base, { repetition: "false" }), interdit);
  const serveur = await demarrerPreproduction(base, { repetition: true });
  try {
    assert.equal(serveur.officier, undefined);
    assert.equal(serveur.clan.length, 6);
    await assert.rejects(serveur.creerCoupe(2), interdit);
    await assert.rejects(serveur.creerCoupe(6), { status: 400 });
    const vide = await db.query("select not exists(select from mpp_essai.profils) " +
      "and not exists(select from mpp_essai.sessions) and not exists(select from mpp_essai.competitions) " +
      "and (select count(*)=1 from mpp_essai.administration where active) as conforme");
    assert.ok(vide.rows[0].conforme);
    const admin = await serveur.connecterProprietaire();
    for (const canal of [admin, ...serveur.clan]) {
      for (const action of ["creerCoupe", "repetition", "leverPause"]) {
        assert.equal((await canal.envoyer({ action })).status, 403);
      }
    }
    await assert.rejects(demarrerPreproduction(base, { repetition: true }), { status: 409 });
    await assert.rejects(demarrerPreproduction(base, { reprise: true }), interdit);
    assert.deepEqual((await admin.envoyer(lire)).body.stats, [0, 0, 0]);
  } finally { await serveur.fermer(); }

  // Un nouveau pilote sans la trousse d’origine ne peut devenir propriétaire.
  const retour = await demarrerPreproduction(base, { repetition: true, reprise: true });
  try {
    await assert.rejects(retour.connecterProprietaire(), interdit);
    assert.equal((await retour.clan[2].envoyer({ action: "reconnexion" })).status, 403);
    assert.ok((await db.query("select not exists(select from mpp_essai.sessions where not revoquee) as ferme")).rows[0].ferme);
  } finally { await retour.fermer(); }
});

test("refus du changement de mode sans invalider la démonstration classique", async t => {
  const { base } = await banc(t);
  const classique = await demarrerPreproduction(base);
  try {
    assert.equal(classique.clan, undefined);
    assert.equal(classique.creerCoupe, undefined);
    const avant = (await classique.officier.envoyer(lire)).body;
    assert.deepEqual(avant.stats, [1, 1, 0]);
    await assert.rejects(demarrerPreproduction(base, { repetition: true, reprise: true }), interdit);
    assert.deepEqual((await classique.officier.envoyer(lire)).body, avant);
  } finally { await classique.fermer(); }
});

test("la coupe est créée une seule fois après validation, y compris après un rollback", async t => {
  const { db, base } = await banc(t);
  const { fabrique, couper } = avecCoupure(base);
  const serveur = await demarrerPreproduction(fabrique, { repetition: true });
  const guide = serveur.clan[2];
  try {
    const admin = await serveur.connecterProprietaire();
    for (const action of ["wot", "inscrire"]) assert.equal((await guide.envoyer({ action })).status, 200);
    await assert.rejects(serveur.creerCoupe(2), interdit);
    const { id } = (await admin.envoyer(lire)).body.demandes[0];
    assert.equal((await admin.envoyer({ action: "valider", id, grade: 3, strateur: false })).status, 200);
    assert.equal((await guide.envoyer({ action: "reconnexion" })).status, 200);
    await couper(() => serveur.creerCoupe(2), { avant: true });
    assert.equal((await guide.envoyer(lire)).body.competition, undefined);
    assert.ok((await db.query("select coupe is null and not exists(select from mpp_essai.competitions) " +
      "as annulation from mpp_continuite.banc")).rows[0].annulation);
    await serveur.creerCoupe(2);
    await assert.rejects(serveur.creerCoupe(2), { status: 409 });
    assert.equal((await guide.envoyer(lire)).body.competition.places.length, 4);
    assert.ok((await db.query("select count(*)=1 as unique_coupe from mpp_essai.competitions")).rows[0].unique_coupe);
  } finally { await serveur.fermer(); }
});
