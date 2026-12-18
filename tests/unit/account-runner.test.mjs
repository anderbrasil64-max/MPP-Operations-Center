import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { fichiersComptes, verifierCibleComptes, verifierComptes } from "../../scripts/lib/account-tests.mjs";
import { migrationPlan } from "../../scripts/run-database-tests.mjs";

const cible = "mpp_comptes_42_0123456789";
const env = { MPP_ALLOW_EPHEMERAL_DATABASE: "1", PGHOST: "127.0.0.1", PGDATABASE: "postgres" };

test("les comptes exigent une base dédiée, un hôte local et l'accord de test", () => {
  for (const host of ["127.0.0.1", "localhost", "::1"]) {
    assert.doesNotThrow(() => verifierCibleComptes(cible, { ...env, PGHOST: host }));
  }
  for (const nom of ["postgres", "mpp_comptes", cible + "_suite", cible.replace("comptes", "maintenance")]) {
    assert.throws(() => verifierCibleComptes(nom, env), /jetable/);
  }
  for (const changement of [
    { MPP_ALLOW_EPHEMERAL_DATABASE: "" }, { PGHOST: "example.invalid" },
    { PGHOSTADDR: "203.0.113.8" }, { PGDATABASE: "autre" }, { PGSERVICE: "distant" },
    { PGSERVICEFILE: "autre" }, { DATABASE_URL: "interdit" }
  ]) {
    assert.throws(() => verifierCibleComptes(cible, { ...env, ...changement }), /jetable/);
  }
});

test("une cible refusée ne déclenche aucun fichier SQL ni processus de test", async () => {
  let appels = 0;
  const appel = () => { appels++; };
  await assert.rejects(verifierComptes("postgres", appel, appel), /jetable/);
  assert.equal(appels, 0);
});

test("le modèle expérimental reste hors migrations, sans privilège élevé ni appel réseau", async () => {
  for (const chemin of fichiersComptes) {
    assert.match(chemin, /^supabase\/tests\/refonte\/\d{2}_[a-z]+\.sql$/);
    assert.ok(!migrationPlan.includes(chemin));
    const sql = await readFile(chemin, "utf8");
    assert.match(sql, /current_database\(\) !~ '\^mpp_comptes_/);
    assert.match(sql, /to_regnamespace\('supabase_migrations'\) is not null/i);
    assert.doesNotMatch(sql, /security\s+definer|(?:net|cron)\s*\.|https?:\/\/|create\s+(?:or\s+replace\s+)?function\s+public\./i);
  }
  for (const dossier of ["supabase/migrations", "supabase/postdeploy-migrations"]) {
    for (const fichier of await readdir(dossier)) {
      if (fichier.endsWith(".sql")) assert.doesNotMatch(await readFile(dossier + "/" + fichier, "utf8"), /mpp_essai/i);
    }
  }
});
