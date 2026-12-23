import { verifierAdhesion } from "./adhesion.ts";

const refuser = () => {
  throw Object.assign(new Error("Adhésion non confirmée."), { status: 403 });
};

// Un objet par parcours de qualification. Seul le contrôleur serveur détient
// la fonction de retour. La page et le registre ne voient jamais le numéro EU.
export function dossierInscription(constat, maintenant = Date.now, relire) {
  // Le mode en direct n'accepte jamais le relevé de secours du pilote.
  if (relire !== undefined && typeof relire !== "function") refuser();
  let copie = !relire && constat ? Object.freeze({ ...constat }) : null;
  let numero, sujet, phase = "identite";
  async function controler(compte, etape, preuve) {
    try {
      const recu = relire && etape
        ? await relire(compte, etape, preuve)
        : copie;
      if (
        !recu || (copie &&
          (recu.rang !== copie.rang || recu.clan !== copie.clan))
      ) return null;
      const prochain = Object.freeze({ ...recu });
      return await verifierAdhesion(prochain, maintenant)(compte)
        ? prochain
        : null;
    } catch {
      return null;
    }
  }
  async function verifierMembre(compte, preuve) {
    const avant = phase;
    if (
      !["identite", "nouvelle-identite"].includes(avant) ||
      (numero !== undefined && compte !== numero)
    ) return false;
    const prochain = await controler(
      compte,
      avant === "identite" ? "connexion" : "reconnexion",
      preuve,
    );
    if (!prochain || phase !== avant) return false;
    copie = prochain;
    numero = compte;
    phase = avant === "identite" ? "verifie" : "reverifie";
    return true;
  }
  async function consommer(attendue, suivante, jeu, rang, etape) {
    if (
      !jeu || phase !== attendue || (sujet && jeu !== sujet) ||
      rang !== copie?.rang
    ) refuser();
    const prochain = await controler(numero, etape);
    if (!prochain || phase !== attendue) refuser();
    copie = prochain;
    sujet = jeu;
    phase = suivante;
    return copie.rang;
  }
  return Object.freeze({
    verifierMembre,
    adhesion: Object.freeze({
      ouvrir: (jeu) => consommer("verifie", "demande", jeu, copie?.rang),
      deposer: (jeu, rang) =>
        consommer(
          "demande",
          relire ? "attente" : "nouvelle-identite",
          jeu,
          rang,
          "depot",
        ),
      valider: relire
        ? (jeu, rang) =>
          consommer("attente", "nouvelle-identite", jeu, rang, "validation")
        : undefined,
      reconnecter: (jeu, rang) => consommer("reverifie", "termine", jeu, rang),
    }),
    fermer() {
      phase = "termine";
      copie = null;
      numero = sujet = undefined;
    },
  });
}
