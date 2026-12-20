import test from "node:test";
import assert from "node:assert/strict";
import { creerRegistre } from "../parcours/registre.mjs";

test("deux changements en moins de 24 h, échéance prioritaire et double clic sans transfert indu", async () => {
  const essais = await creerRegistre();
  const { joueur, officier } = essais;
  async function faire(acteur, action, donnees = {}, status = 200) {
    const rep = await acteur.traiter({ action, ...donnees });
    assert.equal(rep.status, status, action);
    return rep.body;
  }
  async function approuver(type, choix = {}) {
    const d = (await faire(officier, "lire")).demandes.find(x => x.type === type);
    assert.ok(d, type);
    await faire(officier, "valider", { id: d.id, ...choix });
  }
  async function remplacer(retour) {
    await essais.depart();
    let vue = await faire(joueur, "reconnexion");
    if (retour) {
      await faire(joueur, "retour");
      await approuver("retour");
      vue = await faire(joueur, "reconnexion");
    }
    const { dossier, tentative } = vue.changement;
    await faire(joueur, "proposer", { dossier, tentative });
    await approuver("principal");
    return (await faire(joueur, "reconnexion")).changement;
  }
  try {
    await faire(joueur, "wot");
    await faire(joueur, "inscrire");
    await approuver("compte", { grade: 4, strateur: false });
    await faire(joueur, "reconnexion");
    await faire(joueur, "secondaire");
    await approuver("secondaire");
    const premier = await remplacer(false);
    assert.equal(premier.minutes, 1440);
    await essais.avancer(3);
    const prioritaire = await remplacer(true);
    assert.equal(prioritaire.restants, 2);
    assert.equal(prioritaire.minutes, 1260);
    assert.notEqual(prioritaire.dossier, premier.dossier);
    await faire(joueur, "reconfirmer", { dossier: premier.dossier }, 409);
    const doublon = { dossier: prioritaire.dossier };
    const [rep] = await Promise.all([
      faire(joueur, "reconfirmer", doublon),
      faire(joueur, "reconfirmer", doublon, 409)
    ]);
    assert.equal(rep.changement.restants, 1);
    assert.equal(rep.changement.minutes, 1440);
    assert.equal(rep.joueur.pseudo, "Alpin");
    assert.equal(rep.joueur.grade, 9);
    assert.ok(rep.changement.creneaux.every(s => s.etat === "prevue"));
    const derniere = await faire(joueur, "reconfirmer", { dossier: rep.changement.dossier });
    assert.equal(derniere.changement.restants, 0);
    assert.equal(derniere.changement.phase, "termine");
  } finally {
    await essais.fermer();
  }
});
