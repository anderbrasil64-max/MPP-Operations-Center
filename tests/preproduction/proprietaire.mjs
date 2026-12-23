// Contrat commun à PGlite et à PostgreSQL 17 jetable. Les contrôles directs
// servent au pilote du banc. Aucun client HTTP ne choisit une identité SQL.
import assert from "node:assert/strict";

async function vue(canal, message = { action: "lire" }, attendu = 200) {
  const { status, body } = await canal.envoyer(message);
  assert.equal(status, attendu);
  if (attendu !== 200) assert.deepEqual(Object.keys(body), ["erreur"]);
  return body;
}

export async function verifierProprietaire(essai, db) {
  async function compter(attendu) {
    const { rows: [bilan] } = await db.query(
      "select (select count(*)=1 and bool_and(active) from mpp_essai.administration) " +
      "and (select count(*)=1 and bool_and(grade=3) from mpp_essai.profils) " +
      "and (select count(*)=1 from mpp_essai.jeux) " +
      "and (select count(*)=1 from mpp_essai.effectif) " +
      "and (select count(*)=1 from mpp_essai.eligibles) " +
      "and (select count(*)=0 from mpp_essai.promotions) " +
      "and (select membres=1 and presences=1 and lies=0 from mpp_essai.statistiques) " +
      "and (select bool_and(profil is null and expire_a<=clock_timestamp()+interval '15 minutes') " +
      "from mpp_essai.sessions where technique) as conforme, " +
      "count(*) filter (where technique)::int as privees, " +
      "count(*) filter (where not technique)::int as joueurs " +
      "from mpp_essai.sessions where not revoquee and expire_a>clock_timestamp()");
    assert.deepEqual(bilan, { conforme: true, privees: attendu, joueurs: 1 });
  }
  await compter(0);
  const tentatives = await Promise.allSettled([essai.connecterProprietaire(), essai.connecterProprietaire()]);
  assert.deepEqual(tentatives.map(t => t.status), ["fulfilled", "rejected"]);
  assert.equal(tentatives[1].reason.status, 409);
  const premier = tentatives[0].value;
  await compter(1);
  const admin = await vue(premier);
  assert.equal(admin.technique, true);
  assert.deepEqual(admin.competition.comptes, []);
  assert.deepEqual(admin.stats, [1, 1, 0]);
  assert.deepEqual(admin.membres, []);
  const guide = await vue(essai.officier);
  for (const nom of ["technique", "delais", "suivis", "restant"]) assert.ok(!Object.hasOwn(guide, nom));
  assert.deepEqual(guide.competition.comptes, [{ nom: "Guide", principal: true }]);
  await vue(essai.officier, { action: "suspension" }, 403);
  for (const action of ["wot", "inscrire", "verifier", "lier", "secondaire"]) {
    await vue(premier, { action }, 403);
  }

  const presence = { action: "presence", revision: guide.competition.revision, index: 2, ancien: null, choix: "Guide" };
  await vue(premier, presence, 403);
  await vue(essai.officier, presence);
  const feuille = (await vue(premier)).competition.places[2];
  assert.equal(feuille.choix, null);
  assert.deepEqual(feuille.presents.map(p => p.nom), ["Guide"]);
  const retrait = await vue(essai.officier, { ...presence, ancien: "Guide", choix: null });
  assert.deepEqual(retrait.competition.places[2].presents, []);

  const deuxieme = await essai.connecterProprietaire();
  await premier.revoquer();
  await vue(premier, { action: "lire" }, 401);
  await compter(1);
  assert.equal((await vue(deuxieme)).technique, true);

  // L’ancienne session ne doit pas revivre lors de la réactivation du compte.
  // Seul le pilote peut effectuer cette opération sur la fixture technique.
  await db.query("update mpp_essai.administration set active=false");
  try {
    await assert.rejects(essai.connecterProprietaire(), { status: 403 });
  } finally {
    await db.query("update mpp_essai.administration set active=true");
  }
  const regles = { action: "regles", revision: guide.competition.revision,
    ouverte: false, discord: true, portee: "competition" };
  await vue(deuxieme, regles, 401);
  assert.equal((await vue(essai.officier)).competition.ouverte, true);
  await compter(0);

  const derniere = await essai.connecterProprietaire();
  await essai.avancer(0, true);
  assert.deepEqual(await vue(derniere, { action: "deconnexion" }), { fermee: true });
  await vue(derniere, { action: "lire" }, 401);
  // Aucun UPDATE pendant le gel. Le canal est fermé même avant le retrait SQL.
  await compter(1);
  await assert.rejects(essai.connecterProprietaire(), { status: 409 });
  await essai.avancer(0);
  await compter(0);
  await vue(derniere, { action: "lire" }, 401);
  assert.deepEqual((await vue(essai.officier)).stats, [1, 1, 0]);
}
