// Contrat des activités avec le pilote du serveur sur la base jetable du runner.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import postgres from "postgres";
import { assertSafeDatabaseTarget } from "../../scripts/run-database-tests.mjs";
import { creerComptes } from "../../supabase/wargaming/comptes.ts";
import { siteMPP } from "../../supabase/wargaming/controle.ts";
import { activitesJetables } from "./activites-wg.mjs";
import { fournisseursFictifs, origine, racine, migration } from "./fournisseurs-wg.mjs";
import { verifierActivites } from "../edge/droits-clan.mjs";
import { verifierRetrait } from "./fermeture-rpc.mjs";

export async function verifierActivitesPg(database, sqlFile) {
  const cible = assertSafeDatabaseTarget(process.env);
  if (!/^mpp_maintenance_[0-9]+_[a-f0-9]{10}$/.test(database) ||
      cible.host !== "127.0.0.1" || process.env.PGUSER !== "postgres" ||
      process.env.PGSSLMODE !== "disable" || process.env.PGDATABASE !== "postgres" ||
      (process.env.PGHOSTADDR && process.env.PGHOSTADDR !== "127.0.0.1")) throw new Error("Base jetable attendue");
  const pool = postgres({ host: "127.0.0.1", port: cible.port, user: "postgres", database,
    ssl: false, max: 3, prepare: false, connect_timeout: 5, onnotice: () => {} });
  const lire = async (texte, valeurs = []) => await pool.unsafe(texte, valeurs);
  const db = {
    query: async (texte, valeurs) => ({ rows: await lire(texte, valeurs) }),
    transaction: (fn) => pool.begin(async tx => fn({
      query: async (texte, valeurs) => ({ rows: await tx.unsafe(texte, valeurs) })
    }))
  };
  let etape = "contrôle du schéma";
  let action = "";
  try {
    const [controle] = await lire(`select current_database()=$1 and current_user='postgres' and
      current_setting('server_version_num')::integer between 170000 and 179999 and
      to_regnamespace('supabase_migrations') is null and to_regnamespace('cron') is null and
      to_regnamespace('mpp_wg') is null and to_regnamespace('net') is null as ok`, [database]);
    assert.ok(controle.ok);
    etape = "installation privée sur copie";
    for (const script of ["supabase/tests/maintenance/00_simuler_planificateur.sql",
      "supabase/maintenance/20261218170304_mpp_maintenance_write_guard.sql"]) await sqlFile(script, database);
    await lire("select mpp_maintenance.piloter('fermer')");
    await sqlFile(migration, database);
    etape = "fermeture des anciens accès clients";
    await verifierRetrait(lire, chemin => sqlFile(chemin, database));
    await lire("select mpp_maintenance.piloter('ouvrir')");
    const { clan, joueur, consulter, envoyer } = fournisseursFictifs();
    const banc = activitesJetables(db);
    const traiter = creerComptes({ origine, clan, lire, consulter, envoyer, ...banc.config });
    const post = async (route, body, session) => {
      const rep = await traiter(new Request(racine + route, {
        method: "POST",
        headers: { origin: siteMPP, "content-type": "application/json",
          ...(session ? { "x-mpp-session": session } : {}) },
        body: JSON.stringify(body)
      }));
      action = body.action + " HTTP " + rep.status;
      return { ...await rep.json(), status: rep.status };
    };
    etape = "création des onze profils de test";
    const sessions = [], joueurs = [];
    // Le parcours d'inscription est testé séparément. Comme dans le test de
    // concurrence, représenter ici uniquement des décisions déjà prises.
    for (let grade = 1; grade <= 11; grade++) {
      const j = joueur(100 + grade, grade);
      joueurs[grade] = j;
      sessions[grade] = randomBytes(32).toString("hex");
      const empreinte = createHash("sha256").update(Uint8Array.of(255)).update(sessions[grade]).digest("hex");
      await pool.begin(async tx => {
        const [fiche] = await tx.unsafe("insert into public.joueurs(pseudo,roles,statut) " +
          "values($1,mpp_wg.role_site($2),'Actif') returning id,auth_version", [j.nom, grade]);
        const [lien] = await tx.unsafe(`insert into mpp_wg.liens(joueur,compte,clan,etat,wot,grade,controle,emission)
          values($1,$2,$3,'actif',$4,$4,clock_timestamp(),gen_random_uuid()) returning emission`, [fiche.id,j.n,clan,grade]);
        await tx.unsafe(`insert into app_private.sessions(id,token_hash,joueur_id,niveau,auth_version,expire_a,inactivite_expire_a)
          values($1,decode($2,'hex'),$3,'joueur',$4,now()+interval '20 minutes',now()+interval '10 minutes')`,
          [lien.emission,empreinte,fiche.id,fiche.auth_version]);
        await tx.unsafe("update mpp_wg.liens set emission=null where joueur=$1", [fiche.id]);
        await tx.unsafe("insert into mpp_wg.decisions(dossier,joueur,motif,avant,apres) values(gen_random_uuid(),$1,'validation',11,$2)",
          [fiche.id,grade]);
      });
    }
    const scenario = async (titre, fn) => { etape = titre; await fn(); };
    await verifierActivites({ scenario, post, sessions, joueurs, lire, banc, clan, consulter });
    etape = "course entre deux gestionnaires";
    const [c] = (await post("clan", { action: "competitions" }, sessions[1])).competitions;
    const concurrence = await Promise.all([1, 4].map(g => post("clan", {
      action: "modifier", competition: c.competition, version: c.version,
      statut: "Fermée", nom: "Gestion " + g, description: ""
    }, sessions[g])));
    assert.deepEqual(concurrence.map(r => r.status).sort(), [200, 409]);
    await lire("select mpp_maintenance.piloter('fermer')");
    assert.equal((await post("clan", { action: "discord" }, sessions[1])).status, 503);
    console.info("[database] MPP-ACTIVITES PASS: onze grades, double modification et fermeture");
  } catch (e) {
    // Ne jamais inclure les données de connexion, paramètres ou objets de réponse.
    const raison = /^[0-9A-Z]{5}$/.test(e.code) ? e.code :
      /^Échec du contrat PostgreSQL [0-9A-Z]{5}$/.test(e.message) ? e.message : "contrat";
    const ligne = e.stack?.match(/droits-clan\.mjs:(\d+):/)?.[1] ?? "-";
    throw new Error(["Activités PostgreSQL", etape, raison, action, ligne].join(" · "));
  } finally {
    await pool.end({ timeout: 2 });
  }
}
