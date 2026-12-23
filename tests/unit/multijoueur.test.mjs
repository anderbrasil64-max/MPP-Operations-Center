import test from "node:test";
import assert from "node:assert/strict";
import { demarrerPreproduction } from "../preproduction/serveur.mjs";
import { creerRegistre } from "../parcours/registre.mjs";

function client(canal) {
  return async (action = "lire", champs = {}, attendu = 200) => {
    const rep = await canal.envoyer({ action, ...champs });
    assert.equal(rep.status, attendu, action + " · " + (rep.body.erreur || "réponse reçue"));
    assert.doesNotMatch(JSON.stringify(rep.body), /[a-f0-9]{8}-[a-f0-9]{4}-|[a-f0-9]{64}|empreinte|mpp_essai/i);
    if (attendu !== 200) assert.deepEqual(Object.keys(rep.body), ["erreur"]);
    return rep.body;
  };
}

async function duo(t, rang = 4) {
  const banc = await demarrerPreproduction();
  t.after(() => banc.fermer());
  const alpin = client(banc.joueur);
  const aurore = client(banc.coequipier);
  const guide = client(banc.officier);
  const direction = await banc.connecterProprietaire();
  const admin = client(direction);
  await banc.synchroniser(rang);
  await Promise.all([alpin, aurore].map(async joueur => {
    await joueur("wot");
    assert.equal((await joueur("inscrire")).joueur.grade, 11);
  }));
  const demandes = (await admin()).demandes;
  assert.equal(demandes.length, 2);
  assert.notEqual(demandes[0].id, demandes[1].id);
  function choix(pseudo) {
    const fiche = demandes.find(d => d.pseudo === pseudo);
    return { id: fiche.id, grade: fiche.wot, strateur: false };
  }
  return { banc, alpin, aurore, guide, admin, choix, direction };
}

function cible(membre) {
  const { cible, version, wot, effectif } = membre;
  return { cible, version, wot, effectif };
}

test("deux profils identiques en rang et révision, une décision par dossier et suspension ciblée", async t => {
  const { banc, alpin, aurore, guide, admin, choix, direction } = await duo(t, 9);
  const demande = { action: "valider", ...choix("Aurore") };
  const course = await Promise.all([banc.officier.envoyer(demande), direction.envoyer(demande)]);
  assert.deepEqual(course.map(r => r.status).sort(), [200, 409]);
  assert.equal((await alpin()).joueur.compte, "attente");
  await guide("valider", choix("Aurore"), 409);
  await guide("valider", choix("Alpin"));
  await Promise.all([alpin("reconnexion"), aurore("reconnexion")]);
  await Promise.all([alpin("verifier"), aurore("verifier")]);
  await Promise.all([alpin("lier"), aurore("lier")]);
  const { membres, demandes, stats } = await admin();
  assert.deepEqual(stats, [3, 3, 0]);
  assert.deepEqual(demandes.map(d => d.alias), ["alpin.test", "aurore.test"]);
  const [un, deux] = membres.map(cible);
  assert.notEqual(un.cible, deux.cible);
  assert.deepEqual({ ...un, cible: deux.cible }, deux);
  await admin("suspension", { ...deux, cible: undefined }, 409);
  await admin("suspension", { ...deux, cible: demandes[1].id }, 409);
  await aurore("suspension", un, 403);
  const suspendu = await admin("suspension", deux);
  assert.deepEqual(suspendu.suivis.map(s => s.pseudo), ["Aurore"]);
  await admin("suspension", deux, 409);
  await guide("valider", { id: demandes[1].id }, 409);
  assert.equal((await aurore()).suspension, true);
  await aurore("secondaire", {}, 403);
  await guide("valider", { id: demandes[0].id });
  assert.equal((await alpin()).joueur.discord, "valide");
  assert.deepEqual((await guide()).stats, [2, 2, 1]);
  await aurore("retour");
  const [retour] = (await guide()).demandes;
  await guide("valider", { id: retour.id });
  assert.equal((await aurore("reconnexion")).joueur.alias, undefined);
  await admin("suspension", deux, 409);
  assert.deepEqual((await admin()).stats, [3, 3, 1]);
});

test("l’officier joueur valide un autre profil, jamais le sien, et perd ses droits immédiatement", async t => {
  const { banc, alpin, aurore, guide, admin, choix, direction } = await duo(t, 3);
  assert.deepEqual((await guide()).demandes.map(d => d.pseudo), ["Aurore"]);
  await admin("valider", choix("Alpin"));
  const officier = await alpin("reconnexion");
  assert.deepEqual(officier.demandes.map(d => d.pseudo), ["Aurore"]);
  assert.equal(officier.technique, undefined);
  assert.equal(officier.delais, undefined);
  await alpin("valider", choix("Aurore"));
  await aurore("reconnexion");
  await alpin("verifier");
  await alpin("lier");
  await aurore("verifier");
  await aurore("lier");
  const [propre, autre] = (await admin()).demandes;
  assert.deepEqual((await alpin()).demandes.map(d => d.id), [autre.id]);
  await alpin("valider", { id: propre.id }, 409);
  await guide("valider", { id: propre.id }, 409);
  await aurore("valider", { id: autre.id }, 403);
  await banc.synchroniser(9);
  await alpin("valider", { id: autre.id }, 403);
  assert.equal((await alpin()).reconnexion, true);
  assert.equal((await alpin("reconnexion")).demandes, undefined);
  await alpin("valider", { id: autre.id }, 403);
  assert.equal((await aurore()).joueur.discord, "attente");
  await guide("valider", { id: autre.id });
  assert.equal((await aurore()).joueur.discord, "valide");
  direction.revoquer();
  await admin("valider", { id: propre.id }, 401);
  assert.equal((await alpin()).joueur.discord, "attente");
});

test("deux changements de principal, planning et rappels individuels, aucun droit du secondaire transféré", async t => {
  const { banc, alpin, aurore, guide, choix } = await duo(t);
  await Promise.all([guide("valider", choix("Alpin")), guide("valider", choix("Aurore"))]);
  await Promise.all([alpin, aurore].map(async joueur => {
    await joueur("reconnexion");
    await joueur("verifier");
    await joueur("lier");
    await joueur("secondaire");
  }));
  for (const d of (await guide()).demandes) await guide("valider", { id: d.id });
  const a = await alpin();
  const b = await aurore();
  assert.deepEqual(a.competition.comptes.map(j => j.nom), ["Alpin", "Sommet"]);
  assert.deepEqual(b.competition.comptes.map(j => j.nom), ["Aurore", "Glacier"]);
  assert.equal(b.competition.gestion, false);
  assert.equal(b.demandes, undefined);
  assert.doesNotMatch(JSON.stringify(b), /Alpin|Sommet|alpin\.test/);
  const place = { index: 0, ancien: null, revision: a.competition.revision };
  await aurore("presence", { ...place, choix: "Sommet" }, 403);
  await alpin("presence", { ...place, choix: "Aurore" }, 403);
  await Promise.all([alpin("presence", { ...place, choix: "Alpin" }),
    aurore("presence", { ...place, choix: "Aurore" })]);
  assert.deepEqual((await guide()).competition.places[0].presents.map(p => p.nom).sort(), ["Alpin", "Aurore"]);
  assert.equal((await aurore()).competition.places[0].presents, undefined);
  assert.deepEqual((await guide()).stats, [3, 3, 2]);
  await banc.depart();
  await banc.avancer(1);
  await banc.depart(false, 1);
  const x = (await alpin("reconnexion")).changement;
  const y = (await aurore("reconnexion")).changement;
  assert.notEqual(x.dossier, y.dossier);
  await aurore("proposer", { dossier: x.dossier, tentative: y.tentative }, 409);
  await alpin("proposer", { dossier: x.dossier, tentative: x.tentative });
  await aurore("proposer", { dossier: y.dossier, tentative: y.tentative });
  const demandes = (await guide()).demandes;
  assert.deepEqual(demandes.map(d => d.candidat), ["Sommet", "Glacier"]);
  await guide("valider", { id: demandes[0].id });
  const premier = await alpin("reconnexion");
  assert.equal(premier.joueur.grade, 9);
  assert.equal((await aurore()).changement.phase, "examen");
  await banc.avancer(2);
  await guide("valider", { id: demandes[1].id });
  const second = await aurore("reconnexion");
  assert.equal(second.joueur.pseudo, "Glacier");
  assert.equal(second.joueur.grade, 9);
  assert.equal(second.competition.gestion, false);
  await aurore("reconfirmer", { dossier: premier.changement.dossier }, 409);
  await banc.avancer(10); // 23 h à Paris, H−12 pour Alpin et H−14 pour Aurore.
  const rappels = vue => vue.changement.messages.filter(m => m.phase === "confirmation" && m.seuil === 12);
  assert.equal(rappels(await alpin()).length, 1);
  assert.equal(rappels(await aurore()).length, 0);
  await alpin("reconfirmer", { dossier: premier.changement.dossier });
  await banc.avancer(2); // 1 h à Paris, le deuxième rappel doit attendre la fin du silence.
  assert.equal(rappels(await aurore()).length, 0);
  await banc.avancer(7);
  await banc.avancer(0);
  assert.equal(rappels(await aurore()).length, 1);
  await banc.avancer(5);
  assert.equal((await alpin()).changement.phase, "termine");
  assert.equal((await aurore()).changement.phase, "expire");
  assert.deepEqual((await guide()).competition.places[0].presents.map(p => p.nom), ["Sommet"]);
});

test("une révocation avant la fin d’une décision annule la transaction et préserve le dossier", async t => {
  const registre = await creerRegistre({ preproduction: true, avecAdministration: true });
  t.after(() => registre.fermer());
  await registre.joueur.traiter({ action: "wot" });
  await registre.joueur.traiter({ action: "inscrire" });
  const vue = () => registre.officier.traiter({ action: "lire" });
  const [d] = (await vue()).body.demandes;
  const choix = { action: "valider", id: d.id, grade: 4, strateur: true };
  let lectures = 0;
  assert.equal((await registre.administration.traiter(choix, () => ++lectures === 1)).status, 401);
  assert.equal(lectures, 2);
  assert.deepEqual((await vue()).body.demandes, [d]);
  assert.equal((await registre.officier.traiter(choix)).status, 200);
  assert.deepEqual((await vue()).body.stats, [2, 2, 0]);
});
