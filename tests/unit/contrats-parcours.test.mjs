import test from "node:test";
import assert from "node:assert/strict";
import { baseJetable } from "../parcours/registre.mjs";
import { baseIntegree, baseJetableVide, fichier, reconstruirePhaseSix } from "../preproduction/base.mjs";
import { bilanMulti, coursesMulti, fichiersComptes, verifierMultijoueur } from "../../scripts/lib/account-tests.mjs";

test("contrats du modèle privé et retour intégral des scénarios en mémoire", async () => {
  const db = await baseJetable();
  try {
    await fichier(db, "supabase/tests/refonte/02_scenarios.sql");
    const { rows } = await db.query("select count(*)::int as n from mpp_essai.profils");
    assert.equal(rows[0].n, 0);
  } finally {
    await db.close();
  }
});

test("phase 06 reconstruite en mémoire, le modèle privé préserve les données et les droits du site", async () => {
  const db = await baseJetableVide();
  try {
    const verifier = await reconstruirePhaseSix(db);
    for (const chemin of fichiersComptes) await fichier(db, chemin);

    // Rejeux séquentiels uniquement. Les blocages à deux connexions restent testés par psql.
    async function jouer(cas, premier, attendu) {
      const { rows } = await db.query("select mpp_essai.course($1,$2) as issue", [cas, premier]);
      assert.equal(rows[0].issue, attendu, cas);
    }
    for (const cas of ["compte", "discord"]) {
      await jouer(cas, true, "validee");
      await jouer(cas, false, "deja_traitee");
    }
    await db.exec("begin");
    await jouer("reprise", true, "validee");
    await db.exec("rollback");
    await jouer("reprise", false, "validee");
    await jouer("presence", true, "validee");
    await jouer("presence", false, "deja_traitee");
    await jouer("rappel", true, "validee");
    await jouer("rappel", false, "validee");
    await jouer("pause", true, "validee");
    await jouer("pause", false, "suspendue");
    await db.exec("select mpp_essai.avancer(instant,false) from mpp_essai.horloge");
    const { rows } = await db.query("select seuil from mpp_essai.mp_simules order by emission");
    assert.deepEqual(rows.map(m => m.seuil), [0, 24]);
    await verifier();
  } finally {
    await db.close();
  }
});

test("le banc natif multijoueur rejette une cible non jetable avant le premier appel", async () => {
  let appels = 0;
  const appel = () => { appels++; };
  await assert.rejects(verifierMultijoueur("postgres", appel, appel), /jetable/);
  assert.equal(appels, 0);
});

test("rejeu séquentiel des neuf scénarios multijoueurs, droits restreints et retrait", async () => {
  const { db, retirer } = await baseIntegree();
  try {
    await fichier(db, "tests/preproduction/concurrence.sql");
    const jouer = async (scenario, premier) => {
      await db.exec("begin");
      try {
        if (!premier || scenario.nom !== "suspension") await db.exec("set local role mpp_serveur_essai");
        const { rows } = await db.query("select mpp_essai.course_multi($1,$2) as issue", [scenario.nom, premier]);
        assert.equal(rows[0].issue, premier ? "validee" : scenario.attendu, scenario.nom);
        await db.exec(premier && scenario.annuler ? "rollback" : "commit");
      } catch (e) {
        await db.exec("rollback");
        if (e.code === "ERR_ASSERTION") throw e;
        assert.fail(scenario.nom + " · " + e.code + " · " + e.where?.split("\n").filter(l => l.startsWith("PL/pgSQL")));
      }
    };
    assert.equal(coursesMulti.length, 9);
    for (const scenario of coursesMulti) {
      await jouer(scenario, true);
      await jouer(scenario, false);
    }
    const { rows } = await db.query(bilanMulti);
    assert.deepEqual(Object.values(rows[0]), [true]);
    await retirer();
  } finally {
    await db.close();
  }
});
