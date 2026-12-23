import test from "node:test";
import assert from "node:assert/strict";
import { dureeProprietaire, identitesSimulees } from "../preproduction/identites.mjs";
import { baseIntegree } from "../preproduction/base.mjs";
import { demarrerPreproduction } from "../preproduction/serveur.mjs";
import { verifierProprietaire } from "../preproduction/proprietaire.mjs";

const lire = { action: "lire" };
const verifierRefus = { status: 403 };

test("Propriétaire · deux confirmations distinctes et récentes, consommées une seule fois", () => {
  let temps = 0;
  let mode;
  let premier;
  const controles = [];
  const identites = identitesSimulees({
    maintenant: () => temps,
    simuler({ service, confirmer }) {
      controles.push(service);
      if (service === "proprietaire") {
        if (mode === "autre") return confirmer("autre");
        premier = confirmer();
        return premier;
      }
      if (mode === "absent") return null;
      if (mode === "copie") return premier;
      if (mode === "imitation") return Object.freeze({});
      return confirmer();
    }
  });
  const valider = identites.preparerProprietaire();
  assert.deepEqual(controles, ["proprietaire", "confirmation"]);
  temps = 59999;
  valider();
  assert.throws(valider, verifierRefus);
  const perimee = identites.preparerProprietaire();
  temps += 60000;
  assert.throws(perimee, verifierRefus);
  for (mode of ["autre", "absent", "copie", "imitation"]) {
    assert.throws(identites.preparerProprietaire(), verifierRefus);
  }
  assert.throws(() => identites.joueur("proprietaire", "Guide"), verifierRefus);
});

test("Fournisseurs · aucune preuve réutilisable entre joueurs, services ou tentatives", () => {
  let precedent;
  const identites = identitesSimulees({ simuler: ({ confirmer }) => precedent ??= confirmer() });
  identites.joueur("compte", "Alpin");
  for (const nom of ["Alpin", "Aurore"]) {
    assert.throws(() => identites.joueur("compte", nom), verifierRefus);
    assert.throws(() => identites.joueur("discord", nom), verifierRefus);
  }
  assert.throws(identites.preparerProprietaire(), verifierRefus);
  const autre = identitesSimulees({ simuler: () => precedent });
  assert.throws(autre.preparerProprietaire(), verifierRefus);
});

test("Propriétaire · compte unique, présence personnelle du seul officier et révocation SQL", async t => {
  const base = await baseIntegree();
  const essai = await demarrerPreproduction(async () => base);
  t.after(() => essai.fermer());
  assert.equal(essai.administration, undefined);
  await verifierProprietaire(essai, base.db);
});

test("Propriétaire · refus de la deuxième confirmation sans session créée ni perte du canal légitime", async t => {
  let autorise = false;
  const base = await baseIntegree();
  const essai = await demarrerPreproduction(async () => base, {
    simuler: ({ service, confirmer }) => service === "confirmation" && !autorise ? null : confirmer()
  });
  t.after(() => essai.fermer());
  const total = async () => (await base.db.query(
    "select count(*)::int as n from mpp_essai.sessions where technique")).rows[0].n;
  const avant = await total();
  await assert.rejects(essai.connecterProprietaire(), verifierRefus);
  assert.equal(await total(), avant);
  autorise = true;
  const admin = await essai.connecterProprietaire();
  autorise = false;
  await assert.rejects(essai.connecterProprietaire(), verifierRefus);
  assert.equal(await total(), avant + 1);
  assert.equal((await admin.envoyer(lire)).status, 200);
  assert.equal((await admin.envoyer({ action: "deconnexion", role: "chef" })).status, 400);
  assert.equal((await admin.envoyer(lire)).status, 200);
  for (const canal of [essai.joueur, essai.officier, essai.coequipier]) {
    assert.equal((await canal.envoyer({ ...lire, technique: true })).status, 400);
    assert.equal((await canal.envoyer({ action: "connecterProprietaire" })).status, 403);
    assert.equal((await canal.envoyer(lire)).body.technique, undefined);
  }
  assert.equal((await admin.envoyer(lire)).body.technique, true);
});

test("Session privée · expiration fixe même en pause, sans prolongation ni effet sur Guide", async t => {
  let temps = 100;
  const base = await baseIntegree();
  const essai = await demarrerPreproduction(async () => base, { maintenant: () => temps });
  t.after(() => essai.fermer());
  const admin = await essai.connecterProprietaire();
  assert.equal((await admin.envoyer(lire)).body.restant, dureeProprietaire);
  await essai.avancer(0, true);
  temps += dureeProprietaire - 1;
  assert.equal((await admin.envoyer(lire)).body.restant, 1);
  temps++;
  assert.equal((await admin.envoyer(lire)).status, 401);
  await admin.revoquer();
  const cloture = async () => (await base.db.query(
    "select bool_and(revoquee) as fin from mpp_essai.sessions where technique")).rows[0].fin;
  assert.equal(await cloture(), false);
  await assert.rejects(essai.connecterProprietaire(), { status: 409 });
  await essai.avancer(24, true);
  assert.equal(await cloture(), false);
  assert.equal((await admin.envoyer(lire)).status, 401);
  await essai.avancer(0);
  assert.equal(await cloture(), true);
  assert.equal((await essai.officier.envoyer(lire)).status, 200);
  assert.equal((await admin.envoyer(lire)).status, 401);
  const autre = await essai.connecterProprietaire();
  assert.equal((await autre.envoyer(lire)).body.restant, dureeProprietaire);
  assert.equal((await admin.envoyer(lire)).status, 401);
});

test("WoT et Discord · mauvaise identité refusée, preuve indépendante du grade et de la liaison", async t => {
  let refuser = "compte";
  const vus = [];
  const essai = await demarrerPreproduction(undefined, {
    simuler({ service, usage, confirmer }) {
      vus.push([service, usage]);
      return usage === refuser ? confirmer("autre") : confirmer();
    }
  });
  t.after(() => essai.fermer());
  const envoyer = action => essai.joueur.envoyer({ action });
  assert.equal((await envoyer("wot")).status, 403);
  assert.equal((await envoyer("inscrire")).status, 409);
  refuser = "reconnexion";
  assert.equal((await envoyer("wot")).status, 200);
  assert.equal((await envoyer("inscrire")).body.joueur.grade, 11);
  const [demande] = (await essai.officier.envoyer(lire)).body.demandes;
  const accord = await essai.officier.envoyer({ action: "valider", id: demande.id, grade: 4, strateur: false });
  assert.equal(accord.status, 200);
  assert.equal((await envoyer("reconnexion")).status, 403);
  assert.equal((await envoyer("lire")).body.reconnexion, true);
  refuser = "discord";
  assert.equal((await envoyer("reconnexion")).body.joueur.grade, 4);
  assert.equal((await envoyer("verifier")).status, 403);
  assert.equal((await envoyer("lier")).status, 409);
  assert.equal((await essai.officier.envoyer(lire)).body.demandes.length, 0);
  refuser = "secondaire";
  assert.equal((await envoyer("secondaire")).status, 403);
  assert.equal((await envoyer("verifier")).status, 200);
  assert.equal((await envoyer("lier")).body.joueur.discord, "attente");
  assert.deepEqual((await essai.officier.envoyer(lire)).body.stats, [2, 2, 0]);
  assert.deepEqual(vus.map(([source, usage]) => source + "/" + usage), [
    "wargaming/compte", "wargaming/compte", "wargaming/reconnexion", "wargaming/reconnexion",
    "discord/discord", "wargaming/secondaire", "discord/discord"
  ]);
});

test("Fermeture du serveur · aucune session SQL laissée active, même pendant une ouverture", async () => {
  const { db, retirer } = await baseIntegree();
  let controle = false;
  const essai = await demarrerPreproduction(async () => ({ db, async retirer() {
    const { rows } = await db.query("select bool_and(revoquee) as fin from mpp_essai.sessions");
    controle = rows[0].fin;
    await retirer();
  } }));
  const ouverture = essai.connecterProprietaire();
  await Promise.all([assert.rejects(ouverture, /Banc fermé/), essai.fermer()]);
  assert.equal(controle, true);
  await assert.rejects(essai.connecterProprietaire(), /Banc fermé/);
});

test("Reprise interrompue · un rollback conserve la révocation en attente sans rouvrir le canal", async () => {
  const { db, retirer } = await baseIntegree();
  let echouer = false;
  const service = {
    transaction: operation => db.transaction(async tx => {
      const reponse = await operation(tx);
      if (echouer) throw new Error("Interruption simulée");
      return reponse;
    }),
    close: () => db.close()
  };
  const essai = await demarrerPreproduction(async () => ({ db: service, retirer }));
  const bilan = async () => (await db.query("select pause, " +
    "(select bool_and(revoquee) from mpp_essai.sessions where technique) as retrait from mpp_essai.horloge")).rows[0];
  try {
    const privee = await essai.connecterProprietaire();
    await essai.avancer(0, true);
    await privee.revoquer();
    echouer = true;
    await assert.rejects(essai.avancer(0), /Interruption simulée/);
    echouer = false;
    assert.deepEqual(await bilan(), { pause: true, retrait: false });
    assert.equal((await privee.envoyer(lire)).status, 401);
    await essai.avancer(0);
    assert.deepEqual(await bilan(), { pause: false, retrait: true });
    assert.equal((await privee.envoyer(lire)).status, 401);
    assert.equal((await essai.officier.envoyer(lire)).status, 200);
  } finally {
    echouer = false;
    await essai.fermer();
  }
});
