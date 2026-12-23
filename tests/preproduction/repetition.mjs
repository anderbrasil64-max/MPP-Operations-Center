// Répétition intégrale sur une seule base de test, de l’effectif vide au
// bilan après redémarrage. Toutes les décisions de joueurs passent par HTTP.
import assert from "node:assert/strict";
import { demarrerPreproduction } from "./serveur.mjs";
import { trousseSimulee } from "./identites.mjs";
import { avecCoupure } from "./interruption.mjs";
import { conserverBase } from "./verification-reprise.mjs";

const interdit = { status: 403 };
const lire = { action: "lire" };

async function vue(canal, message = lire, attendu = 200) {
  const { status, body } = await canal.envoyer(message);
  assert.equal(status, attendu, "Réponse inattendue pour " + message.action);
  if (attendu !== 200) assert.deepEqual(Object.keys(body), ["erreur"]);
  return body;
}

async function dossier(canal, type, pseudo) {
  const demandes = (await vue(canal)).demandes.filter(d => d.type === type && d.pseudo === pseudo);
  assert.equal(demandes.length, 1, "Dossier unique attendu · " + type);
  return demandes[0].id;
}

async function inscrire(joueur, pseudo, rang) {
  await vue(joueur, { action: "wot" });
  const attente = await vue(joueur, { action: "inscrire" });
  assert.equal(attente.joueur.pseudo, pseudo);
  assert.equal(attente.joueur.compte, "attente");
  assert.equal(attente.joueur.wot, rang);
  assert.equal(attente.joueur.grade, 11);
  assert.equal(attente.competition, undefined);
  assert.equal(attente.demandes, undefined);
  await vue(joueur, { action: "verifier" }, 403);
  await vue(joueur, { action: "reconnexion" }, 403);
}

async function valider(joueur, pseudo, decideur, grade, strateur = false) {
  const id = await dossier(decideur, "compte", pseudo);
  await vue(decideur, { action: "valider", id, grade, strateur });
  assert.ok((await vue(joueur)).reconnexion);
  const compte = (await vue(joueur, { action: "reconnexion" })).joueur;
  assert.equal(compte.grade, grade);
  assert.equal(compte.strateur, strateur);
  assert.equal(compte.discord, "nouveau");
}

async function lier(joueur, decideur, complice) {
  const { joueur: compte } = await vue(joueur, { action: "verifier" });
  assert.equal(compte.discord, "preuve");
  assert.equal((await vue(joueur, { action: "lier" })).joueur.discord, "attente");
  const id = await dossier(decideur, "discord", compte.pseudo);
  const action = { action: "valider", id };
  await vue(joueur, action, compte.grade <= 3 ? 409 : 403);
  if (complice) await vue(complice, action, 403);
  await vue(decideur, action);
  await vue(decideur, action, 409);
  assert.equal((await vue(joueur)).joueur.discord, "valide");
}

const place = (revision, index, choix) => ({ action: "presence", revision, index, choix, ancien: null });
const noms = feuille => feuille.presents.map(p => p.nom).sort();

async function constituerClan(serveur, admin) {
  const [alpin, aurore, guide, atlas, boreal, neve] = serveur.clan;
  const vide = await vue(admin);
  assert.ok(vide.technique);
  assert.deepEqual(vide.stats, [0, 0, 0]);
  assert.deepEqual(vide.membres, []);
  assert.equal(vide.competition, undefined);
  await vue(admin, { action: "inscrire" }, 403);
  await inscrire(guide, "Guide", 3);
  assert.deepEqual((await vue(admin)).stats, [0, 0, 0]);
  await valider(guide, "Guide", admin, 3);
  assert.deepEqual((await vue(guide)).stats, [1, 1, 0]);
  assert.equal((await vue(guide)).technique, undefined);

  for (const [joueur, nom, grade] of [[atlas, "Atlas", 1], [boreal, "Boréal", 2]]) {
    await inscrire(joueur, nom, grade);
    assert.deepEqual((await vue(guide)).demandes, []);
    const id = await dossier(admin, "compte", nom);
    await vue(guide, { action: "valider", id, grade, strateur: false }, 409);
    await valider(joueur, nom, admin, grade);
  }
  await lier(atlas, admin);
  await lier(boreal, atlas);
  await lier(guide, boreal);
  await inscrire(alpin, "Alpin", 4);
  await valider(alpin, "Alpin", guide, 4, true);
  await inscrire(aurore, "Aurore", 9);
  const id = await dossier(boreal, "compte", "Aurore");
  await vue(alpin, { action: "valider", id, grade: 9, strateur: false }, 403);
  await vue(boreal, { action: "valider", id, grade: 9, strateur: true }, 400);
  await valider(aurore, "Aurore", boreal, 11);
  await inscrire(neve, "Névé", 11);
  await valider(neve, "Névé", atlas, 11);
  await lier(neve, atlas, alpin);
  await lier(aurore, boreal);
  assert.deepEqual((await vue(admin)).stats, [6, 4, 5]);
  await vue(neve, { action: "secondaire" }, 403);
  assert.equal((await vue(neve)).competition, undefined);

  // La proposition WoT reste sans effet tant que l’officier n’a pas décidé.
  const membre = (await vue(boreal)).membres.find(m => m.pseudo === "Aurore");
  assert.equal(membre.effectif, 11);
  const { cible, version, wot, effectif } = membre;
  await vue(boreal, { action: "grade", cible, version, wot, effectif, nature: "promotion",
    grade: 9, motif: "Promotion de démonstration", jours: null, strateur: false });
  assert.ok((await vue(aurore)).reconnexion);
  assert.equal((await vue(aurore, { action: "reconnexion" })).joueur.grade, 9);
  const direction = await vue(admin);
  assert.equal(direction.membres.length, 6);
  assert.deepEqual(direction.stats, [6, 5, 5]);
}

async function organiser(serveur, admin, controle) {
  const [alpin, aurore, guide, atlas, boreal, neve] = serveur.clan;
  await serveur.creerCoupe(2);
  const initial = (await vue(alpin)).competition;
  assert.equal(initial.ouverte, false);
  assert.ok(initial.gestion);
  const regles = { action: "regles", revision: initial.revision, ouverte: true, discord: true, portee: "creneau" };
  await vue(aurore, regles, 403);
  const { competition } = await vue(alpin, regles);
  const { revision } = competition;
  assert.equal(competition.portee, "creneau");
  await vue(guide, regles, 409);
  await vue(neve, place(revision, 1, "Névé"), 403);
  await vue(admin, place(revision, 1, "Guide"), 403);
  await vue(aurore, place(revision, 1, "Alpin"), 403);
  await vue(guide, place(revision, 1, "Guide"));
  for (const [joueur, pseudo] of [[alpin, "Alpin"], [aurore, "Aurore"]]) {
    await vue(joueur, place(revision, 0, pseudo));
    await vue(joueur, place(revision, 1, pseudo));
    await vue(joueur, { action: "secondaire" });
  }
  const avant = (await vue(guide)).competition.places[1];
  assert.deepEqual(noms(avant), ["Alpin", "Aurore", "Guide"]);
  assert.deepEqual(avant.presents.filter(p => p.manque).map(p => p.nom), ["Alpin"]);
  await lier(alpin, guide);
  assert.ok((await vue(guide)).competition.places[1].presents.every(p => !p.manque));
  await vue(guide, { action: "valider", id: await dossier(guide, "secondaire", "Alpin") });
  const id = await dossier(atlas, "secondaire", "Aurore");
  assert.equal(await dossier(boreal, "secondaire", "Aurore"), id);
  const decider = () => Promise.all([atlas, boreal].map(c => c.envoyer({ action: "valider", id })));
  const resultats = controle ? await controle.mesurer("decider", "unique", decider) : await decider();
  assert.deepEqual(resultats.map(r => r.status).sort(), [200, 409]);
  const soldat = await vue(aurore, place(revision, 2, "Glacier"));
  assert.equal(soldat.joueur.grade, 9);
  assert.equal(soldat.competition.gestion, false);
  assert.ok(soldat.competition.places.every(c => !Object.hasOwn(c, "presents")));
  await vue(aurore, { ...regles, revision }, 403);
  await vue(alpin, { ...regles, revision, portee: "competition" }, 409);
  assert.equal((await vue(guide)).competition.revision, revision);
  assert.deepEqual((await vue(admin)).stats, [6, 5, 6]);
}

const changement = async joueur => (await vue(joueur)).changement;
const remplacement = ["remplacement-0", "remplacement-24", "remplacement-4"];
const confirmation = ["confirmation-0", ...remplacement];
const aDouze = ["confirmation-0", "confirmation-12", ...remplacement];
const aDeux = ["confirmation-0", "confirmation-12", "confirmation-2", ...remplacement];

function verifierDelai(c, phase, minutes, attendus) {
  assert.equal(c.phase, phase);
  assert.equal(c.minutes, minutes);
  assert.deepEqual(c.messages.map(m => m.phase + "-" + m.seuil).sort(), attendus);
}

async function remplacer(serveur, distribuer) {
  const [alpin, aurore, guide] = serveur.clan;
  const joueurs = [alpin, aurore];
  await serveur.avancer(2); // Le premier créneau est désormais passé.
  for (const [i, joueur] of joueurs.entries()) {
    await serveur.depart(false, i);
    const retour = await vue(joueur, { action: "reconnexion" });
    assert.equal(retour.joueur.grade, 11);
    assert.ok(retour.changement.secondaireValide);
    verifierDelai(retour.changement, "remplacement", 2880, remplacement.slice(0, 1));
  }
  await distribuer("depart", serveur);
  await serveur.avancer(24);
  await serveur.avancer(0);
  for (const joueur of joueurs) verifierDelai(await changement(joueur), "remplacement", 1440, remplacement.slice(0, 2));
  await distribuer("veille", serveur);
  await serveur.avancer(20);
  await distribuer("derniere", serveur);
  for (const joueur of joueurs) {
    const c = await changement(joueur);
    verifierDelai(c, "remplacement", 240, remplacement);
    await vue(joueur, { action: "proposer", dossier: c.dossier, tentative: c.tentative });
  }
  // L’attente d’un officier ne doit pas consommer les quatre heures restantes.
  await serveur.avancer(26);
  for (const [joueur, avant, apres] of [[alpin, "Alpin", "Sommet"], [aurore, "Aurore", "Glacier"]]) {
    verifierDelai(await changement(joueur), "examen", 240, remplacement);
    await vue(guide, { action: "valider", id: await dossier(guide, "principal", avant) });
    assert.ok((await vue(joueur)).reconnexion);
    const nouveau = await vue(joueur, { action: "reconnexion" });
    assert.equal(nouveau.joueur.pseudo, apres);
    assert.equal(nouveau.joueur.grade, 9);
    assert.equal(nouveau.joueur.strateur, false);
    assert.equal(nouveau.joueur.discord, "valide");
    assert.equal(nouveau.competition.gestion, false);
    assert.equal(nouveau.changement.creneaux.length, 1);
    verifierDelai(nouveau.changement, "confirmation", 1440, confirmation);
    await vue(joueur, place(nouveau.competition.revision, 3, apres), 409);
  }
  const feuille = (await vue(guide)).competition.places[1];
  assert.deepEqual(noms(feuille), ["Alpin", "Aurore", "Guide"]);
  assert.deepEqual(feuille.presents.filter(p => p.confirmer).map(p => p.nom).sort(), ["Alpin", "Aurore"]);
}

async function interrompre(serveur, admin, couper) {
  const [sommet, glacier, guide] = serveur.clan;
  await serveur.signalerDoublePerte();
  await vue(admin, lire, 401);
  // L’opération est validée en base mais sa réponse est perdue.
  await couper(serveur.utiliserReserve);
  await assert.rejects(serveur.connecterProprietaire(), interdit);
  await serveur.avancer(12, true);
  for (const heures of [0, 48]) {
    await serveur.avancer(heures, true);
    for (const joueur of [sommet, glacier]) {
      const { pause, changement: c } = await vue(joueur);
      assert.ok(pause);
      verifierDelai(c, "confirmation", 720, confirmation);
      await vue(joueur, { action: "reconfirmer", dossier: c.dossier }, 409);
    }
    await vue(guide, place((await vue(guide)).competition.revision, 3, "Guide"), 409);
    await assert.rejects(serveur.reprendreRecuperation(), { status: 409 });
  }
}

async function reconnecter(serveur, db) {
  const sansSession = async () => {
    const { rows } = await db.query("select not exists(select from mpp_essai.sessions where not revoquee) as ferme");
    assert.ok(rows[0].ferme);
  };
  await sansSession();
  await assert.rejects(serveur.utiliserReserve(), interdit);
  await serveur.reprendreRecuperation();
  await assert.rejects(serveur.reprendreRecuperation(), interdit);
  await sansSession();
  const admin = await serveur.connecterProprietaire();
  for (const [i, canal] of serveur.clan.entries()) {
    const avant = await vue(canal);
    assert.ok(avant.reconnexion);
    assert.equal(avant.demandes, undefined);
    const apres = await vue(canal, { action: "reconnexion" });
    assert.equal(apres.technique, undefined);
    assert.equal(apres.joueur.grade, [9, 9, 3, 1, 2, 11][i]);
    assert.equal(apres.joueur.discord, "valide");
  }
  return admin;
}

async function terminer(serveur, admin, observer, confirmer, distribuer) {
  const [sommet, glacier, guide] = serveur.clan;
  for (const [heures, minutes, attendus] of [[0, 720, aDouze], [10, 120, aDeux]]) {
    await serveur.avancer(heures);
    await serveur.avancer(0);
    for (const joueur of [sommet, glacier]) verifierDelai(await changement(joueur), "confirmation", minutes, attendus);
    await distribuer(minutes === 720 ? "douze" : "deux", serveur);
  }
  await observer("rappels", serveur, admin);
  const accord = { action: "reconfirmer", dossier: (await changement(sommet)).dossier };
  await confirmer(sommet, accord);
  assert.equal((await changement(sommet)).phase, "termine");
  await vue(sommet, accord, 409);
  await serveur.avancer(1);
  const attente = await changement(glacier);
  verifierDelai(attente, "confirmation", 60, aDeux);
  await serveur.avancer(1);
  await serveur.avancer(0);
  verifierDelai(await changement(glacier), "expire", 0, aDeux);
  await vue(glacier, { action: "reconfirmer", dossier: attente.dossier }, 409);
  const { places } = (await vue(guide)).competition;
  assert.deepEqual(noms(places[1]), ["Guide", "Sommet"]);
  assert.ok(places[1].presents.every(p => !p.manque && !p.confirmer));
  assert.deepEqual(noms(places[2]), ["Glacier"]);
  assert.deepEqual(noms(places[3]), []);
  const direction = await vue(admin);
  assert.deepEqual(direction.stats, [6, 5, 6]);
  assert.deepEqual(direction.membres.map(m => m.pseudo).sort(), ["Atlas", "Boréal", "Glacier", "Guide", "Névé", "Sommet"]);
  assert.deepEqual(direction.demandes, []);
  assert.deepEqual(direction.competition.comptes, []);
  await observer("fin", serveur, admin);
}

async function bilan(db) {
  const { rows: [resultat] } = await db.query(`
    select
      (select count(*)=1 and bool_and(active) from mpp_essai.administration) as direction,
      (select count(*)=6 and bool_and(etat='actif') from mpp_essai.profils) as joueurs,
      (select count(*)=8 and count(*) filter(where principal)=6 from mpp_essai.jeux) as comptes,
      (select count(*)=14 and bool_and(etat='validee') from mpp_essai.demandes) as demandes,
      (select count(*)=2 and bool_and(accepte and not par_admin) from mpp_essai.examens) as changements,
      (select count(*)=2 and count(*) filter(where phase='termine')=1
        and count(*) filter(where phase='expire')=1 from mpp_essai.cycles) as echeances,
      (select count(*)=12 and count(distinct (cycle,phase,seuil))=12 from mpp_essai.mp_simules) as messages,
      (select count(*)=6
        and count(*) filter(where debut<=instant and etat='prevue' and cycle is null)=2
        and count(*) filter(where debut>instant and etat='confirmee' and cycle is not null)=1
        and count(*) filter(where debut>instant and etat='annulee' and cycle is not null)=1
        and count(*) filter(where debut>instant and etat='prevue' and cycle is null)=2
        from mpp_essai.disponibilites cross join mpp_essai.horloge) as presences,
      not exists(select from mpp_essai.sessions where not revoquee) as deconnexion`);
  for (const [controle, conforme] of Object.entries(resultat)) assert.equal(conforme, true, controle);
}

export async function verifierRepetition(db, {
  controle, observer = async () => {}, distribuer = async () => {}, confirmer = vue, socle, trousse = trousseSimulee({ reserve: true })
} = {}) {
  const base = conserverBase(db);
  const { fabrique, couper } = avecCoupure(base);
  const debut = await demarrerPreproduction(fabrique, { repetition: true, trousse, socle });
  try {
    const admin = await debut.connecterProprietaire();
    await constituerClan(debut, admin);
    await organiser(debut, admin, controle);
    await observer("inscriptions", debut, admin);
    await distribuer("accord", debut, admin);
    await remplacer(debut, distribuer);
    await distribuer("confirmation", debut);
    await interrompre(debut, admin, couper);
    await observer("pause", debut, admin);
    await distribuer("pause", debut);
  } finally { await debut.fermer(); }

  const reprise = { repetition: true, reprise: true, trousse, socle };
  await assert.rejects(demarrerPreproduction(base, reprise), { status: 409 });
  await assert.rejects(demarrerPreproduction(base, { ...reprise, repetition: false, leverPause: true }), interdit);
  const retour = await demarrerPreproduction(base, { ...reprise, leverPause: true });
  try {
    const admin = await reconnecter(retour, db);
    await terminer(retour, admin, observer, confirmer, distribuer);
    await distribuer("bilan", retour);
  } finally { await retour.fermer(); }
  await bilan(db);
}
