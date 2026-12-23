// Transport fictif. Seuls des résultats de remise sont produits.
// Aucun texte de message ou identifiant de destinataire ne sort de la base
// hormis le profil opaque fourni au travailleur de cette simulation.
import assert from "node:assert/strict";

async function choix(joueur, message = { action: "lire" }, attendu = 200) {
  const { status, body } = await joueur.envoyer(message);
  assert.equal(status, attendu, "Statut de préférence incorrect");
  if (attendu !== 200) assert.deepEqual(Object.keys(body), ["erreur"]);
  return body.messages;
}

async function verifierEtat(db, sql) {
  const { rows } = await db.query(sql);
  assert.ok(rows.length === 1 && rows[0].ok, "État de remise incorrect");
}

const regler = (edition, actif) => ({ action: "messages", edition, actif });
async function modifier(joueur, actif) {
  const avant = await choix(joueur);
  assert.equal(avant.actif, !actif);
  const apres = await choix(joueur, regler(avant.edition, actif));
  assert.equal(apres.actif, actif);
  assert.ok(apres.edition !== avant.edition);
  return apres;
}

async function prelever(db) {
  const { rows } = await db.query("select * from mpp_socle.prelever_mp()");
  assert.ok(rows.length <= 1);
  return rows[0];
}

async function clore(db, lot, resultat, secondes = null, attendu = true) {
  const { rows } = await db.query("select mpp_socle.acquitter_mp($1,$2,$3) as ok",
    [lot.operation_id, resultat, secondes]);
  assert.equal(rows[0].ok, attendu);
}

async function sansRemise(db) {
  assert.ok(!(await prelever(db)), "Remise non sollicitée ou répétée");
}

function verifier(lot, nature, rappel, minutes) {
  assert.ok(lot?.operation_id && lot.destinataire);
  assert.deepEqual(Object.keys(lot).sort(), ["destinataire", "minutes", "nature", "operation_id", "rappel"]);
  assert.deepEqual([lot.nature, lot.rappel, lot.minutes], [nature, rappel, minutes]);
}

async function retourArriere(db, controle) {
  const retour = new Error("Annulation volontaire du contrôle");
  await assert.rejects(() => db.transaction(async tx => {
    await controle(tx);
    throw retour;
  }), e => e === retour);
}

async function consentement(db, premier, second, admin) {
  assert.equal(await choix(admin), undefined);
  const a = await choix(premier);
  assert.deepEqual(Object.keys(a).sort(), ["actif", "edition"]);
  assert.equal(a.actif, false);
  assert.equal((await choix(second)).actif, false);
  const action = regler(a.edition, true);
  await choix(premier, { ...action, profil: 2 }, 400);
  await choix(premier, { ...action, actif: "oui" }, 400);
  await choix(second, action, 409);
  await choix(admin, action, 403);
  const actif = await modifier(premier, true);
  await choix(premier, action, 409);
  await modifier(premier, false);
  await choix(premier, regler(actif.edition, true), 409);
  await modifier(premier, true);
  await verifierEtat(db, `select count(*)=6 and count(*) filter(where autorise)=1 as ok from mpp_socle.accords`);
  await verifierEtat(db, `select bool_and(not has_function_privilege(r, f.oid, 'execute')) as ok
    from unnest(array['anon','authenticated','service_role']) r cross join pg_proc f
    where f.pronamespace='mpp_socle'::regnamespace`);
}

export function piloteRemises(db, concurrence) {
  let destinataire;
  return async (phase, serveur, admin) => {
    const [premier, second] = serveur.clan;
    if (phase === "accord") {
      await consentement(db, premier, second, admin);
    } else if (phase === "depart") {
      await verifierEtat(db, "select count(*)=1 as ok from mpp_socle.remises");
      await retourArriere(db, async tx => {
        verifier(await prelever(tx), "remplacement", 0, 2880);
        await sansRemise(tx);
      });
      const prendre = () => Promise.all([prelever(db), prelever(db)]);
      const resultats = concurrence ? await concurrence(prendre) : [await prelever(db), await prelever(db)];
      const succes = resultats.filter(Boolean);
      assert.equal(succes.length, 1);
      const lot = succes[0];
      verifier(lot, "remplacement", 0, 2880);
      destinataire = lot.destinataire;
      await assert.rejects(() => clore(db, lot, "limite", 0), e => e.code === "22023");
      await clore(db, lot, "recu");
      await clore(db, lot, "recu", null, false);
      await sansRemise(db);
    } else if (phase === "veille") {
      const lot = await prelever(db);
      verifier(lot, "remplacement", 24, 1440);
      await retourArriere(db, async tx => {
        let courant = lot;
        for (let i = 1; i <= 4; i++) {
          await clore(tx, courant, "limite", 1);
          await tx.query("update mpp_essai.horloge set utile=utile+interval '1 second'");
          if (i < 4) {
            courant = await prelever(tx);
            assert.ok(courant?.operation_id);
          }
        }
        await sansRemise(tx);
      });
      await clore(db, lot, "limite", 60);
      await sansRemise(db);
      await retourArriere(db, async tx => {
        await tx.query("update mpp_essai.horloge set utile=utile+interval '60 seconds'");
        const reprise = await prelever(tx);
        verifier(reprise, "remplacement", 24, 1439);
        await clore(tx, lot, "recu", null, false);
        await clore(tx, reprise, "refus");
        await sansRemise(tx);
      });
    } else if (phase === "derniere") {
      // Un H-24 reporté ne part pas en doublon avec H-4.
      const lot = await prelever(db);
      verifier(lot, "remplacement", 4, 240);
      await clore(db, lot, "refus");
      await sansRemise(db);
    } else if (phase === "confirmation") {
      assert.equal((await choix(premier)).actif, true);
      assert.equal((await choix(second)).actif, false);
      // Sans accord initial, aucun des quatre avis précédents du second
      // membre ne doit être transmis lors de son inscription aux MP.
      await modifier(second, true);
      await verifierEtat(db, "select count(*)=4 and count(*) filter(where statut='attente')=1 as ok from mpp_socle.remises");
    } else if (phase === "pause") {
      await sansRemise(db);
      await verifierEtat(db, "select count(*)=1 as ok from mpp_socle.remises where statut='attente'");
    } else if (phase === "douze") {
      // L'avis initial du premier membre a été dépassé pendant la pause.
      await modifier(second, false);
      await modifier(second, true);
      const rappel = await prelever(db);
      verifier(rappel, "confirmation", 12, 720);
      assert.ok(rappel.destinataire === destinataire);
      await clore(db, rappel, "incertain");
      await sansRemise(db);
      await assert.rejects(() => db.query("select mpp_socle.verifier_files()"), e => e.code === "P6207");
    } else if (phase === "deux") {
      await retourArriere(db, async tx => {
        await tx.query("delete from mpp_essai.liaisons");
        await sansRemise(tx);
        await verifierEtat(tx, "select count(*)=0 as ok from mpp_socle.accords");
      });
      const a = await prelever(db);
      const b = await prelever(db);
      for (const lot of [a, b]) verifier(lot, "confirmation", 2, 120);
      assert.ok(a.destinataire !== b.destinataire);
      await clore(db, a, "recu");
      // Le dernier envoi est interrompu avant retour du transport.
      await sansRemise(db);
    } else if (phase === "bilan") {
      await sansRemise(db);
      await verifierEtat(db, `select count(*)=8 and count(*) filter(where statut='confirmee')=2
        and count(*) filter(where statut='refusee')=1 and count(*) filter(where statut='annulee')=3
        and count(*) filter(where statut='a_verifier')=2 and bool_and(essai is null) as ok from mpp_socle.remises`);
      await assert.rejects(() => db.query("select mpp_socle.verifier_files()"), e => e.code === "P6207");
      const { rows } = await db.query("select cycle,phase,seuil from mpp_socle.remises where statut='a_verifier'");
      assert.equal(rows.length, 2);
      for (const { cycle, phase, seuil } of rows) {
        const arbitrer = async recu => (await db.query("select mpp_socle.arbitrer_mp($1,$2,$3,$4) as ok",
          [cycle, phase, seuil, recu])).rows[0].ok;
        assert.ok(await arbitrer(seuil === 12));
        assert.equal(await arbitrer(seuil !== 12), false);
      }
      await db.query("select mpp_socle.verifier_files()");
      await sansRemise(db);
    } else assert.fail("Étape de remise inattendue");
  };
}
