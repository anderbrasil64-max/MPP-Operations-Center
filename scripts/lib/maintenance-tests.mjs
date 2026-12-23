import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

const script = "supabase/maintenance/20261218170304_mpp_maintenance_write_guard.sql";
const retirer = "supabase/maintenance/retirer_garde.sql";

// Synchronisation sur les PID et pg_blocking_pids, jamais sur une durée d'écriture supposée.
async function concurrence(database, query) {
  const enfant = spawn("psql", ["-X", "-qAt", "-v", "ON_ERROR_STOP=1"], {
    env: { ...process.env, PGDATABASE: database, PGAPPNAME: "mpp-62-ecriture" },
    stdio: ["pipe", "pipe", "inherit"], shell: false
  });
  const fin = once(enfant, "close");
  let resultat = "";
  enfant.stdout.setEncoding("utf8").on("data", (chunk) => { resultat += chunk; });
  enfant.stdin.on("error", () => {});
  let fermeture;
  let libere = false;
  try {
    enfant.stdin.write(
      "set idle_in_transaction_session_timeout='20s';\nbegin;\n" +
      "insert into public.journal_activite(utilisateur,action) values('Fixture','Avant fermeture');\n" +
      "select pg_backend_pid();\n"
    );
    for (let i=0; i<200 && !resultat.includes("\n"); i++) {
      if (enfant.exitCode !== null) throw new Error("Échec du premier écrivain");
      await delay(20);
    }
    const pid = Number(resultat.trim());
    assert.ok(Number.isSafeInteger(pid) && pid>0, "Premier écrivain non synchronisé");
    fermeture = query("set application_name='mpp-62-fermer'; select mpp_maintenance.piloter('fermer');");
    fermeture.catch(() => {});
    let attendu = false;
    for (let i=0;i<35;i++) {
      const rep = await query(
        "select exists(select 1 from pg_stat_activity where datname=current_database() " +
        "and application_name='mpp-62-fermer' and " + pid + "=any(pg_blocking_pids(pid)));"
      );
      if (rep === "t") { attendu=true; break; }
      await delay(20);
    }
    assert.ok(attendu,"La fermeture doit attendre la fin d'une écriture réelle");
    enfant.stdin.end("commit;\n\\q\n");
    libere = true;
    const [exit] = await fin;
    assert.equal(exit,0);
    await fermeture;
    assert.equal(await query(
      "select manuelle and (select count(*) from public.journal_activite where action='Avant fermeture')=1 " +
      "from mpp_maintenance.etat;"),"t");
    await query("do $$ begin begin insert into public.journal_activite(utilisateur,action) values('Fixture','Après fermeture'); " +
      "raise exception 'Écriture acceptée'; exception when sqlstate 'PT503' then null; end; end; $$;");
    console.info("[database] MPP-62 PASS: attente entre connexions puis rejet d’une nouvelle écriture");
  } finally {
    if (!libere && !enfant.stdin.destroyed) enfant.stdin.end("rollback;\n\\q\n");
    await Promise.allSettled([fin, fermeture]);
  }
}

export async function verifierMaintenance(database, sqlFile, runPsql) {
  if (!/^mpp_maintenance_[0-9]+_[a-f0-9]{10}$/.test(database) ||
      process.env.MPP_ALLOW_EPHEMERAL_DATABASE !== "1" ||
      !["127.0.0.1","localhost","::1"].includes(process.env.PGHOST || "127.0.0.1")) {
    throw new Error("Tests de fermeture réservés à la base jetable du runner");
  }
  const query = input => runPsql(["--quiet","--tuples-only","--no-align","--file=-"],
    { database, input, capture:true });
  const run = file => sqlFile(file, database);
  await run("supabase/tests/maintenance/00_simuler_planificateur.sql");
  await run(script);
  await run("supabase/tests/maintenance/01_contrats.sql");
  await concurrence(database, query);
  await run("supabase/tests/maintenance/03_repetition.sql");
  await run("supabase/tests/maintenance/02_intervention.sql");
  await run(retirer);
  assert.equal(await query("select to_regnamespace('mpp_maintenance') is null and not exists " +
    "(select 1 from pg_trigger where tgname='mpp_garde_maintenance');"),"t");
  await run(script);
  await query("select mpp_maintenance.integrite();");
  await run(retirer);
  console.info("[database] MPP-62 PASS: retrait, réinstallation et second retrait");

  await run(script);
  await query("select mpp_maintenance.piloter('fermer');");
  await run("supabase/postdeploy-migrations/20261223203433_alpha_0_13_0_comptes_wargaming.sql");
  await query("select mpp_maintenance.piloter('ouvrir');");
  await run("supabase/tests/maintenance/04_concurrence_wg.sql");
  // Deux connexions distinctes tentent de valider la même première révision.
  const valider = "select pg_backend_pid(),mpp_wg.decider(s.token_hash,c.dossier,1,true) " +
    "from app_private.sessions s join mpp_wg.liens a on a.joueur=s.joueur_id " +
    "cross join mpp_wg.liens c where a.compte=1 and c.compte=2;";
  const resultats = (await Promise.all([query(valider), query(valider)])).map(s => s.split("|"));
  assert.notEqual(resultats[0][0],resultats[1][0]);
  assert.deepEqual(resultats.map(r => r[1]).sort(), ["refus", "validation"]);
  assert.equal(await query("select count(*)=1 from mpp_wg.decisions where motif='validation';"),"t");
  await query("select mpp_maintenance.piloter('fermer');");
  await run("supabase/rollback/fermer_comptes_wargaming.sql");
  await query("select mpp_maintenance.piloter('ouvrir');");
  assert.equal(await query("select not mpp_wg.disponible() and (select count(*)=1 from mpp_wg.decisions);"),"t");
  console.info("[database] MPP-WG PASS: décision unique sur deux connexions et compensation sans perte");
}
