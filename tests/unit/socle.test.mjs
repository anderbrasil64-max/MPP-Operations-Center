import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { baseIntegree, fichier } from "../preproduction/base.mjs";
import { verifierRepetition } from "../preproduction/repetition.mjs";
import {
  empreinte, installer, reinitialiser, enroler, rouvrir, reprendreFerme, verifierFermee, creerDefi
} from "../socle/parcours.mjs";

async function photographier(db) {
  const { rows: [{ database }] } = await db.query("select current_database() as database");
  // Sans point de contrôle, le rejeu du journal peut avancer de plusieurs
  // valeurs les séquences utilisées. Comparer leur état exact, sans setval.
  await db.query("checkpoint");
  const avant = await empreinte(db);
  const loadDataDir = await db.dumpDataDir("none");
  // L'instance d'origine est fermée avant d'utiliser chaque copie autonome.
  return async verifier => {
    const copie = await PGlite.create({ database, loadDataDir, extensions: { pgcrypto } });
    try {
      assert.ok(await empreinte(copie) === avant, "La copie restaurée diffère de la source");
      await copie.query("select mpp_maintenance.integrite()");
      await copie.query("select mpp_maintenance.verifier_pause()");
      await verifier(copie);
    } finally {
      await copie.close();
    }
  };
}

test("Socle privé · fermeture, remise à zéro, propriétaire indépendant et restauration intégrale", {
  timeout: 180000
}, async t => {
  let phase = "répétition";
  try {
    let ancienne, peuplee, vide, direction, enAttente;
    const { db, retirer } = await baseIntegree();
    try {
      await verifierRepetition(db);
      await retirer();
      phase = "extension fermée";
      await installer(db, chemin => fichier(db, chemin), async () => { ancienne = await photographier(db); });
      t.diagnostic("36 tables protégées, 144 refus, 5 tâches fictives suspendues");
      phase = "copie avant remise à zéro";
      peuplee = await photographier(db);
      phase = "remise à zéro";
      await reinitialiser(db);
      t.diagnostic("31 tables vidées, 10 séquences réinitialisées, retour arrière transactionnel vérifié");
      phase = "premier propriétaire";
      direction = await enroler(db);
      enAttente = await db.transaction(async tx => {
        await tx.query("select mpp_maintenance.autoriser_intervention(true)");
        return creerDefi(tx);
      });
      vide = await photographier(db);
      phase = "réouverture";
      await rouvrir(db, direction);
      t.diagnostic("Propriétaire hors effectif et premier Officier du personnel validé séparément");
    } finally {
      await db.close();
    }

    phase = "redémarrage après enrôlement";
    await vide(async copie => {
      const reprise = await reprendreFerme(copie, direction, enAttente);
      await rouvrir(copie, reprise);
    });
    phase = "restauration du clan fictif";
    await peuplee(async copie => {
      await verifierFermee(copie);
      await fichier(copie, "tests/socle/03_controles.sql");
      const { rows: [bilan] } = await copie.query(`select membres=6 and presences=5 and lies=6
        and (select count(*)=6 from mpp_essai.disponibilites)
        and (select count(*)=12 from mpp_socle.remises where statut='confirmee')
        and not exists(select from mpp_socle.proprietaire)
        and not exists(select from mpp_essai.sessions where not revoquee) as ok from mpp_essai.statistiques`);
      assert.equal(bilan.ok, true);
    });
    phase = "retour à la version précédente";
    await ancienne(async copie => {
      const { rows: [avant] } = await copie.query(`select cardinality(mpp_maintenance.cibles())=13
        and to_regnamespace('mpp_socle') is null and (select count(*)=6 from mpp_essai.profils)
        and (select count(*)=4 and bool_and(not active) from cron.job) as ok`);
      assert.equal(avant.ok, true);
      await copie.query("select mpp_maintenance.piloter('ouvrir')");
      const { rows: [apres] } = await copie.query("select array_agg(active order by jobid)=array[true,true,false,true] as ok from cron.job");
      assert.equal(apres.ok, true);
    });
    t.diagnostic("Trois images restaurées et comparées, retour au verrou à quatre tâches compris");
  } catch (e) {
    // Ne jamais laisser le moteur du test afficher les requêtes ou leurs paramètres.
    const code = /^[0-9A-Z]{5}$/.test(e.code) ? e.code : "contrat";
    const source = e.stack?.match(/(?:parcours\.mjs|socle\.test\.mjs):\d+/)?.[0] ?? "pilote";
    throw new Error(["Échec du socle", phase, code, source].join(" · "));
  }
});
