// Scénario commun à PostgreSQL et au moteur embarqué. Aucun paramètre
// d’identité ou de récupération n’est accepté depuis un onglet.
import assert from "node:assert/strict";
import { demarrerPreproduction } from "../preproduction/serveur.mjs";
import { verifierRepetition } from "../preproduction/repetition.mjs";
import { trousseSimulee } from "../preproduction/identites.mjs";
import { conserverBase } from "../preproduction/verification-reprise.mjs";
import { avecCoupure } from "../preproduction/interruption.mjs";
import { pilotePrive } from "./preuves.mjs";

const lire = { action: "lire" };
const interdit = { status: 403 };

async function verifierRole(db) {
  const role = sql => db.transaction(async tx => {
    await tx.exec("set local role mpp_serveur_essai");
    await tx.query(sql);
  });
  for (const sql of [
    "select 1 from mpp_socle.proprietaire",
    "select 1 from mpp_socle.continuite",
    "select 1 from mpp_socle.defis",
    "select 1 from mpp_socle.accords",
    "select 1 from mpp_socle.remises",
    "select * from mpp_socle.prelever_mp()",
    "select mpp_socle.arbitrer_mp(gen_random_uuid(),'confirmation',2,true)",
    "select mpp_socle.acquitter_mp(gen_random_uuid(),'recu')",
    "select 1 from mpp_continuite.banc",
    "select mpp_maintenance.piloter('ouvrir')",
    "update mpp_essai.administration set active=false",
    "insert into mpp_essai.sessions(empreinte,technique,revision,expire_a) " +
      "select sha256(uuid_send(gen_random_uuid())),true,revision,clock_timestamp() from mpp_essai.administration"
  ]) await assert.rejects(() => role(sql), e => e.code === "42501");
}

async function verifierEtat(db, etat) {
  const { rows: [bilan] } = await db.query(`select
    (select count(*)=1 and bool_and(etat=$1) from mpp_socle.continuite)
    and not exists(select from mpp_continuite.banc)
    and not exists(select from mpp_essai.sessions where technique and not revoquee)
    and not exists(select from mpp_socle.defis where consomme_par is null)
    and (select membres=6 and presences=5 and lies=6 from mpp_essai.statistiques) as ok`, [etat]);
  assert.ok(bilan.ok, "État privé incorrect");
}

async function reprise(db, socle, trousse) {
  const base = conserverBase(db);
  const options = { socle, trousse, repetition: true, reprise: true };
  await assert.rejects(demarrerPreproduction(base, { ...options, socle: pilotePrive() }), interdit);
  const autre = await demarrerPreproduction(base, { ...options, trousse: trousseSimulee({ reserve: true }) });
  try {
    await assert.rejects(autre.connecterProprietaire(), interdit);
    await assert.rejects(autre.signalerDoublePerte(), interdit);
    await assert.rejects(autre.reprendreRecuperation(), interdit);
    await verifierEtat(db, "actif");
  } finally { await autre.fermer(); }

  const { fabrique, couper } = avecCoupure(base);
  const essai = await demarrerPreproduction(fabrique, options);
  try {
    const prive = await essai.connecterProprietaire();
    const officier = essai.clan[2];
    const joueur = await officier.envoyer({ action: "reconnexion" });
    assert.equal(joueur.body.joueur.grade, 3);
    assert.equal(joueur.body.technique, undefined);
    for (const action of ["connecterProprietaire", "signalerPerte", "utiliserReserve", "reprendreRecuperation"]) {
      assert.equal((await officier.envoyer({ action })).status, 403);
    }
    await essai.signalerPerte();
    await verifierEtat(db, "perte");
    assert.equal((await prive.envoyer(lire)).status, 401);
    assert.equal((await officier.envoyer(lire)).status, 200);
    await assert.rejects(essai.connecterProprietaire(), interdit);
    await couper(essai.recupererProprietaire, { numero: 2, avant: true });
    await verifierEtat(db, "confirmation");
    await assert.rejects(essai.connecterProprietaire(), interdit);
    await assert.rejects(essai.recupererProprietaire(), interdit);
  } finally { await essai.fermer(); }

  const retour = await demarrerPreproduction(base, options);
  try {
    await retour.reprendreRecuperation();
    await verifierEtat(db, "actif");
    await assert.rejects(retour.reprendreRecuperation(), interdit);
    const prive = await retour.connecterProprietaire();
    assert.equal((await prive.envoyer(lire)).body.technique, true);
    const profil = (await retour.clan[2].envoyer(lire)).body;
    assert.equal(profil.reconnexion, true);
    assert.equal(profil.technique, undefined);
    const { rows: [controle] } = await db.query(`select count(*)=1 and bool_and(
      technique and profil is null and exists(select from mpp_socle.defis d
        where d.session_emise=s.empreinte and d.consomme_par is not null)) as ok
      from mpp_essai.sessions s where not revoquee`);
    assert.ok(controle.ok);
  } finally { await retour.fermer(); }
  await verifierEtat(db, "actif");
}

export async function verifierDirectionHttp(db, charger, trousse, options = {}) {
  const socle = pilotePrive();
  await charger("tests/socle/06_remises.sql");
  await charger("tests/preproduction/acces.sql");
  try {
    await verifierRole(db);
    await verifierRepetition(db, { ...options, socle, trousse });
    await verifierEtat(db, "actif");
    await reprise(db, socle, trousse);
  } finally {
    await charger("tests/preproduction/retrait.sql");
  }
  const { rows: [controle] } = await db.query("select to_regrole('mpp_serveur_essai') is null as retire");
  assert.ok(controle.retire);
}
