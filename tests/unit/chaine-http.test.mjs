import { test } from "node:test";
import assert from "node:assert/strict";
import { cibleHttp, modeHttp } from "../../scripts/lib/essai-http.mjs";
import { transactions } from "../preproduction/transactions.mjs";
import { mesurerTransactions } from "../preproduction/simultaneite.mjs";

const base = "mpp_comptes_1_0123456789";
const local = {
  MPP_ESSAI_HTTP: "1", MPP_ALLOW_EPHEMERAL_DATABASE: "1", PGHOST: "127.0.0.1",
  PGDATABASE: "postgres", PGPORT: "5432", PGUSER: "postgres", PGSSLMODE: "disable"
};

test("Banc HTTP · double accord local, aucune adresse ou authentification alternative", () => {
  assert.equal(modeHttp({}), null);
  assert.equal(modeHttp(local), "local");
  assert.deepEqual(cibleHttp(base, local), {
    host: "127.0.0.1", port: 5432, database: base, user: "postgres", ssl: false
  });
  for (const nom of ["postgres", "mpp_comptes", base + "_bis"]) assert.throws(() => cibleHttp(nom, local));
  for (const nom of Object.keys(local)) assert.throws(() => cibleHttp(base, { ...local, [nom]: "" }));
  for (const nom of ["PGHOST", "PGHOSTADDR", "DATABASE_URL", "PGSERVICE", "PGSERVICEFILE",
    "PGPASSWORD", "PGPASSFILE", "PGOPTIONS", "PGSSLKEY", "PGSSLCERT"]) {
    assert.throws(() => cibleHttp(base, { ...local, [nom]: "interdit" }));
  }
  for (const port of ["0", "99999", "123a", "1.5"]) assert.throws(() => cibleHttp(base, { ...local, PGPORT: port }));
});

test("Banc HTTP · seul le push sur la branche et le job de test autorisés ouvre le mode CI", () => {
  const contexte = {
    GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "push", GITHUB_JOB: "postgresql-17",
    GITHUB_REPOSITORY: "anderbrasil64-max/MPP-Operations-Center",
    GITHUB_REF: "refs/heads/codex/test-refonte-mpp-20261219", GITHUB_WORKFLOW: "Security and reliability checks"
  };
  assert.equal(modeHttp(contexte), "ci");
  for (const cle of Object.keys(contexte).filter(k => k !== "GITHUB_ACTIONS")) {
    const autre = { ...local, ...contexte, [cle]: "autre" };
    assert.equal(modeHttp(autre), null);
    assert.throws(() => cibleHttp(base, autre));
  }
  assert.equal(modeHttp({ ...contexte, GITHUB_REF: "refs/heads/main" }), null);
});

function signal() {
  let liberer;
  const attente = new Promise(resolve => { liberer = resolve; });
  return { liberer, attente };
}

const db = { parallele: true, transaction: fn => fn({}) };

test("Sessions · deux joueurs simultanés, un seul écrivain par joueur, arrêt sans perte", { timeout: 3000 }, async () => {
  const etat = { joueurs: [{ n: 0 }, { n: 0 }] };
  const { executer, attendre } = transactions(db, etat);
  const debut = signal();
  const fin = signal();
  const premier = executer(async (_, g) => {
    g.joueurs[0].n++;
    assert.throws(() => { g.joueurs[1].n++; }, TypeError);
    debut.liberer();
    await fin.attente;
  }, 0);
  await debut.attente;
  const suivant = executer((_, g) => ++g.joueurs[0].n, 0);
  await executer((_, g) => { g.joueurs[1].n = 9; }, 1);
  assert.deepEqual(etat.joueurs, [{ n: 0 }, { n: 9 }]);
  const arret = attendre();
  await assert.rejects(executer(() => {}, 1), /fermé/);
  fin.liberer();
  await Promise.all([premier, arret]);
  assert.equal(await suivant, 2);
  assert.deepEqual(etat.joueurs, [{ n: 2 }, { n: 9 }]);
});

test("Sessions · échec du COMMIT sans session fantôme, ni référence réutilisable", async () => {
  const etat = { joueurs: [{}] };
  const { executer } = transactions({ parallele: true, async transaction(fn, role) {
    const resultat = await fn({});
    if (role === "annuler") throw new Error("Annulation");
    return resultat;
  } }, etat);
  const entree = { nature: "membre", id: 8, version: 1 };
  let id;
  await assert.rejects(executer((_, g) => {
    g.joueurs[0].profil = 8;
    id = g.references.retenir(entree);
    assert.equal(g.references.lire(id), undefined);
  }, 0, null, "annuler"), /Annulation/);
  assert.deepEqual(etat.joueurs, [{}]);
  const nouvelle = await executer((_, g) => {
    assert.equal(g.references.lire(id), undefined);
    return g.references.retenir(entree);
  }, 0);
  assert.notEqual(nouvelle, id);
  assert.deepEqual(await executer((_, g) => g.references.lire(nouvelle)), entree);
});

test("Sessions · deux lectures du même dossier gardent la référence de la lecture validée", async () => {
  const { executer } = transactions(db, { joueurs: [{ profil: 7 }] });
  const debut = signal();
  const fin = signal();
  const dossier = { nature: "membre", id: 7, version: 3 };
  const lecture = executer(async (_, g) => {
    debut.liberer(g.references.retenir(dossier));
    await fin.attente;
    throw new Error("Révocation");
  });
  const numero = await debut.attente;
  assert.equal(await executer((_, g) => g.references.retenir({ ...dossier })), numero);
  fin.liberer();
  await assert.rejects(lecture, /Révocation/);
  await executer((_, g) => {
    assert.deepEqual(g.references.lire(numero), dossier);
    g.joueurs[0].profil = null;
  }, undefined, { action: "suspension", cible: numero });
});

test("Mesure · refus d’une seule connexion, d’un rôle privilégié ou d’une paire manquante", async () => {
  const { observer, mesurer } = mesurerTransactions(() => assert.fail());
  const lancer = restreint => observer("select mpp_essai.inscrire($1)", "cle",
    () => ({ pid: 7, restreint }), () => true);
  await assert.rejects(mesurer("inscrire", "independant", () => Promise.all([lancer(true), lancer(true)])));
  await assert.rejects(mesurer("inscrire", "independant", () => lancer(false)));
  await assert.rejects(mesurer("inscrire", "independant", () => []));
  assert.equal(await lancer(false), true);
});

test("Mesure · révocation après preuve du blocage et avant la reprise de l’officier", async () => {
  const ordre = [];
  const reprise = signal();
  const { observer, mesurer } = mesurerTransactions((attente, titulaire) => {
    assert.deepEqual([attente, titulaire], [2, 1]);
    ordre.push("blocage");
    return true;
  });
  const decision = (pid, role, action) => observer("select mpp_essai.decider($1)", role,
    () => ({ pid, restreint: true }), action);
  await mesurer("decider", "reprise", () => Promise.all([
    decision(2, "chef", async () => { await reprise.attente; ordre.push("officier"); }),
    decision(1, "direction", () => { ordre.push("administration"); })
  ]), () => { ordre.push("révocation"); reprise.liberer(); });
  assert.deepEqual(ordre, ["administration", "blocage", "révocation", "officier"]);
});
