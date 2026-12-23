// Le pilote de confiance fournit les identités déjà vérifiées. Les tests
// fabriquent uniquement les lignes Auth nécessaires dans une base jetable.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";

const empreinte = valeur => createHash("sha256").update(valeur).digest();
const refuser = (operation, code = "42501") =>
  assert.rejects(operation, e => e.code === code, "Refus attendu " + code);

async function fixture(db) {
  const personne = randomUUID();
  const facteur = randomUUID();
  const origine = randomUUID();
  const adresse = randomUUID() + "@example.invalid";
  await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,clock_timestamp())",
    [personne, adresse]);
  await db.query(`insert into auth.mfa_factors(id,user_id,status,factor_type,last_challenged_at)
    values($1,$2,'verified','totp',clock_timestamp())`, [facteur, personne]);
  await db.query(`insert into auth.sessions(id,user_id,factor_id,aal,created_at)
    values($1,$2,$3,'aal2',clock_timestamp()-interval '10 seconds')`, [origine, personne, facteur]);
  await db.query(`insert into auth.mfa_amr_claims values($1,'totp',clock_timestamp())`, [origine]);
  return { personne, facteur, origine, attendu: empreinte(adresse) };
}

// Les deux paramètres d’identité proviennent du serveur d’authentification.
// Le secret de session MPP généré ici ne transite jamais par l’interface.
export async function connecterIdentite(tx, { personne, origine }) {
  const cle = randomBytes(32);
  try {
    await tx.query("select mpp_socle.connexion_confirmee($1,$2,$3,$4)",
      [personne, origine, empreinte(randomBytes(32)), empreinte(cle)]);
    return cle;
  } catch (e) {
    cle.fill(0);
    throw e;
  }
}

async function verifierFournisseur(db, titulaire, autre, intervention) {
  const { personne, facteur, origine } = titulaire;
  const lier = (tx, cible, adresse = titulaire.attendu) => tx.query(
    "select mpp_socle.lier_direction($1,$2,$3,$4,$5)",
    [adresse, cible.personne, cible.origine, empreinte(randomBytes(32)), empreinte(randomBytes(32))]);
  const activer = cible => intervention(tx => lier(tx, cible));

  await refuser(() => lier(db, titulaire));
  await refuser(() => activer(autre));
  await refuser(() => activer({ personne, origine: autre.origine }));
  await refuser(() => intervention(tx => lier(tx, titulaire, autre.attendu)));
  const variantes = [
    ["auth.users", "email_confirmed_at=null", personne],
    ["auth.users", "deleted_at=clock_timestamp()", personne],
    ["auth.users", "is_anonymous=true", personne],
    ["auth.users", "banned_until=clock_timestamp()+interval '1 day'", personne],
    ["auth.sessions", "aal='aal1'", origine],
    ["auth.sessions", "not_after=clock_timestamp()-interval '1 second'", origine],
    ["auth.mfa_factors", "status='unverified'", facteur],
    ["auth.mfa_factors", "factor_type='phone'", facteur],
    ["auth.mfa_factors", "last_challenged_at=null", facteur]
  ];
  for (const [table, changement, id] of variantes) {
    await refuser(() => intervention(async tx => {
      await tx.query("update " + table + " set " + changement + " where id=$1", [id]);
      await lier(tx, titulaire);
    }));
  }
  await refuser(() => intervention(async tx => {
    await tx.query("delete from auth.mfa_amr_claims where session_id=$1", [origine]);
    await lier(tx, titulaire);
  }));
  await refuser(() => intervention(async tx => {
    await tx.query("update auth.sessions set created_at=clock_timestamp()-interval '5 minutes' where id=$1", [origine]);
    await tx.query("update auth.mfa_amr_claims set updated_at=clock_timestamp()-interval '2 minutes' where session_id=$1",
      [origine]);
    await lier(tx, titulaire);
  }));
  await activer(titulaire);
  await refuser(() => activer(titulaire));
  await refuser(() => intervention(tx => connecterIdentite(tx, autre)));
  await refuser(() => db.query("select mpp_maintenance.piloter('ouvrir')"), "P6210");
}

export async function verifierIdentite(db, charger, concurrence = lancer => lancer()) {
  await charger("tests/socle/04_auth_fictif.sql");
  await charger("tests/socle/05_identite_privee.sql");
  const titulaire = await fixture(db);
  const autre = await fixture(db);
  const intervention = travail => db.transaction(async tx => {
    await tx.query("select mpp_maintenance.autoriser_intervention(true)");
    return travail(tx);
  });
  await verifierFournisseur(db, titulaire, autre, intervention);
  const initiale = await intervention(tx => connecterIdentite(tx, titulaire));
  await db.query("select mpp_maintenance.piloter('ouvrir')");
  await charger("tests/preproduction/acces.sql");
  const restreint = operation => db.transaction(async tx => {
    await tx.exec("set local role mpp_serveur_essai");
    return operation(tx);
  });
  const valider = cle => restreint(async tx => {
    const { rows: [r] } = await tx.query("select mpp_essai.droits($1) as d", [cle]);
    assert.ok(r.d.administrer && !r.d.presence_personnelle && !r.d.demander_discord);
  });
  const nouveau = () => connecterIdentite(db, titulaire);
  try {
    await valider(initiale);
    await refuser(nouveau);
    await refuser(() => restreint(tx => connecterIdentite(tx, titulaire)));
    await refuser(() => restreint(tx => tx.query("select 1 from auth.sessions")));
    await refuser(() => restreint(tx => tx.query("select 1 from mpp_socle.proprietaire")));
    await db.query("update auth.mfa_amr_claims set updated_at=clock_timestamp() where session_id=$1",
      [titulaire.origine]);
    await refuser(() => valider(initiale), "P7101");
    const resultats = await concurrence(() => Promise.allSettled([nouveau(), nouveau()]));
    const succes = resultats.filter(r => r.status === "fulfilled");
    assert.equal(succes.length, 1);
    assert.equal(resultats.find(r => r.status === "rejected")?.reason.code, "42501");
    const cle = succes[0].value;
    await valider(cle);
    const { rows: [bilan] } = await db.query(`select membres=0 and presences=0 and lies=0
      and not exists(select from mpp_essai.profils)
      and (select count(*)=1 from mpp_essai.sessions where not revoquee) as ok from mpp_essai.statistiques`);
    assert.ok(bilan.ok);
    await db.query("delete from auth.sessions where id=$1", [titulaire.origine]);
    await refuser(() => valider(cle), "P7101");
    await refuser(nouveau);
    cle.fill(0);
    await db.query("update mpp_essai.sessions set revoquee=true where not revoquee");
    await db.query("select mpp_maintenance.piloter('fermer')");
    await db.query("select mpp_maintenance.verifier_pause()");
  } finally {
    initiale.fill(0);
    await charger("tests/preproduction/retrait.sql");
  }
}
