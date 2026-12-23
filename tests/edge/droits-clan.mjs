import assert from "node:assert/strict";
import { randomUUID, randomInt } from "node:crypto";
import { verifierDirection } from "./direction.mjs";

export async function verifierActivites({ scenario, post, sessions, joueurs, lire, banc, clan, consulter }) {
  const appeler = async (grade, action, parametres = {}) => {
    const r = await post("clan", { action, ...parametres }, sessions[grade]);
    banc.verifier();
    return r;
  };
  const futur = (jours) => new Date(Date.now() + jours * 86400000).toISOString().slice(0, 10);
  const creer = (grade) => ({
    operation: randomUUID(), nom: "Tournoi " + grade, description: "Essai de clan", statut: "Ouverte",
    date: futur(grade + 2), horaires: "20:30,21:15", public: "clan"
  });
  const liste = async (grade = 1) => (await appeler(grade, "competitions")).competitions;
  const jour = async (grade) => (await appeler(grade, "planning")).jours.find(j => j.nom === "Tournoi 1");
  const presence = (d, statut = "Présent", horaires = "20:30") =>
    ({ jour: d.jour, version: d.version, statut, horaires });
  const selection = (c) => ({ competition: c.competition, version: c.version });
  let tournoi;
  for (let grade = 1; grade <= 11; grade++) {
    await scenario("Grade " + grade + " · droits effectifs sur les quatre écrans du clan", async () => {
      const entree = creer(grade);
      const resultat = await appeler(grade, "creer", entree);
      assert.equal(resultat.status, grade <= 4 ? 200 : 403);
      if (grade <= 4) {
        const rejeu = await appeler(grade, "creer", entree);
        assert.equal(rejeu.competition, resultat.competition);
        assert.equal((await appeler(grade, "creer", { ...entree, nom: "Autre" })).status, 409);
      }
      const gestion = await appeler(grade, "competitions");
      assert.equal(gestion.status, grade <= 4 ? 200 : 403);
      if (grade === 1) tournoi = gestion.competitions.find(c => c.nom === entree.nom);
      const consultation = await appeler(grade, "planning");
      assert.equal(consultation.status, grade < 11 ? 200 : 403);
      const d = grade < 11 ? await jour(grade) : await jour(1);
      const saisie = await appeler(grade, "presence", presence(d));
      assert.equal(saisie.status, grade < 11 ? 200 : 403);
      if (grade < 11) {
        const enregistre = await jour(grade);
        assert.equal(enregistre.statut, "Présent");
        assert.equal(enregistre.dispos, "20:30");
      }
      const general = await appeler(grade, "generales", { jour: tournoi.jours[0].jour, version: tournoi.version });
      assert.equal(general.status, grade <= 4 ? 200 : 403);
      if (grade > 4) {
        assert.equal(general.membres, undefined);
        assert.equal(gestion.competitions, undefined);
        for (const action of ["modifier", "ajouterDate", "retirerDate"]) {
          assert.equal((await appeler(grade, action, selection(tournoi))).status, 403);
        }
      }
      const discord = await appeler(grade, "discord");
      assert.equal(discord.status, 200);
      assert.equal(discord.lie, false);
      if (grade > 3) assert.deepEqual(discord.demandes, []);
      const operation = randomUUID();
      const code = await appeler(grade, "codeDiscord", { operation });
      assert.ok(code.status === 200 && /^[A-Z2-9]{8}$/.test(code.code));
      assert.ok(Number.isSafeInteger(code.fin) && code.fin > Date.now() && code.fin <= Date.now() + 601000);
      assert.ok((await appeler(grade, "codeDiscord", { operation })).code === code.code);
      assert.equal((await appeler(grade, "codeDiscord", { operation: randomUUID() })).status, 429);
      assert.equal(await banc.lier(code.code, "123456789012" + randomInt(100000, 999999), "Pilote_" + grade), true);
      assert.equal((await appeler(grade, "discord")).demande, "en_attente_validation");
    });
  }

  await scenario("Feuille limitée aux membres actifs et inscrits, saisie personnelle et horaires contrôlés", async () => {
    assert.equal((await liste()).filter(c => c.nom.startsWith("Tournoi ")).length, 4);
    const feuille = await appeler(4, "generales", { jour: tournoi.jours[0].jour, version: tournoi.version });
    assert.equal(feuille.membres.filter(m => m.statut === "Présent").length, 10);
    assert.ok(!feuille.membres.some(m => m.pseudo === joueurs[11].nom));
    assert.ok(feuille.membres.every(m => Object.keys(m).sort().join() === "horaires,pseudo,statut"));
    const d = await jour(8);
    assert.equal((await appeler(8, "presence", { ...presence(d), joueur: 1 })).status, 422);
    assert.equal((await appeler(8, "presence", presence(d, "Absent"))).status, 422);
    assert.equal((await appeler(8, "presence", presence(d, "Présent", ""))).status, 422);
    assert.equal((await appeler(8, "presence", presence(d, "Présent", "22:15"))).status, 422);
    assert.equal((await appeler(8, "presence", presence(d, "Remplaçant", "21:15"))).status, 200);
    assert.equal((await appeler(8, "presence", presence(d))).status, 409);
    assert.equal((await jour(8)).statut, "Remplaçant");
    assert.equal((await jour(9)).statut, "Présent");
    for (const statut of ["Absent", "Non renseigné"]) {
      assert.equal((await appeler(8, "presence", presence(await jour(8), statut, ""))).status, 200);
      assert.equal((await jour(8)).statut, statut);
    }
    assert.equal((await appeler(11, "planning", { grade: 1 })).status, 403);
    assert.equal((await appeler(1, "administration")).status, 403);
    assert.equal((await appeler(1, "creer", { ...creer(15), description: "x".repeat(2001) })).status, 422);
    assert.equal((await appeler(1, "creer", { ...creer(15), description: "x".repeat(8193) })).status, 403);
    assert.equal((await post("clan", { action: "planning" })).status, 403);
  });
  await scenario("Compétition réservée, date occupée, révisions et fermeture opposables aux anciennes pages", async () => {
    const t = await appeler(4, "creer", { ...creer(12), public: "officiers" });
    assert.equal(t.status, 200);
    assert.ok(!(await appeler(4, "planning")).jours.some(d => d.nom === "Tournoi 12"));
    const privee = (await appeler(1, "planning")).jours.find(d => d.nom === "Tournoi 12");
    assert.equal((await appeler(9, "presence", presence(privee))).status, 409);
    const depart = await jour(10);
    assert.equal((await appeler(4, "retirerDate", { ...selection(tournoi), jour: depart.jour })).status, 409);
    const autre = { ...selection(tournoi), date: futur(25), horaires: "21:00" };
    assert.equal((await appeler(4, "ajouterDate", { ...autre, date: "2025-02-31" })).status, 422);
    assert.equal((await appeler(4, "ajouterDate", autre)).status, 200);
    assert.equal((await appeler(3, "ajouterDate", autre)).status, 409);
    const relire = async () => (await liste(4)).find(c => c.competition === tournoi.competition);
    const ajoutee = await relire();
    const retire = { ...selection(ajoutee), jour: ajoutee.jours.find(d => d.date === autre.date).jour };
    assert.equal((await appeler(4, "retirerDate", retire)).status, 200);
    const fermer = { ...selection(await relire()), nom: tournoi.nom, description: "Clôture", statut: "Fermée" };
    assert.equal((await appeler(4, "modifier", { ...fermer, statut: "Archivée" })).status, 422);
    assert.equal((await appeler(4, "modifier", fermer)).status, 200);
    assert.equal((await appeler(10, "presence", presence(depart))).status, 409);
    assert.equal((await appeler(4, "modifier", fermer)).status, 409);
    const futurProche = { ...creer(16), date: "2020-01-01" };
    assert.equal((await appeler(1, "creer", futurProche)).status, 409);
    assert.ok(!(await liste()).some(c => c.nom === futurProche.nom));
  });
  await scenario("Discord · demande authentifiée, hiérarchie, refus, accord et rejeu pour chaque grade", async () => {
    const dossiers = async (g) => (await appeler(g, "discord")).demandes;
    const dossier = async (g, n) => (await dossiers(g)).find(d => d.nom === "Pilote_" + n);
    const voix = (d, accord = true) => ({ demande: d.demande, accord });
    const demande = await dossier(1, 11);
    assert.ok(demande && Object.keys(demande).sort().join() === "demande,nom,pseudo");
    for (let g = 1; g <= 3; g++) {
      assert.equal((await dossiers(g)).length, 11 - g);
      assert.ok(!(await dossier(g, g)));
    }
    for (let g = 4; g <= 11; g++) {
      assert.equal((await appeler(g, "deciderDiscord", voix(demande))).status, 403);
    }
    assert.equal((await appeler(3, "deciderDiscord", voix(await dossier(1, 3)))).status, 403);
    assert.equal((await appeler(3, "deciderDiscord", voix(await dossier(1, 2)))).status, 403);
    assert.equal((await appeler(3, "deciderDiscord", { ...voix(demande), discord_id: "faux" })).status, 422);
    assert.equal((await appeler(3, "deciderDiscord", voix(demande))).status, 200);
    assert.equal((await appeler(3, "deciderDiscord", voix(demande))).status, 403);
    assert.equal((await appeler(11, "discord")).lie, true);
    assert.equal((await appeler(11, "codeDiscord", { operation: randomUUID() })).status, 409);
    assert.equal((await appeler(2, "deciderDiscord", voix(await dossier(2, 4), false))).status, 200);
    assert.equal((await appeler(4, "discord")).lie, false);
    assert.equal((await appeler(1, "deciderDiscord", voix(await dossier(1, 2)))).status, 200);
    const c = await dossier(3, 10);
    joueurs[10].panne = true;
    assert.equal((await appeler(3, "deciderDiscord", voix(c))).status, 503);
    joueurs[10].panne = false;
    joueurs[10].rang = 0;
    assert.equal((await appeler(3, "deciderDiscord", voix(c))).status, 409);
    assert.equal((await appeler(10, "discord")).status, 403);
    assert.equal((await appeler(10, "planning")).status, 403);
    assert.equal((await lire("select discord_id is null as ok from public.joueurs where pseudo=$1", [joueurs[10].nom]))[0].ok, true);
    const expire = await dossier(2, 6);
    await lire("update public.discord_link_requests set expires_at=clock_timestamp() where id=$1", [expire.demande]);
    assert.equal((await appeler(2, "deciderDiscord", voix(expire))).status, 403);
  });
  await scenario("Direction privée · autorité sur le commandant, double facteur et révocation", async () =>
    verifierDirection({ sessions, joueurs, lire, banc, clan, consulter, post }));
}
