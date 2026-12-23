// Le job PostgreSQL démarre dans une machine GitHub jetable sans node_modules.
// Préparation limitée à ce job sur la branche de test, jamais à la publication.
import { execFileSync } from "node:child_process";
import { verifierCibleComptes } from "./account-tests.mjs";

export function modeHttp(env) {
  if (env.GITHUB_ACTIONS === "true") {
    return env.GITHUB_REPOSITORY === "anderbrasil64-max/MPP-Operations-Center"
      && env.GITHUB_EVENT_NAME === "push" && env.GITHUB_JOB === "postgresql-17"
      && env.GITHUB_REF === "refs/heads/codex/test-refonte-mpp-20261219"
      && env.GITHUB_WORKFLOW === "Security and reliability checks" ? "ci" : null;
  }
  return env.MPP_ESSAI_HTTP === "1" ? "local" : null;
}

export function cibleHttp(database, env) {
  verifierCibleComptes(database, env);
  if (!modeHttp(env) || env.PGHOST !== "127.0.0.1" || (env.PGHOSTADDR && env.PGHOSTADDR !== "127.0.0.1")
      || env.PGUSER !== "postgres" || env.PGSSLMODE !== "disable" || env.PGDATABASE !== "postgres"
      || !/^[1-9][0-9]{0,4}$/.test(env.PGPORT) || Number(env.PGPORT) > 65535
      || ["PGPASSWORD", "PGPASSFILE", "PGOPTIONS", "PGSERVICE", "PGSERVICEFILE", "PGSSLKEY", "PGSSLCERT"]
        .some(nom => env[nom])) throw new Error("Banc HTTP réservé au service local jetable sans identifiant fourni.");
  return { host: "127.0.0.1", port: Number(env.PGPORT), database, user: "postgres", ssl: false };
}

export async function verifierChaineHttp(database, sqlFile) {
  cibleHttp(database, process.env);
  if (modeHttp(process.env) === "ci") {
    if (process.platform !== "linux" || process.env.RUNNER_OS !== "Linux"
        || process.env.RUNNER_ENVIRONMENT !== "github-hosted") {
      throw new Error("Installation réservée au runner GitHub hébergé.");
    }
    const options = { timeout: 180000, stdio: "inherit", shell: false };
    execFileSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], options);
    execFileSync(process.execPath, ["node_modules/@playwright/test/cli.js", "install", "--with-deps",
      "--only-shell", "chromium"], options);
  }
  const { verifierPostgres } = await import("../../tests/preproduction/postgresql.mjs");
  await verifierPostgres(database, sqlFile);
}

// Nouvelle base vide après le parcours classique. Les dépendances du job
// ont déjà été installées, tous les contrôles de cible restent obligatoires.
export async function verifierRepetitionHttp(database, sqlFile) {
  cibleHttp(database, process.env);
  const { verifierPostgres } = await import("../../tests/preproduction/postgresql.mjs");
  await verifierPostgres(database, sqlFile, { repetition: true });
}

// Les doubles du fournisseur d’identité ne sont installés que dans leur
// propre base jetable, après retrait du rôle HTTP de la répétition.
export async function verifierIdentiteHttp(database, sqlFile) {
  cibleHttp(database, process.env);
  const { verifierPostgres } = await import("../../tests/preproduction/postgresql.mjs");
  await verifierPostgres(database, sqlFile, { repetition: true, identite: true });
}
