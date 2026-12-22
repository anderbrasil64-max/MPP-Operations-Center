import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { baseJetable, baseJetableVide } from "../parcours/registre.mjs";
import { fichiersComptes } from "../../scripts/lib/account-tests.mjs";
import { generateCutoverSeed } from "../../scripts/generate-cutover-seed.mjs";
import {
  cutoverDriftFixture, cutoverMigration, migrationPlan, ownerBootstrapContract
} from "../../scripts/run-database-tests.mjs";

// Seules les commandes psql déjà utilisées dans les scénarios sont admises.
async function fichier(db, chemin) {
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

// Conserver seulement les empreintes des lignes fictives, dans un ordre stable.
async function etatInitial(db) {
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

test("phase 06 reconstruite en mémoire, le modèle privé préserve les données et les droits du site", async () => {
  const db = await baseJetableVide();
  const droits = "supabase/tests/contracts/02_no_public_table_access.sql";
  try {
    for (const chemin of migrationPlan) {
      await fichier(db, chemin);
      if (chemin === migrationPlan[2]) await fichier(db, ownerBootstrapContract);
    }
    await executer(db, generateCutoverSeed(), "Données fictives");
    await fichier(db, cutoverDriftFixture);
    await fichier(db, cutoverMigration);
    await fichier(db, droits);
    const avant = await etatInitial(db);
    assert.equal(avant.size, 13);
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
    await fichier(db, droits);
    assert.ok(isDeepStrictEqual(await etatInitial(db), avant), "Les données de la phase 06 ont changé");
  } finally {
    await db.close();
  }
});
