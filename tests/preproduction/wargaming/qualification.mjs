import assert from "node:assert/strict";
import { demarrerPreproduction } from "../serveur.mjs";
import { dossierInscription } from "./inscription.mjs";

// Pilote à deux canaux indépendants sur PostgreSQL jetable. Les commandes
// HTTP ne savent jamais choisir le compte, le clan ou le rang du candidat.
export async function qualifierInscription(
  constat,
  authentifier,
  { refus = false, relire } = {},
) {
  const dossier = dossierInscription(constat, Date.now, relire);
  const banc = await demarrerPreproduction(undefined, {
    adhesion: dossier.adhesion,
  });
  const { joueur, officier } = banc;
  const faire = async (canal, action, statut = 200, donnees = {}) => {
    const rep = await canal.envoyer({ action, ...donnees });
    assert.equal(rep.status, statut, action + " · statut " + rep.status);
    return rep.body;
  };
  try {
    await faire(joueur, "wot", 403);
    await faire(joueur, "inscrire", 409);
    await faire(joueur, "wot", 400, { grade: 1 });
    await authentifier(dossier.verifierMembre, "compte");
    const debut = await faire(joueur, "wot");
    assert.equal(debut.joueur.grade, 11);
    assert.equal(debut.joueur.wot, constat.rang);
    assert.equal(debut.joueur.compte, "preuve");
    await faire(joueur, "inscrire", 400, { pseudo: "Autre" });
    await faire(joueur, "inscrire", 400, { grade: 1 });
    const envois = await Promise.all([
      joueur.envoyer({ action: "inscrire" }),
      joueur.envoyer({ action: "inscrire" }),
    ]);
    assert.deepEqual(envois.map((r) => r.status).sort(), [200, 409]);
    const attente = await faire(joueur, "lire");
    assert.equal(attente.joueur.compte, "attente");
    assert.equal(attente.joueur.grade, 11);
    assert.equal(attente.competition, undefined);
    await faire(joueur, "reconnexion", 403);
    await faire(joueur, "verifier", 403);
    const decideur = constat.rang === 1
      ? await banc.connecterProprietaire()
      : officier;
    const vue = await faire(decideur, "lire");
    assert.equal(vue.demandes.length, 1);
    const fiche = vue.demandes[0];
    assert.equal(fiche.type, "compte");
    assert.equal(fiche.grade, 11);
    assert.equal(fiche.wot, constat.rang);
    const choix = { id: fiche.id, grade: fiche.wot, strateur: false };
    await faire(joueur, "valider", 403, choix);
    if (refus) {
      await faire(decideur, "refuser", 200, {
        id: fiche.id,
        motif: "Essai de refus",
      });
      assert.equal((await faire(joueur, "lire")).joueur.compte, "refus");
      await faire(joueur, "reconnexion", 403);
      await faire(joueur, "wot", 403);
      return "refuse";
    }
    await faire(decideur, "valider", 200, choix);
    await faire(decideur, "valider", 409, choix);
    assert.equal((await faire(joueur, "lire")).reconnexion, true);
    await faire(joueur, "reconnexion", 403);
    await authentifier(dossier.verifierMembre, "reconnexion");
    const active = await faire(joueur, "reconnexion");
    assert.equal(active.joueur.compte, "valide");
    assert.equal(active.joueur.grade, constat.rang);
    assert.equal(active.joueur.discord, "nouveau");
    assert.ok(!active.technique);
    assert.equal(Boolean(active.revue || active.demandes), constat.rang <= 3);
    if (constat.rang === 11) {
      assert.equal(active.competition, undefined);
      assert.equal(active.secondaire, undefined);
    }
    await faire(joueur, "verifier");
    assert.equal((await faire(joueur, "lier")).joueur.discord, "attente");
    const discord = (await faire(decideur, "lire")).demandes.find((d) =>
      d.type === "discord"
    );
    assert.ok(discord);
    await faire(decideur, "valider", 200, { id: discord.id });
    assert.equal((await faire(joueur, "lire")).joueur.discord, "valide");
    await faire(joueur, "deconnexion");
    await faire(joueur, "lire", 401);
    return "valide";
  } finally {
    dossier.fermer();
    await banc.fermer();
  }
}
