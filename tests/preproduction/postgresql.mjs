// Client natif du banc uniquement. Aucune URL ni identité de base transmise
// par le navigateur. Les requêtes métier utilisent les paramètres de PostgreSQL.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { setTimeout as patienter } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import postgres from "postgres";
import { fichiersModele } from "../../scripts/lib/account-tests.mjs";
import { cibleHttp } from "../../scripts/lib/essai-http.mjs";
import { empreintes } from "./base.mjs";
import { demarrerPreproduction } from "./serveur.mjs";
import { mesurerTransactions } from "./simultaneite.mjs";
import { trousseSimulee } from "./identites.mjs";
import { remplacerServeur, verifierRecuperation, verifierRedemarrage } from "./verification-reprise.mjs";
import { sansProprietaire, verifierInterruption } from "./verification-interruption.mjs";
import { verifierProprietaire } from "./proprietaire.mjs";
import { verifierRepetition } from "./repetition.mjs";
import { installer, reinitialiser, enroler, rouvrir } from "../socle/parcours.mjs";
import { verifierIdentite } from "../socle/identite-privee.mjs";
import { verifierDirectionHttp } from "../socle/direction.mjs";
import { piloteRemises } from "../socle/remises.mjs";
import { verifierConcurrence } from "../socle/concurrence.mjs";
import { verifierNavigateurs } from "./navigateurs.mjs";

function adapter(pool, controle) {
  // Le texte SQL appartient au registre. Les valeurs sont liées séparément,
  // y compris les dates, les sessions binaires et les tableaux de rappels.
  async function requete(connexion, texte, valeurs = []) {
    const params = valeurs.map(v => Array.isArray(v) ? connexion.array(v, 23) : v);
    const rows = await connexion.unsafe(texte, params);
    return { rows };
  }
  return {
    parallele: true,
    query: (texte, valeurs) => requete(pool, texte, valeurs),
    async transaction(operation, role) {
      return pool.begin(async sql => {
        await sql.unsafe("set local statement_timeout='18s'; set local idle_in_transaction_session_timeout='25s'");
        let restreint = false;
        async function identifier() {
          const [identite] = await sql.unsafe(
            "select pg_backend_pid() as pid, current_user='mpp_serveur_essai' as restreint");
          return identite;
        }
        const tx = {
          async exec(texte) {
            assert.equal(texte, "set local role mpp_serveur_essai");
            await sql.unsafe(texte);
            restreint = (await identifier()).restreint;
            assert.equal(restreint, true);
          },
          async query(texte, valeurs) {
            const effectuer = () => requete(sql, texte, valeurs);
            if (!role) return effectuer(); // préparation par le pilote
            assert.ok(restreint, "Rôle HTTP limité obligatoire");
            return controle.observer(texte, role, identifier, effectuer);
          }
        };
        return operation(tx);
      });
    },
    // Le propriétaire du pool le libère après les contrôles de fin.
    async close() {}
  };
}

const bilan = `
select (select count(*)=3 from mpp_essai.profils)
  and (select membres=3 and presences=3 and lies=1 from mpp_essai.statistiques)
  and (select count(*)=3 from mpp_essai.demandes where nature='compte' and etat='validee')
  and (select count(*)=1 from mpp_essai.demandes where nature='discord' and etat='attente')
  and (select count(*)=1 and bool_and(p.grade=9 and v.grade=3 and not d.par_admin)
       from mpp_essai.demandes d join mpp_essai.profils p on p.id=d.profil
       join mpp_essai.profils v on v.id=d.par_joueur
       join mpp_essai.liaisons l on l.profil=d.profil where d.nature='discord' and d.etat='validee')
  and (select count(*)=2 and count(distinct j.profil)=2 and count(distinct d.debut)=1
       from mpp_essai.disponibilites d join mpp_essai.jeux j on j.sujet=d.jeu
       where d.etat='prevue' and d.competition is not null) as conforme`;

async function concurrenceSecours(pool, lancer, cible = "continuite") {
  let decisions;
  try {
    await pool.begin(async sql => {
      // Tenir le verrou jusqu’à ce que deux transactions distinctes attendent
      // sur la même ligne. Le second demandeur devra relire l’état validé.
      if (cible === "remises") await sql.unsafe("select 1 from mpp_essai.horloge for update");
      else if (cible === "identite") await sql.unsafe("select unique_ligne from mpp_socle.proprietaire for update");
      else await sql.unsafe("select singleton from mpp_continuite.banc for update");
      decisions = lancer();
      for (let i = 0; i < 160; i++) {
        await sql.unsafe("select pg_stat_clear_snapshot()");
        const [mesure] = await sql.unsafe("select count(distinct pid)=2 as attente from pg_stat_activity " +
          "where datname=current_database() and application_name='mpp-essai-http' and pid<>pg_backend_pid() " +
          "and cardinality(pg_blocking_pids(pid))>0");
        if (mesure.attente) return;
        await patienter(25);
      }
      throw new Error("Deux décisions concurrentes attendues");
    });
  } finally {
    await decisions;
  }
  return decisions;
}

function ouvrirPool(database) {
  const cible = cibleHttp(database, process.env);
  return postgres({ ...cible, max: 5, prepare: false, connect_timeout: 5,
    connection: { application_name: "mpp-essai-http" }, onnotice: () => {} });
}

// Le processus neuf ne reçoit ni les sessions, ni la trousse du propriétaire.
// La cible est contrôlée à nouveau avant toute reprise.
export async function reprendreDansProcessus(database, phase) {
  const pool = ouvrirPool(database);
  try {
    await verifierCible(pool, database);
    const db = adapter(pool, mesurerTransactions(() => assert.fail()));
    if (phase === "pause") await remplacerServeur(db, true);
    else if (phase === "confirmation") await sansProprietaire(db, true);
    else throw new Error("Phase de reprise non prévue.");
  } finally {
    await pool.end({ timeout: 5 });
  }
}

async function remplacerProcessus(database, phase) {
  const noms = ["PGHOST", "PGHOSTADDR", "PGPORT", "PGUSER", "PGDATABASE", "PGSSLMODE",
    "MPP_ALLOW_EPHEMERAL_DATABASE", "MPP_ESSAI_HTTP", "GITHUB_ACTIONS", "GITHUB_REPOSITORY",
    "GITHUB_EVENT_NAME", "GITHUB_JOB", "GITHUB_REF", "GITHUB_WORKFLOW"];
  const env = Object.fromEntries(noms.filter(n => process.env[n]).map(n => [n, process.env[n]]));
  const enfant = fork(new URL("./redemarrage.mjs", import.meta.url), [], {
    env, execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"], timeout: 45000, windowsHide: true
  });
  const fin = once(enfant, "exit");
  enfant.send({ database, phase });
  const [code] = await fin;
  assert.equal(code, 0, "Contrôle du redémarrage incomplet");
}

async function verifierCible(pool, database) {
  const [etat] = await pool.unsafe("select current_database()=$1 and current_user='postgres' " +
    "and current_setting('server_version_num')::integer / 10000=17 " +
    "and to_regnamespace('supabase_migrations') is null " +
    "and to_regnamespace('cron') is null and to_regnamespace('net') is null " +
    "and exists(select from public.joueurs where pseudo='Fixture Player') " +
    "and exists(select from app_private.release_state where release_name='alpha_0_13_0' and phase=6) as conforme",
  [database]);
  assert.ok(etat.conforme);
}

export async function verifierPostgres(database, sqlFile, { repetition = false, identite = false } = {}) {
  const pool = ouvrirPool(database);
  const controle = mesurerTransactions(async (attente, titulaire) => {
    const [resultat] = await pool.unsafe(
      "select $1::integer=any(pg_blocking_pids($2::integer)) as bloque", [titulaire, attente]);
    return resultat.bloque;
  });
  const db = adapter(pool, controle);
  let etape = "contrôle de la cible";
  try {
    await verifierCible(pool, database);
    assert.ok((await pool.unsafe("select to_regnamespace('mpp_essai') is null as vide"))[0].vide);
    const avant = await empreintes(db);
    assert.equal(avant.size, 13);
    etape = "installation du rôle temporaire";
    for (const fichier of fichiersModele) await sqlFile(fichier, database);
    await sqlFile("tests/preproduction/continuite.sql", database);
    await sqlFile("tests/preproduction/acces.sql", database);
    try {
      if (repetition) {
        etape = "répétition du clan sur effectif vide";
        await verifierRepetition(db, { controle });
        console.info("[database] MPP-CLAN PASS six joueurs, validation unique sur deux connexions bloquées");
        console.info("[database] MPP-CLAN PASS douze MP simulés, pause, reprise, confirmation et expiration");
      } else {
        etape = "ouverture du serveur";
        const trousse = trousseSimulee({ reserve: true });
        const essai = await demarrerPreproduction(async () => ({ db }), { trousse });
        try {
          etape = "contrôle du propriétaire et du compte joueur";
          await verifierProprietaire(essai, db);
          console.info("[database] MPP-PROPRIETAIRE PASS séparation, invisibilité, rotation, révocation et reprise");
          etape = "récupération concurrente du propriétaire";
          await verifierRecuperation(essai, db, lancer => concurrenceSecours(pool, lancer));
          console.info("[database] MPP-REPRISE PASS perte et récupération unique sur deux connexions bloquées");
          etape = "parcours des navigateurs";
          await verifierNavigateurs(essai, controle);
        } finally {
          await essai.fermer();
        }
        etape = "fermeture de toutes les sessions d’essai";
        assert.equal((await pool.unsafe(
          "select count(*)=0 as ferme from mpp_essai.sessions where not revoquee"))[0].ferme, true);
        console.info("[database] MPP-PROPRIETAIRE PASS toutes les sessions SQL révoquées");
        etape = "redémarrage dans un nouveau processus";
        await verifierRedemarrage(db, trousse, () => remplacerProcessus(database, "pause"));
        console.info("[database] MPP-REPRISE PASS nouveau processus, pause, arrêt et révocations conservées");
        etape = "perte simultanée et interruption de la récupération";
        await verifierInterruption(db, trousse, lancer => concurrenceSecours(pool, lancer),
          () => remplacerProcessus(database, "confirmation"));
        console.info("[database] MPP-COUPURE PASS réserve et reprise uniques, deux courses sur connexions bloquées");
        console.info("[database] MPP-COUPURE PASS arrêt en confirmation, nouveau processus sans accès propriétaire");
        etape = "vérification des bénéficiaires et du planning";
        assert.equal((await pool.unsafe(bilan))[0].conforme, true);
      }
    } finally {
      await sqlFile("tests/preproduction/retrait.sql", database);
    }
    etape = "retrait des permissions et contrôle de la phase 06";
    assert.ok((await pool.unsafe("select to_regrole('mpp_serveur_essai') is null as retire"))[0].retire);
    assert.ok(isDeepStrictEqual(avant, await empreintes(db)));
    await sqlFile("supabase/tests/contracts/02_no_public_table_access.sql", database);
    console.info(repetition
      ? "[database] MPP-CLAN PASS 13 tables inchangées et rôle retiré"
      : "[database] MPP-HTTP PASS attribution, 13 tables inchangées et rôle retiré");
    if (repetition) {
      // Le scénario d'identité conserve la fixture d'origine.
      if (!identite) {
        etape = "variante historique des contraintes Discord et des horaires";
        await sqlFile("tests/socle/variante_phase6.sql", database);
        console.info("[database] MPP-VARIANTE PASS heure native, valeurs facultatives et demande Discord unique");
      }
      etape = "extension fermée du verrou privé";
      await installer(db, chemin => sqlFile(chemin, database));
      console.info("[database] MPP-SOCLE PASS 36 tables, 144 refus, 5 tâches fictives");
      etape = "annulation puis remise à zéro sur base jetable";
      await reinitialiser(db);
      console.info("[database] MPP-SOCLE PASS annulation vérifiée, 31 tables vidées et 10 séquences réinitialisées");
      if (identite) {
        etape = "rattachement privé, second facteur et révocation du fournisseur fictif";
        await verifierIdentite(db, chemin => sqlFile(chemin, database),
          lancer => concurrenceSecours(pool, lancer, "identite"));
        console.info("[database] MPP-IDENTITE PASS adresse réservée, second facteur, preuve unique sur deux connexions et révocation");
        return;
      }
      etape = "premier administrateur indépendant et réouverture";
      const trousse = trousseSimulee({ reserve: true });
      const direction = await enroler(db, trousse);
      await rouvrir(db, direction, { inscriptionHttp: true });
      console.info("[database] MPP-SOCLE PASS propriétaire privé et reprise sélective");
      etape = "fermeture concurrente et double confirmation du même défi";
      await verifierConcurrence(pool, db, direction);
      console.info("[database] MPP-SOCLE PASS fermeture bloquée, intervention isolée et défi unique sur deux connexions");
      etape = "passage du propriétaire à la couche HTTP limitée";
      await db.query("select mpp_maintenance.piloter('ouvrir')");
      const distribuer = piloteRemises(db, lancer => concurrenceSecours(pool, lancer, "remises"));
      await verifierDirectionHttp(db, chemin => sqlFile(chemin, database), trousse, { controle, distribuer });
      console.info("[database] MPP-REMISES PASS accord individuel, deux connexions, pause, retrait et absence de doublon");
      console.info("[database] MPP-DIRECTION PASS défi, officier distinct, six profils et décision unique après remise à zéro");
      console.info("[database] MPP-DIRECTION PASS perte simple et double, coupure, reprise et révocation, rôle retiré");
    }
  } catch (e) {
    // Seuls le nom fixe de l’étape et un éventuel SQLSTATE sont journalisés.
    if (e.message?.startsWith("Échec du parcours multiconnexion · ")) throw e;
    const code = /^[0-9A-Z]{5}$/.test(e.code) ? " · " + e.code : "";
    throw new Error("Échec du banc PostgreSQL HTTP · " + etape + code);
  } finally {
    await pool.end({ timeout: 5 });
  }
}
