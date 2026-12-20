import assert from "node:assert/strict";
import test from "node:test";
import { creerRegistre } from "../parcours/registre.mjs";

test("le registre SQL isole les acteurs, les preuves et les essais de décision", async () => {
  const essai = await creerRegistre();
  async function traiter(acteur, action, parametres = {}, attendu = 200) {
    const rep = await acteur.traiter({ action, ...parametres });
    assert.equal(rep.status, attendu, action);
    assert.doesNotMatch(JSON.stringify(rep.body), /[a-f0-9]{8}-[a-f0-9]{4}-|[a-f0-9]{64}|empreinte|mpp_essai/i);
    if (attendu !== 200) assert.deepEqual(Object.keys(rep.body), ["erreur"]);
    return rep.body;
  }
  const { joueur, officier } = essai;
  try {
    await traiter(joueur, "lire", { officier: true }, 400);
    await traiter(joueur, "depart", {}, 403);
    await traiter(joueur, "reconnexion", {}, 403);
    await traiter(officier, "wot", {}, 403);
    await traiter(joueur, "wot", { grade: 1 }, 400);
    await traiter(joueur, "wot");
    await traiter(joueur, "inscrire");
    await traiter(joueur, "verifier", {}, 403);
    const [fiche] = (await traiter(officier, "lire")).demandes;
    const choix = { id: fiche.id, grade: 4, strateur: true };
    await traiter(joueur, "valider", choix, 403);
    await traiter(officier, "valider", { ...choix, grade: 2, strateur: false }, 400);
    await traiter(officier, "valider", { ...choix, grade: 9 }, 400);
    await traiter(officier, "refuser", { id: fiche.id, motif: "  " }, 400);
    await traiter(officier, "refuser", { id: fiche.id, motif: "Vérifier le compte" });
    assert.equal((await traiter(joueur, "lire")).joueur.motif, "Vérifier le compte");
    await traiter(joueur, "wot");
    await traiter(joueur, "inscrire");
    await traiter(officier, "valider", choix, 409);
    const [nouvelle] = (await traiter(officier, "lire")).demandes;
    const decision = { id: nouvelle.id, grade: 11, strateur: false };
    await Promise.all([
      traiter(officier, "valider", decision),
      traiter(officier, "valider", decision, 409)
    ]);
    const validation = await traiter(joueur, "reconnexion");
    assert.equal(validation.joueur.grade, 11);
    assert.equal(validation.secondaire, undefined);
    assert.equal(validation.competition, undefined);
    await traiter(joueur, "presence", { index: 0, choix: "Alpin", ancien: null, revision: 2 }, 403);
    await traiter(joueur, "regles", { portee: "journee", ouverte: false, discord: false, revision: 2 }, 403);
    assert.equal(validation.joueur.alias, undefined);
    await traiter(joueur, "secondaire", {}, 403);
    await traiter(joueur, "lier", {}, 409);
    await traiter(joueur, "verifier");
    await traiter(joueur, "lier");
    await traiter(joueur, "verifier", {}, 409);
    const [liaison] = (await traiter(officier, "lire")).demandes;
    await traiter(officier, "valider", { id: liaison.id, grade: 1 }, 400);
    await traiter(officier, "valider", { id: liaison.id });
    assert.deepEqual((await traiter(officier, "lire")).stats, [2, 1, 1]);
    await essai.depart();
    await traiter(joueur, "reconfirmer", {}, 403);
    const vue = await traiter(joueur, "reconnexion");
    assert.equal(vue.changement.secondaireValide, false);
    await traiter(joueur, "proposer", { tentative: 0 }, 403);
    await essai.avancer(48);
    assert.equal((await traiter(joueur, "lire")).changement.phase, "hors_delai");
  } finally {
    await essai.fermer();
  }
});
