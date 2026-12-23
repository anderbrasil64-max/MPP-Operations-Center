// PostgreSQL en mémoire. Aucun paramètre de connexion fourni par le système ou le navigateur.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { fichiersModele } from "../../scripts/lib/account-tests.mjs";
import { generateCutoverSeed } from "../../scripts/generate-cutover-seed.mjs";
import {
  cutoverDriftFixture, cutoverMigration, migrationPlan, ownerBootstrapContract
} from "../../scripts/run-database-tests.mjs";

const droits = "supabase/tests/contracts/02_no_public_table_access.sql";

export async function baseJetableVide(maintenance = false) {
  const prefixe = maintenance === true ? "mpp_maintenance_1_" : "mpp_comptes_1_";
  const database = prefixe + randomBytes(5).toString("hex");
  // La première instance sert exclusivement à initialiser une base nommée.
  const source = await PGlite.create();
  let loadDataDir;
  try {
    await source.exec("create database " + database);
    loadDataDir = await source.dumpDataDir("none");
  } finally {
    await source.close();
  }
  return PGlite.create({ database, loadDataDir, extensions: { pgcrypto } });
}

// Seules les commandes psql déjà utilisées dans les scénarios sont admises.
export async function fichier(db, chemin) {
  let sql = await readFile(chemin, "utf8");
  for (const match of sql.matchAll(/^\\ir (\d{2}_[a-z]+\.sql)\r?$/gm)) {
    const contenu = await readFile("supabase/tests/refonte/" + match[1], "utf8");
    sql = sql.replace(match[0], () => contenu);
  }
  sql = sql.replace(/^\\(?:set ON_ERROR_STOP on|echo .*?)\r?$/gm, "");
  assert.ok(!/^\\/m.test(sql), "Directive psql non prise en charge dans " + chemin);
  await executer(db, sql, chemin);
}

async function executer(db, sql, etape) {
  try {
    await db.exec(sql);
  } catch (e) {
    // Ne jamais inclure les données de la fixture ni la requête intégrale.
    const contexte = e.where?.split("\n").filter(l => l.startsWith("PL/pgSQL")).slice(-4);
    const contrat = e.message?.startsWith("Contrat non respecté") ? e.message : e.code;
    assert.fail([etape, contrat, ...(contexte || [])].join(" · "));
  }
}

// Conserver seulement les empreintes des lignes fictives, dans un ordre stable.
export async function empreintes(db) {
  const { rows } = await db.query("select format('%I.%I',schemaname,tablename) as nom from pg_tables " +
    "where schemaname in ('public','app_private') order by 1");
  const etat = new Map();
  for (const { nom } of rows) {
    assert.match(nom, /^(?:public|app_private)\.[a-z][a-z0-9_]*$/);
    const { rows: [table] } = await db.query("select sha256(convert_to(coalesce(" +
      "jsonb_agg(to_jsonb(t) order by to_jsonb(t))::text,'[]'),'UTF8')) as empreinte from " + nom + " t");
    etat.set(nom, table.empreinte);
  }
  return etat;
}

export async function reconstruirePhaseSix(db) {
  for (const chemin of migrationPlan) {
    await fichier(db, chemin);
    if (chemin === migrationPlan[2]) await fichier(db, ownerBootstrapContract);
  }
  await executer(db, generateCutoverSeed(), "Données fictives");
  await fichier(db, cutoverDriftFixture);
  await fichier(db, cutoverMigration);
  await fichier(db, droits);
  const avant = await empreintes(db);
  assert.equal(avant.size, 13);
  return async () => {
    await fichier(db, droits);
    assert.ok(isDeepStrictEqual(await empreintes(db), avant), "Les données de la phase 06 ont changé");
  };
}

export async function chargerModele(db) {
  assert.equal(fichiersModele.length, 5);
  for (const chemin of fichiersModele) await fichier(db, chemin);
  await fichier(db, "tests/preproduction/continuite.sql");
}

export async function baseIntegree() {
  const db = await baseJetableVide();
  try {
    const verifier = await reconstruirePhaseSix(db);
    await chargerModele(db);
    await fichier(db, "tests/preproduction/acces.sql");
    async function retirer() {
      await fichier(db, "tests/preproduction/retrait.sql");
      await verifier();
    }
    return { db, retirer };
  } catch (e) {
    await db.close();
    throw e;
  }
}
