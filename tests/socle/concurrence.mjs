// PostgreSQL 17 natif uniquement, sur le pool de la répétition déjà contrôlé.
// Un résultat logique seul ne prouve pas qu'il y a eu attente entre sessions.
import assert from "node:assert/strict";
import { setTimeout as patienter } from "node:timers/promises";
import { authentifier, creerDefi, verifierDirection, verifierFermee, verifierTaches } from "./parcours.mjs";

async function attendre(sql, nombre) {
  for (let i = 0; i < 120; i++) {
    await sql.unsafe("select pg_stat_clear_snapshot()");
    const [mesure] = await sql.unsafe(`select count(distinct pid)::int as attentes,
        bool_or(pg_backend_pid()=any(pg_blocking_pids(pid))) as titulaire
      from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid()
        and application_name='mpp-essai-http' and cardinality(pg_blocking_pids(pid))>0`);
    if (mesure.attentes === nombre && mesure.titulaire) return;
    await patienter(20);
  }
  throw new Error("Attente interconnexion non observée");
}

export async function verifierConcurrence(pool, db, { confirmation }) {
  // La transaction applicative détient le verrou partagé jusqu'au COMMIT.
  // Le pilote indépendant ne peut fermer avant cette fin de transaction.
  let fermeture;
  try {
    await pool.begin(async sql => {
      await sql.unsafe("update mpp_socle.accords set autorise=autorise where false");
      fermeture = db.query("select mpp_maintenance.piloter('fermer')");
      fermeture.catch(() => {});
      await attendre(sql, 1);
    });
  } finally {
    await fermeture;
  }
  await verifierFermee(db);
  await pool.begin(async sql => {
    await sql.unsafe("select mpp_maintenance.autoriser_intervention(true)");
    await sql.unsafe("update mpp_socle.accords set autorise=true where false");
    await assert.rejects(db.query("delete from mpp_socle.accords where false"), { code: "PT503" });
  });
  await verifierFermee(db);
  await db.query("select mpp_maintenance.piloter('ouvrir')");
  await verifierTaches(db);

  // Deux confirmations valides d'un défi unique sont retenues par une
  // troisième connexion. À la libération, une seule peut créer une session.
  const defi = await creerDefi(db);
  let resultats;
  try {
    await pool.begin(async sql => {
      await sql.unsafe("select unique_ligne from mpp_socle.proprietaire for update");
      resultats = Promise.allSettled([authentifier(db, defi, confirmation()), authentifier(db, defi, confirmation())]);
      await attendre(sql, 2);
    });
  } finally {
    await resultats;
  }
  const tentatives = await resultats;
  const succes = tentatives.filter(r => r.status === "fulfilled");
  const rejets = tentatives.filter(r => r.status === "rejected");
  assert.equal(succes.length, 1);
  assert.equal(rejets.length, 1);
  assert.equal(rejets[0].reason.code, "42501");
  await verifierDirection(db, succes[0].value);
  await db.query("update mpp_essai.sessions set revoquee=true where not revoquee");
  await db.query("select mpp_maintenance.piloter('fermer')");
  await verifierFermee(db);
}
