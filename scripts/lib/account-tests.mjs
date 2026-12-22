import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

export const fichiersModele = Object.freeze([
  "supabase/tests/refonte/01_comptes.sql",
  "supabase/tests/refonte/04_principal.sql",
  "supabase/tests/refonte/06_reprise.sql",
  "supabase/tests/refonte/08_competitions.sql",
  "supabase/tests/refonte/10_reglages.sql"
]);

export const fichiersComptes = Object.freeze([
  ...fichiersModele,
  "supabase/tests/refonte/02_scenarios.sql",
  "supabase/tests/refonte/03_concurrence.sql"
]);

const scenarios = Object.freeze([
  { nom: "compte", annuler: false, attendu: "deja_traitee" },
  { nom: "discord", annuler: false, attendu: "deja_traitee" },
  { nom: "reprise", annuler: true, attendu: "validee" },
  { nom: "revocation", annuler: false, attendu: "revoquee" }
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

async function testerCourse(database, query, scenario, multi = false) {
  const fonction = multi ? "mpp_essai.course_multi" : "mpp_essai.course";
  const role = multi ? "set local role mpp_serveur_essai;\n" : "";
  const premierRole = scenario.nom === "suspension" ? "" : role;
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
      "begin;\n" + premierRole + "select " + fonction + "('" + scenario.nom + "',true),pg_backend_pid();\n"
    );
    for (let i = 0; i < 300 && !sortie.includes("\n"); i++) {
      if (premier.exitCode !== null) throw new Error("Premier décideur interrompu.");
      await delay(20);
    }
    const resultat = /^(validee|verrouillee)\|([0-9]+)$/.exec(sortie.trim());
    assert.equal(resultat?.[1], scenario.nom === "revocation" ? "verrouillee" : "validee");
    const pid = Number(resultat[2]);
    assert.ok(Number.isSafeInteger(pid) && pid > 0, "Décision initiale non confirmée");

    concurrent = query(
      "set application_name='mpp-compte-second'; set statement_timeout='15s';\n" +
      "begin;\n" + role + "select " + fonction + "('" + scenario.nom + "',false),pg_backend_pid();\ncommit;"
    );
    concurrent.catch(() => {});
    // Deux opérations sur des joueurs distincts doivent aboutir sans
    // attendre la libération de la première transaction.
    if (scenario.independants) await concurrent;
    else {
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
    }
    premier.stdin.end((scenario.annuler ? "rollback" : "commit") + ";\n\\q\n");
    libere = true;
    const [exit] = await fin;
    assert.equal(exit, 0);
    const seconde = /^([a-z_]+)\|([0-9]+)$/.exec(await concurrent);
    assert.equal(seconde?.[1], scenario.attendu);
    assert.notEqual(Number(seconde[2]), pid, "Deux sessions PostgreSQL distinctes requises");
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
    "select (select count(*)=4 from mpp_essai.demandes)",
    "and (select not active from mpp_essai.administration)",
    "and (select count(*)=1 from mpp_essai.demandes d",
    "  join mpp_essai.profils p on p.id=d.profil join mpp_essai.jeux j on j.profil=p.id",
    "  where j.grade_wot=7 and d.etat='attente' and p.etat='attente' and p.grade=11",
    "    and d.traitee_a is null and not d.par_admin and d.par_joueur is null)",
    "and (select count(*)=3 from mpp_essai.demandes d",
    "  join mpp_essai.profils v on v.id=d.par_joueur",
    "  join mpp_essai.effectif e on e.id=d.profil",
    "  where d.etat='validee' and not d.par_admin",
    "    and v.grade=case when e.grade=10 then 2 else 3 end",
    "    and e.discord_lie=(d.nature='discord'))",
    "and (select membres=5 and lies=2 and presences=5 from mpp_essai.statistiques);"
  ].join("\n"));
  assert.equal(final, "t", "Une seule décision effective par demande et par profil");

  await testerCourse(database, query, { nom: "presence", annuler: true, attendu: "validee" });
  assert.equal(await query("select count(*)=1 from mpp_essai.disponibilites;"), "t");
  await query("update mpp_essai.disponibilites set etat='annulee';");
  await testerCourse(database, query, { nom: "presence", annuler: false, attendu: "deja_traitee" });
  assert.equal(await query("select count(*)=1 from mpp_essai.disponibilites where etat='prevue';"), "t");
  console.info("[database] MPP-COMPETITIONS PASS concurrence après validation ou rollback");

  await testerCourse(database, query, { nom: "rappel", annuler: false, attendu: "validee" });
  const messages = await query([
    "select (select count(*)=1 from mpp_essai.cycles)",
    "and (select count(*)=2 and array_agg(seuil order by emission)=array[0,24]",
    "  and bool_and(phase='remplacement') from mpp_essai.mp_simules);"
  ].join("\n"));
  assert.equal(messages, "t", "Un seul MP initial et un seul rappel après deux traitements");
  console.info("[database] MPP-PRINCIPAL PASS deux connexions sans doublon");

  await testerCourse(database, query, { nom: "pause", annuler: true, attendu: "validee" });
  assert.equal(await query("select not pause from mpp_essai.horloge;"), "t");
  await testerCourse(database, query, { nom: "pause", annuler: false, attendu: "suspendue" });
  assert.equal(await query("select pause from mpp_essai.horloge;"), "t");
  await query("select mpp_essai.avancer(instant,false) from mpp_essai.horloge;");
  assert.equal(await query("select not pause and (select count(*)=2 from mpp_essai.mp_simules) from mpp_essai.horloge;"), "t");
  console.info("[database] MPP-REGLAGES PASS ancien onglet, annulation et reprise simulées");
}

// Scénarios du rôle HTTP, sur une autre base vide que celle des contrats historiques.
export const coursesMulti = Object.freeze([
  { nom: "inscriptions", independants: true, attendu: "validee" },
  { nom: "decisions", independants: true, attendu: "validee" },
  { nom: "inscription", attendu: "reservee" },
  { nom: "inscription_reprise", annuler: true, attendu: "validee" },
  { nom: "validation", attendu: "deja_traitee" },
  { nom: "validation_reprise", annuler: true, attendu: "validee" },
  { nom: "secondaire", attendu: "reservee" },
  { nom: "discord", attendu: "reservee" },
  { nom: "suspension", attendu: "revoquee" }
]);

// Vérifier les bénéficiaires, les décideurs, les preuves consommées et
// les droits conservés, au-delà des réponses des deux connexions.
export const bilanMulti = `
select (select count(*)=9 from mpp_essai.profils)
  and (select count(*)=9 and count(*) filter (where etat='validee')=6 from mpp_essai.demandes)
  and (select count(*)=5 from mpp_essai.preuves where nature='compte' and utilisee_a is not null)
  and (select count(*)=4 and bool_and(v.grade=case when p.grade in (5,9) then 3 else 2 end)
       from mpp_essai.demandes d join mpp_essai.profils p on p.id=d.profil
       join mpp_essai.profils v on v.id=d.par_joueur
       where d.nature='compte' and p.grade in (5,6,9,10) and d.etat='validee')
  and (select count(*)=1 and bool_and(p.grade=7 and j.grade_wot=4 and e.grade=7)
       from mpp_essai.jeux j join mpp_essai.profils p on p.id=j.profil
       join mpp_essai.effectif e on e.id=p.id where not j.principal)
  and (select count(*)=1 and bool_and(grade=8) from mpp_essai.effectif where discord_lie)
  and (select count(*)=1 from mpp_essai.profils where grade=2 and etat='suspendu' and revision=2)
  and (select count(*)=1 from mpp_essai.demandes d join mpp_essai.profils p on p.id=d.profil
       where d.nature='compte' and d.etat='attente' and p.grade=11 and p.etat='attente'
         and d.par_joueur is null and not d.par_admin)
  and (select membres=7 and presences=7 and lies=1 from mpp_essai.statistiques);
`;

export async function verifierMultijoueur(database, sqlFile, runPsql) {
  verifierCibleComptes(database, process.env);
  for (const fichier of fichiersModele) await sqlFile(fichier, database);
  const query = input => runPsql(["--quiet", "--tuples-only", "--no-align", "--file=-"],
    { database, input, capture: true });
  await sqlFile("tests/preproduction/acces.sql", database);
  try {
    await sqlFile("tests/preproduction/concurrence.sql", database);
    for (const scenario of coursesMulti) await testerCourse(database, query, scenario, true);
    assert.equal(await query(bilanMulti), "t", "Résultats incohérents entre les profils");
  } finally {
    await sqlFile("tests/preproduction/retrait.sql", database);
  }
  assert.equal(await query("select to_regrole('mpp_serveur_essai') is null;"), "t");
  await sqlFile("supabase/tests/contracts/02_no_public_table_access.sql", database);
  console.info("[database] MPP-MULTI PASS droits retirés et effets des neuf scénarios vérifiés");
}
