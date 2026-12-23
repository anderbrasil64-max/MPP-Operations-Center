import test from "node:test";
import assert from "node:assert/strict";
import { baseIntegree, fichier } from "../preproduction/base.mjs";
import { demarrerPreproduction } from "../preproduction/serveur.mjs";

test("le rôle HTTP est isolé des 13 tables, sans privilège technique et retirable", async () => {
  const { db, retirer } = await baseIntegree();
  try {
    const verifierRole = operation => db.transaction(async tx => {
      await tx.exec("set local role mpp_serveur_essai");
      await operation(tx);
    });
    await verifierRole(async tx => {
      const { rows } = await tx.query("select rolcanlogin,rolsuper,rolbypassrls,rolcreaterole," +
        "has_schema_privilege(current_user,'mpp_essai','CREATE') as creation," +
        "has_table_privilege(current_user,'mpp_essai.profils','DELETE,TRUNCATE') as effacement," +
        "has_column_privilege(current_user,'mpp_essai.administration','active','UPDATE') as activation " +
        "from pg_roles where rolname=current_user");
      assert.equal(rows.length, 1);
      assert.ok(Object.values(rows[0]).every(valeur => valeur === false));
      const { rows: effets } = await tx.query("select count(*)::int as n from mpp_essai.effectif");
      assert.equal(effets[0].n, 0);
    });
    for (const sql of [
      "select count(*) from public.joueurs",
      "select count(*) from app_private.release_state",
      "update mpp_essai.administration set active=false",
      "update mpp_essai.administration set unique_ligne=true",
      "insert into mpp_essai.sessions(empreinte,technique,revision,expire_a) " +
        "values (sha256(gen_random_uuid()::text::bytea),true,1,now()+interval '1 minute')"
    ]) await assert.rejects(verifierRole(tx => tx.exec(sql)), { code: "42501" });

    await retirer();
    const absent = async () => {
      const { rows } = await db.query("select to_regrole('mpp_serveur_essai') is null as retire," +
        "not has_schema_privilege('authenticated','mpp_essai','USAGE') as prive");
      assert.deepEqual(rows[0], { retire: true, prive: true });
    };
    await absent();
    await fichier(db, "tests/preproduction/acces.sql");
    await retirer();
    await absent();
  } finally {
    await db.close();
  }
});

test("serveur local, session imposée, requêtes bornées et arrêt du port", async () => {
  const banc = await demarrerPreproduction();
  const racine = banc.origine + "/essai-mpp/";
  try {
    assert.match(banc.origine, /^http:\/\/127\.0\.0\.1:\d+$/);
    const page = await fetch(racine);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("cache-control"), "no-store");
    assert.match(page.headers.get("content-security-policy"), /connect-src 'self'/);
    await page.text();
    for (const nom of ["registre.mjs", "serveur.mjs", "acces.sql", "action?role=administration"]) {
      const rep = await fetch(racine + nom);
      assert.equal(rep.status, 404);
      await rep.text();
    }
    const appel = origin => fetch(racine + "action", {
      method: "POST", headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ action: "lire" })
    });
    const autre = await appel("https://origine.invalid");
    assert.equal(autre.status, 403);
    assert.equal(autre.headers.get("access-control-allow-origin"), null);
    assert.equal((await appel(banc.origine)).status, 401);
    const envoyer = banc.joueur.envoyer;
    assert.equal((await envoyer({ action: "lire", role: "administration" })).status, 400);
    assert.equal((await envoyer({ action: "lire", texte: "é".repeat(1100) })).status, 413);
    assert.equal((await envoyer({ action: "inscrire" })).status, 409);
    assert.equal((await envoyer({ action: "wot", grade: 1 })).status, 400);
    assert.equal((await envoyer({ action: "valider", id: 1 })).status, 403);
    const vue = (await envoyer({ action: "lire" })).body;
    assert.equal(vue.joueur.grade, 11);
    for (const champ of ["technique", "demandes", "stats", "delais", "competition"]) {
      assert.equal(Object.hasOwn(vue, champ), false);
    }
    const direction = await banc.connecterProprietaire();
    direction.revoquer();
    assert.equal((await direction.envoyer({ action: "lire" })).status, 401);
    assert.equal((await banc.officier.envoyer({ action: "lire" })).status, 200);
  } finally {
    await banc.fermer();
  }
  await assert.rejects(fetch(racine), { name: "TypeError" });
});

test("HTTP, hiérarchie WoT, deux décisions simultanées et réactivation sans ancien droit", async () => {
  const banc = await demarrerPreproduction();
  const faire = acteur => async (action = "lire", params = {}, statut = 200) => {
    const rep = await acteur.envoyer({ action, ...params });
    assert.equal(rep.status, statut, action);
    return rep.body;
  };
  const joueur = faire(banc.joueur);
  const chef = faire(banc.officier);
  try {
    const direction = await banc.connecterProprietaire();
    const admin = faire(direction);
    await banc.synchroniser(3);
    assert.deepEqual((await admin()).stats, [1, 1, 0]);
    assert.equal((await joueur("wot")).joueur.grade, 11);
    assert.equal((await joueur("inscrire")).joueur.compte, "attente");
    await joueur("verifier", {}, 403);
    const [fiche] = (await admin()).demandes;
    assert.equal((await chef()).demandes.length, 0);
    const accord = { action: "valider", id: fiche.id, grade: 3, strateur: false };
    await chef("valider", accord, 409);
    const resultats = await Promise.all([direction.envoyer(accord), direction.envoyer(accord)]);
    assert.deepEqual(resultats.map(r => r.status).sort(), [200, 409]);
    assert.equal((await joueur("reconnexion")).joueur.grade, 3);
    assert.deepEqual((await admin()).stats, [2, 2, 0]);
    await banc.synchroniser(9);
    assert.equal((await joueur("reconnexion")).joueur.grade, 9);
    const grade = (await admin()).membres[0];
    await admin("grade", { cible: grade.cible, version: grade.version, wot: grade.wot, effectif: grade.effectif,
      nature: "temporaire", grade: 4, strateur: true, jours: 1, motif: "Renfort fictif" });
    assert.ok((await joueur("reconnexion")).joueur.strateur);
    await joueur("verifier");
    await joueur("lier");
    const [ancienne] = (await chef()).demandes;
    const { cible, version, wot, effectif } = (await admin()).membres[0];
    await admin("suspension", { cible, version, wot, effectif });
    assert.deepEqual((await admin()).stats, [1, 1, 0]);
    await banc.avancer(0, true);
    await banc.avancer(24, true);
    await joueur("retour", {}, 409);
    await banc.avancer(0);
    await joueur("retour");
    const [retour] = (await chef()).demandes;
    await chef("valider", { id: retour.id });
    const actif = await joueur("reconnexion");
    assert.equal(actif.joueur.grade, 9);
    assert.equal(actif.joueur.strateur, false);
    assert.equal(actif.competition.gestion, false);
    assert.equal(actif.joueur.alias, undefined);
    await chef("valider", { id: ancienne.id }, 409);
    await joueur("lier", {}, 409);
    await joueur("verifier");
    await joueur("lier");
    const [nouvelle] = (await chef()).demandes;
    await chef("valider", { id: nouvelle.id });
    assert.equal((await joueur()).joueur.discord, "valide");
    assert.deepEqual((await admin()).stats, [2, 2, 1]);
  } finally {
    await banc.fermer();
  }
});
