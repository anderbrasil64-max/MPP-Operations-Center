import { verifierAdhesion } from "./adhesion.ts";

const refuser = () => {
  throw Object.assign(new Error("Adhésion non confirmée."), { status: 403 });
};

// Un objet par parcours de qualification. Seul le contrôleur serveur détient
// la fonction de retour. La page et le registre ne voient jamais le numéro EU.
export function dossierInscription(constat, maintenant = Date.now) {
  const copie = constat && Object.freeze({ ...constat });
  const verifier = verifierAdhesion(copie, maintenant);
  let numero, sujet, phase = "identite";
  async function verifierMembre(compte) {
    const avant = phase;
    if (
      !["identite", "nouvelle-identite"].includes(avant) ||
      (numero !== undefined && compte !== numero) || !await verifier(compte) ||
      phase !== avant
    ) return false;
    numero = compte;
    phase = avant === "identite" ? "verifie" : "reverifie";
    return true;
  }
  async function consommer(attendue, suivante, jeu, rang) {
    if (
      !jeu || phase !== attendue || (sujet && jeu !== sujet) ||
      rang !== copie?.rang || !await verifier(numero) || phase !== attendue
    ) refuser();
    sujet = jeu;
    phase = suivante;
    return copie.rang;
  }
  return Object.freeze({
    verifierMembre,
    adhesion: Object.freeze({
      ouvrir: (jeu) => consommer("verifie", "demande", jeu, copie?.rang),
      deposer: (jeu, rang) =>
        consommer("demande", "nouvelle-identite", jeu, rang),
      reconnecter: (jeu, rang) => consommer("reverifie", "termine", jeu, rang),
    }),
    fermer() {
      phase = "termine";
      numero = sujet = undefined;
    },
  });
}
