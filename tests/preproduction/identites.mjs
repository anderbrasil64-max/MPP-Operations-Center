// Fournisseurs fictifs du pilote Node. Les demandes et les attestations
// ne sont jamais sérialisées, ni acceptées d’un navigateur.
export const dureeProprietaire = 15 * 60 * 1000;
const dureeDefi = 60 * 1000;
const refus = () => Object.assign(new Error("Vérification refusée."), { status: 403 });

export function identitesSimulees({
  maintenant = () => performance.now(), simuler = ({ confirmer }) => confirmer()
} = {}) {
  // Deux identités de simulation privées, distinctes de tous les sujets WoT.
  const proprietaire = Symbol();
  const secondFacteur = Symbol();
  const attestations = new WeakMap();

  function demander(service, usage, sujet) {
    const defi = Symbol();
    const debut = maintenant();
    let emise = false;
    function confirmer(identite = sujet) {
      if (emise) throw refus();
      emise = true;
      const billet = Object.freeze({});
      attestations.set(billet, { defi, identite });
      return billet;
    }
    const billet = simuler(Object.freeze({ service, usage, confirmer }));
    return () => {
      const preuve = attestations.get(billet);
      attestations.delete(billet);
      const age = maintenant() - debut;
      if (!preuve || preuve.defi !== defi || preuve.identite !== sujet ||
          !Number.isFinite(age) || age < 0 || age >= dureeDefi) throw refus();
    };
  }

  return {
    // Une tentative de connexion correspond à deux confirmations indépendantes.
    // Les deux sont consommées dans la transaction qui ouvre la session.
    preparerProprietaire() {
      const compte = demander("proprietaire", "connexion", proprietaire);
      const facteur = demander("confirmation", "connexion", secondFacteur);
      return () => { compte(); facteur(); };
    },
    joueur(usage, sujet) {
      if (!["compte", "reconnexion", "titulaire", "retour", "secondaire", "discord"].includes(usage) ||
          typeof sujet !== "string" || !sujet) throw refus();
      const service = usage === "discord" ? "discord" : "wargaming";
      demander(service, usage, sujet)();
    }
  };
}
