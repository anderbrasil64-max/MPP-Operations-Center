import test from "node:test";
import assert from "node:assert/strict";
import { creerRegistre } from "../parcours/registre.mjs";

test("la dérogation Strateur expire sur la session ouverte, même après un premier saut de l’horloge", async () => {
  const essais = await creerRegistre({ avecAdministration: true });
  const { joueur, administration } = essais;
  async function faire(acteur, action, options = {}, statut = 200) {
    const reponse = await acteur.traiter({ action, ...options });
    assert.equal(reponse.status, statut, action);
    return reponse.body;
  }
  try {
    await essais.synchroniser(9);
    await faire(joueur, "wot");
    await faire(joueur, "inscrire");
    const [fiche] = (await faire(administration, "lire")).demandes;
    const { membres: [membre] } = await faire(administration, "valider", { id: fiche.id, grade: 9, strateur: false });
    await essais.avancer(12);
    const { cible, version, wot, effectif } = membre;
    await faire(administration, "grade", { cible, version, wot, effectif, nature: "temporaire",
      grade: 4, strateur: true, motif: "Remplacement fictif", jours: 1 });
    await faire(joueur, "reconnexion");
    await essais.avancer(23);
    const avant = await faire(joueur, "lire");
    assert.equal(avant.joueur.grade, 4);
    assert.equal(avant.joueur.strateur, true);
    assert.equal(avant.competition.gestion, true);
    const regles = { revision: avant.competition.revision, ouverte: false, discord: true, portee: "competition" };
    await essais.avancer(1);
    // Utiliser directement la commande de l’ancien écran, avant toute actualisation.
    await faire(joueur, "regles", regles, 403);
    const apres = await faire(joueur, "lire");
    assert.equal(apres.joueur.grade, 9);
    assert.equal(apres.joueur.strateur, false);
    assert.equal(apres.competition.gestion, false);
    assert.ok(apres.competition.places.every(p => p.presents === undefined));
    assert.equal(apres.competition.ouverte, true);
    assert.equal((await faire(administration, "lire")).membres[0].effectif, 9);
  } finally {
    await essais.fermer();
  }
});

test("premiers officiers, dérogations, révocation, changements de grade et rôle technique séparé", async () => {
  const essais = await creerRegistre({ avecAdministration: true });
  const { joueur, officier, administration } = essais;
  async function faire(acteur, action, donnees = {}, status = 200) {
    const rep = await acteur.traiter({ action, ...donnees });
    assert.equal(rep.status, status, action);
    assert.doesNotMatch(JSON.stringify(rep.body), /[a-f0-9]{8}-[a-f0-9]{4}-|[a-f0-9]{64}|empreinte|mpp_essai/i);
    if (acteur !== administration) {
      assert.equal(rep.body.delais, undefined);
      assert.equal(rep.body.technique, undefined);
      assert.equal(rep.body.suivis, undefined);
    }
    return rep.body;
  }
  const lire = acteur => faire(acteur, "lire");
  function cible({ membres: [{ cible, version, wot, effectif }] }) {
    return { cible, version, wot, effectif };
  }
  try {
    const initial = await lire(administration);
    assert.deepEqual(initial.stats, [1, 1, 0]);
    assert.deepEqual(initial.competition.comptes, []);
    assert.deepEqual(initial.delais.rappels, [24, 4, 12, 2]);
    assert.equal(initial.delais.heures_confirmation, 24);
    assert.equal(initial.delais.jours_conservation, 90);
    await faire(administration, "presence", { index: 0, choix: "Guide", ancien: null, revision: 2 }, 403);
    await faire(joueur, "lire", { technique: true }, 400);
    await faire(officier, "lire", { direction: true }, 400);
    await essais.synchroniser(3);
    await faire(joueur, "wot");
    await faire(joueur, "inscrire");
    assert.deepEqual((await lire(officier)).demandes, []);
    const [fiche] = (await lire(administration)).demandes;
    const choix = { id: fiche.id, grade: 3, strateur: false };
    await faire(officier, "valider", choix, 409);
    const actif = await faire(administration, "valider", choix);
    assert.deepEqual(actif.stats, [2, 2, 0]);
    assert.equal((await faire(joueur, "reconnexion")).joueur.grade, 3);

    const derogation = { ...cible(actif), nature: "temporaire", grade: 2,
      motif: "Remplacement fictif", jours: 1, strateur: false };
    await faire(officier, "grade", derogation, 403);
    await faire(administration, "grade", { ...derogation, motif: "  " }, 400);
    const derogee = await faire(administration, "grade", derogation);
    assert.equal(derogee.membres[0].effectif, 2);
    await faire(administration, "grade", derogation, 409);
    assert.equal((await lire(joueur)).reconnexion, true);
    assert.equal((await faire(joueur, "reconnexion")).joueur.grade, 2);
    await faire(administration, "grade", { ...cible(derogee), nature: "retrait", grade: null,
      motif: "Mission terminée", jours: null, strateur: false });
    assert.equal((await faire(joueur, "reconnexion")).joueur.grade, 3);

    await essais.synchroniser(9);
    const soldat = await faire(joueur, "reconnexion");
    assert.equal(soldat.joueur.grade, 9);
    assert.equal(soldat.competition.gestion, false);
    assert.ok(soldat.competition.places.every(p => p.presents === undefined));
    await essais.synchroniser(4);
    assert.equal((await lire(joueur)).joueur.grade, 9);
    const promo = { ...cible(await lire(officier)), nature: "promotion", grade: 4, jours: null,
      motif: "Promotion vérifiée", strateur: true };
    await faire(officier, "grade", promo);
    const nouveau = await faire(joueur, "reconnexion");
    assert.equal(nouveau.joueur.grade, 4);
    assert.equal(nouveau.joueur.strateur, true);

    const d = { version: 1, changement: 40, confirmation: 20, conservation: 15,
      geler: true, silence: true, rappels: [12, 2] };
    await faire(officier, "delais", d, 403);
    await faire(administration, "delais", d);
    await faire(administration, "delais", d, 409);
    const membre = cible(await lire(administration));
    await faire(officier, "suspension", membre, 403);
    const suspendu = await faire(administration, "suspension", membre);
    assert.equal(suspendu.suivis[0].a_revoir, false);
    assert.deepEqual(suspendu.stats, [1, 1, 0]);
    await essais.avancer(15 * 24);
    assert.equal((await lire(administration)).suivis[0].a_revoir, true);
    assert.equal((await lire(joueur)).suspension, true);
    await faire(joueur, "retour");
    const [retour] = (await lire(officier)).demandes;
    await faire(officier, "valider", { id: retour.id });
    assert.equal((await faire(joueur, "reconnexion")).joueur.grade, 4);
    assert.deepEqual((await lire(officier)).stats, [2, 2, 0]);
  } finally {
    await essais.fermer();
  }
});
