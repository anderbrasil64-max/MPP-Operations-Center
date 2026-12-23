import { test } from "node:test";
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import {
  preparerConstat,
  verifierAdhesion,
} from "../preproduction/wargaming/adhesion.ts";
import { dossierInscription } from "../preproduction/wargaming/inscription.mjs";
import { qualifierInscription } from "../preproduction/wargaming/qualification.mjs";

const numero = randomInt(10000000, 20000000);
const clan = randomInt(10000, 50000);
const date = Date.now();
function reponse(role = "personnel_officer", id = numero) {
  return {
    status: "ok",
    data: {
      [id]: { account_id: id, role, clan: { tag: "-MPP1", clan_id: clan } },
    },
  };
}
const obtenir = (role, quand = date) =>
  preparerConstat(numero, clan, quand, reponse(role), quand);

test("Inscription MPP – les onze grades viennent du serveur", async () => {
  for (
    const [i, role] of [
      "commander",
      "executive_officer",
      "personnel_officer",
      "combat_officer",
      "intelligence_officer",
      "quartermaster",
      "recruitment_officer",
      "junior_officer",
      "private",
      "recruit",
      "reservist",
    ].entries()
  ) {
    const constat = await obtenir(role);
    assert.equal(constat.rang, i + 1);
    assert.ok(!Object.hasOwn(constat, "numero"));
    assert.ok(await verifierAdhesion(constat, () => date)(numero));
  }
});
test("Inscription MPP – refus hors clan, mauvais identifiant, erreur API ou rôle inconnu", async () => {
  for (
    const changer of [(m) => {
      m.clan = null;
    }, (m) => {
      m.clan.tag = "AUTRE";
    }, (m) => {
      m.clan.clan_id++;
    }, (m) => {
      m.account_id++;
    }, (m) => {
      m.role = "admin";
    }, (m) => {
      m.role = "constructor";
    }]
  ) {
    const rep = reponse();
    changer(rep.data[numero]);
    assert.equal(await preparerConstat(numero, clan, date, rep, date), null);
  }
  for (
    const rep of [
      null,
      [],
      { status: "error", data: reponse().data },
      reponse("private", numero + 1),
    ]
  ) {
    assert.equal(await preparerConstat(numero, clan, date, rep, date), null);
  }
  assert.equal(await verifierAdhesion(null)(numero), false);
});
test("Inscription MPP – un relevé périmé, altéré ou destiné à un autre compte est refusé", async () => {
  const c = await obtenir();
  for (
    const x of [{ clan: clan + 1 }, { rang: 1 }, { date: date - 1 }, {
      sel: randomUUID(),
    }, { empreinte: "autre" }]
  ) {
    assert.equal(
      await verifierAdhesion({ ...c, ...x }, () => date)(numero),
      false,
    );
  }
  assert.equal(await verifierAdhesion(c, () => date)(numero + 1), false);
  assert.equal(await verifierAdhesion(c, () => date + 300000)(numero), false);
  assert.equal(await verifierAdhesion(c, () => date - 1)(numero), false);
  assert.equal(
    await preparerConstat(numero, clan, date, reponse(), date + 300000),
    null,
  );
});
test("Inscription MPP – double retour et expiration entre identité et dépôt", async () => {
  let t = date;
  const d = dossierInscription(await obtenir(), () => t);
  const jeu = randomUUID();
  await assert.rejects(d.adhesion.ouvrir(jeu), { status: 403 });
  assert.equal(await d.verifierMembre(numero + 1), false);
  const etats = await Promise.all([
    d.verifierMembre(numero),
    d.verifierMembre(numero),
  ]);
  assert.deepEqual(etats.sort(), [false, true]);
  assert.equal(await d.adhesion.ouvrir(jeu), 3);
  await assert.rejects(d.adhesion.deposer(randomUUID(), 3), { status: 403 });
  await assert.rejects(d.adhesion.deposer(jeu, 1), { status: 403 });
  t += 300000;
  await assert.rejects(d.adhesion.deposer(jeu, 3), { status: 403 });
  d.fermer();
  assert.equal(await d.verifierMembre(numero), false);
});

for (
  const [role, refus] of [["personnel_officer", false], ["reservist", false], [
    "private",
    true,
  ]]
) {
  test(
    "Inscription MPP – HTTP et PostgreSQL jetable · " + role +
      (refus ? " refusé" : " accepté"),
    { timeout: 120000 },
    async () => {
      const etapes = [];
      const resultat = await qualifierInscription(
        await obtenir(role, Date.now()),
        async (verifier, usage) => {
          etapes.push(usage);
          assert.equal(await verifier(numero + 1), false);
          assert.equal(await verifier(numero), true);
          assert.equal(await verifier(numero), false);
        },
        { refus },
      );
      assert.equal(resultat, refus ? "refuse" : "valide");
      assert.deepEqual(etapes, refus ? ["compte"] : ["compte", "reconnexion"]);
    },
  );
}
