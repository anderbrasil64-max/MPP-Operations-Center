import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

export const fichiersComptes = Object.freeze([
  "supabase/tests/refonte/01_comptes.sql",
  "supabase/tests/refonte/02_scenarios.sql",
  "supabase/tests/refonte/03_concurrence.sql"
]);

const scenarios = Object.freeze([
  { nom: "compte", annuler: false },
  { nom: "discord", annuler: false },
  { nom: "reprise", annuler: true }
]);

// Le runner central vérifie aussi l'environnement avant de créer la base.
export function verifierCibleComptes(database, env) {
  const local = ["127.0.0.1", "localhost", "::1"];
  if (!/^mpp_comptes_[0-9]+_[a-f0-9]{10}$/.test(database) ||
      env.MPP_ALLOW_EPHEMERAL_DATABASE !== "1" ||
      !local.includes(env.PGHOST || "127.0.0.1") ||
      !local.includes(env.PGHOSTADDR || env.PGHOST || "127.0.0.1") ||
      (env.PGDATABASE || "postgres") !== "postgres" ||
      env.DATABASE_URL || env.PGSERVICE || env.PGSERVICEFILE) {
    throw new Error("Tests des comptes réservés à une base jetable locale.");
  }
}

async function testerCourse(database, query, scenario) {
  const premier = spawn("psql", ["-X", "-qAt", "-v", "ON_ERROR_STOP=1"], {
    env: { ...process.env, PGDATABASE: database, PGAPPNAME: "mpp-compte-premier" },
    stdio: ["pipe", "pipe", "inherit"], shell: false
  });
  const fin = once(premier, "close");
  let sortie = "";
  let concurrent;
  let libere = false;
  premier.stdout.setEncoding("utf8").on("data", (chunk) => { sortie += chunk; });
  premier.stdin.on("error", () => {});
  try {
    premier.stdin.write(
      "set idle_in_transaction_session_timeout='30s'; set statement_timeout='15s';\n" +
      "begin;\nselect mpp_essai.course('" + scenario.nom + "',true),pg_backend_pid();\n"
    );
    for (let i = 0; i < 300 && !sortie.includes("\n"); i++) {
      if (premier.exitCode !== null) throw new Error("Premier décideur interrompu.");
      await delay(20);
    }
    const pid = Number(/^validee\|([0-9]+)$/.exec(sortie.trim())?.[1]);
    assert.ok(Number.isSafeInteger(pid) && pid > 0, "Décision initiale non confirmée");

    concurrent = query(
      "set application_name='mpp-compte-second'; set statement_timeout='15s';\n" +
      "select mpp_essai.course('" + scenario.nom + "',false);"
    );
    concurrent.catch(() => {});
    // Constater le blocage réel du second décideur et le PID qui le retient.
    let bloque = false;
    for (let i = 0; i < 70 && !bloque; i++) {
      bloque = (await query(
        "select exists(select from pg_stat_activity where datname=current_database() " +
        "and application_name='mpp-compte-second' and pid<>" + pid +
        " and " + pid + "=any(pg_blocking_pids(pid)));"
      )) === "t";
      if (!bloque) await delay(25);
    }
    assert.ok(bloque, "Le second décideur doit attendre le premier");
    premier.stdin.end((scenario.annuler ? "rollback" : "commit") + ";\n\\q\n");
    libere = true;
    const [exit] = await fin;
    assert.equal(exit, 0);
    assert.equal(await concurrent, scenario.annuler ? "validee" : "deja_traitee");
    console.info("[database] MPP-COMPTES PASS deux connexions, " + scenario.nom);
  } finally {
    if (!libere && !premier.stdin.destroyed) premier.stdin.end("rollback;\n\\q\n");
    await Promise.allSettled([fin, concurrent]);
  }
}

export async function verifierComptes(database, sqlFile, runPsql) {
  verifierCibleComptes(database, process.env);
  for (const file of fichiersComptes) await sqlFile(file, database);
  const query = input => runPsql(["--quiet", "--tuples-only", "--no-align", "--file=-"],
    { database, input, capture: true });
  for (const scenario of scenarios) await testerCourse(database, query, scenario);

  // Vérifier aussi l'auteur final et les effets, pas uniquement les réponses.
  const final = await query([
    "select (select count(*)=3 from mpp_essai.demandes)",
    "and (select count(*)=3 from mpp_essai.demandes d",
    "  join mpp_essai.profils v on v.id=d.par_joueur",
    "  join mpp_essai.effectif e on e.id=d.profil",
    "  where d.etat='validee' and not d.par_admin",
    "    and v.grade=case when e.grade=10 then 2 else 3 end",
    "    and e.discord_lie=(d.nature='discord'))",
    "and (select membres=5 and lies=2 and presences=5 from mpp_essai.statistiques);"
  ].join("\n"));
  assert.equal(final, "t", "Une seule décision effective par demande et par profil");
}
