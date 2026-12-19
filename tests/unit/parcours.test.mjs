import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { creerEssai, grades } from "../parcours/service.mjs";

function envoyer(session, action, donnees = {}, status = 200) {
  const reponse = session.traiter({ action, ...donnees });
  assert.equal(reponse.status, status);
  return reponse.body;
}

function inscrire(s) {
  envoyer(s, "wot");
  envoyer(s, "inscrire");
}

test("les rangs du simulateur reprennent exactement le référentiel SQL privé", async () => {
  const sql = await readFile("supabase/tests/refonte/01_comptes.sql", "utf8");
  assert.equal(grades.length, 12);
  for (let i = 1; i <= 11; i++) assert.ok(sql.includes("(" + i + ",'" + grades[i] + "')"));
});

test("visibilité et décision concordent pour les 242 combinaisons de comptes et de liaisons", () => {
  for (let grade = 1; grade <= 11; grade++) {
    for (let wot = 1; wot <= 11; wot++) {
      const essai = creerEssai();
      essai.ajouter("Guide", grade, "guide", true);
      essai.ajouter("Pilote", wot, "pilote");
      const guide = essai.ouvrir("Guide");
      const pilote = essai.ouvrir("Pilote");
      const admin = essai.administrer();
      inscrire(pilote);
      const accord = grade <= 3 && grade < wot;
      for (const type of ["compte", "discord"]) {
        const [fiche] = envoyer(admin, "lire").demandes;
        assert.equal(fiche.type, type);
        const liste = envoyer(guide, "lire").demandes ?? [];
        assert.equal(liste.length, Number(accord));
        const ordre = { id: fiche.id };
        if (type === "compte") Object.assign(ordre, { grade: 11, strateur: false });
        envoyer(guide, "valider", ordre, accord ? 200 : 403);
        if (!accord) envoyer(admin, "valider", ordre);
        if (type === "compte") {
          envoyer(pilote, "verifier");
          envoyer(pilote, "lier");
        }
      }
      assert.equal(envoyer(pilote, "lire").joueur.grade, 11);
      assert.deepEqual(envoyer(admin, "lire").stats, [2, Number(grade !== 11), 1]);
    }
  }
});

test("aucune élévation par formulaire, réutilisation, session révoquée ou auto-validation", () => {
  const essai = creerEssai();
  essai.ajouter("Pilote", 3, "pilote");
  const s = essai.ouvrir("Pilote");
  const admin = essai.administrer();
  const ancien = essai.administrer();
  envoyer(s, "inscrire", {}, 409);
  envoyer(s, "wot", { pseudo: "Guide", grade: 1 }, 400);
  inscrire(s);
  envoyer(s, "inscrire", {}, 409);
  envoyer(s, "verifier", {}, 403);
  envoyer(admin, "wot", {}, 403);
  assert.deepEqual(envoyer(admin, "lire").stats, [0, 0, 0]);
  const [{ id }] = envoyer(ancien, "lire").demandes;
  ancien.revoquer();
  const choix = { id, grade: 3, strateur: false };
  envoyer(ancien, "valider", choix, 401);
  envoyer(s, "valider", choix, 403);
  envoyer(admin, "valider", { ...choix, grade: 1 }, 400);
  envoyer(admin, "valider", { ...choix, strateur: true }, 400);
  envoyer(admin, "refuser", { id, motif: "  " }, 400);
  envoyer(admin, "refuser", { id, motif: "a".repeat(301) }, 400);
  envoyer(admin, "valider", choix);
  envoyer(admin, "refuser", { id, motif: "Trop tard" }, 409);
  envoyer(s, "verifier");
  envoyer(s, "lier");
  const [d] = envoyer(admin, "lire").demandes;
  assert.deepEqual(envoyer(s, "lire").demandes, []);
  envoyer(s, "valider", { id: d.id }, 403);
  envoyer(admin, "valider", { id: d.id, grade: 1 }, 400);
  envoyer(admin, "valider", { id: d.id });
  envoyer(s, "verifier", {}, 409);
});

test("un refus ne peut être rejoué et une identité Discord ne se lie qu’une fois", () => {
  const essai = creerEssai();
  const admin = essai.administrer();
  for (const nom of ["Nord", "Sud"]) {
    essai.ajouter(nom, 9, "meme-alias", true);
    const s = essai.ouvrir(nom);
    envoyer(s, "verifier");
    envoyer(s, "lier");
  }
  const [a, b] = envoyer(admin, "lire").demandes;
  envoyer(admin, "valider", { id: a.id });
  envoyer(admin, "valider", { id: b.id }, 409);
  envoyer(admin, "refuser", { id: b.id, motif: "Identité déjà liée" });
  envoyer(admin, "valider", { id: b.id }, 409);
  const sud = envoyer(essai.ouvrir("Sud"), "lire").joueur;
  assert.equal(sud.compte, "valide");
  assert.equal(sud.discord, "refus");
  assert.deepEqual(envoyer(admin, "lire").stats, [2, 2, 1]);
});
