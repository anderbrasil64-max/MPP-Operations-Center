import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { baseJetable } from "../parcours/registre.mjs";

// Jouer également sous Windows les contrats SQL exécutés par psql dans la CI.
test("contrats du modèle privé et retour intégral des scénarios en mémoire", async () => {
  const db = await baseJetable();
  try {
    const dossier = "supabase/tests/refonte/";
    let sql = await readFile(dossier + "02_scenarios.sql", "utf8");
    const fichiers = [...sql.matchAll(/^\\ir (\d{2}_[a-z]+\.sql)$/gm)];
    const sources = await Promise.all(fichiers.map(m => readFile(dossier + m[1], "utf8")));
    for (const [i, match] of fichiers.entries()) sql = sql.replace(match[0], () => sources[i]);
    sql = sql.replace(/^\\(?:set ON_ERROR_STOP on|echo .*?)$/gm, "");
    assert.doesNotMatch(sql, /^\\/m);
    try {
      await db.exec(sql);
    } catch (e) {
      // Ne pas transmettre au rapport la requête intégrale du moteur.
      const contexte = e.where?.split("\n").filter(l => l.startsWith("PL/pgSQL")).slice(-4);
      const contrat = e.message?.startsWith("Contrat non respecté") ? e.message : e.code;
      assert.fail([contrat, ...(contexte || [])].join(" · "));
    }
    const { rows } = await db.query("select count(*)::int as n from mpp_essai.profils");
    assert.equal(rows[0].n, 0);
  } finally {
    await db.close();
  }
});
