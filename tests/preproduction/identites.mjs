// Fournisseurs fictifs du pilote Node. Les demandes et les attestations
// ne sont jamais sérialisées, ni acceptées d’un navigateur.
import { createHash, randomBytes } from "node:crypto";

export const dureeProprietaire = 15 * 60 * 1000;
const dureeDefi = 60 * 1000;
const refus = () => Object.assign(new Error("Vérification refusée."), { status: 403 });

// Le pilote joue le rôle d’un fournisseur externe indépendant du serveur.
// La poignée opaque reste chez le pilote. Seules les empreintes des trois
// moyens simulés sont inscrites dans la base privée.
const supports = new WeakMap();
const empreinte = valeur => createHash("sha256").update(valeur).digest();
export function trousseSimulee() {
  const support = Object.freeze({});
  supports.set(support, { proprietaire: randomBytes(32), facteur: randomBytes(32), secours: randomBytes(32) });
  return support;
}

export function identitesSimulees({
  maintenant = () => performance.now(), simuler = ({ confirmer }) => confirmer(), trousse = trousseSimulee()
} = {}) {
  let moyens = supports.get(trousse);
  if (!moyens) throw refus();
  const { proprietaire } = moyens;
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
    installation() {
      return [proprietaire, moyens.facteur, moyens.secours].map(empreinte);
    },
    // Une tentative de connexion correspond à deux confirmations indépendantes.
    // Les deux sont consommées dans la transaction qui ouvre la session.
    preparerProprietaire() {
      const compte = demander("proprietaire", "connexion", proprietaire);
      const actuel = moyens.facteur;
      const facteur = demander("confirmation", "connexion", actuel);
      return () => {
        compte();
        facteur();
        return [empreinte(proprietaire), empreinte(actuel)];
      };
    },
    preparerPerte() {
      const actuel = moyens.facteur;
      const compte = demander("proprietaire", "perte", proprietaire);
      return () => {
        compte();
        return [empreinte(proprietaire), empreinte(actuel)];
      };
    },
    preparerRecuperation() {
      const ancien = moyens;
      const suivant = { proprietaire, facteur: randomBytes(32), secours: randomBytes(32) };
      const compte = demander("proprietaire", "recuperation", proprietaire);
      const secours = demander("secours", "recuperation", ancien.secours);
      const remplacement = demander("nouveau-facteur", "recuperation", suivant.facteur);
      const sauvegarde = demander("nouveau-secours", "recuperation", suivant.secours);
      return {
        verifier() {
          compte();
          secours();
          remplacement();
          sauvegarde();
          return [proprietaire, ancien.secours, suivant.facteur, suivant.secours].map(empreinte);
        },
        // Le pilote ne remplace ses moyens qu’après la validation SQL.
        adopter() {
          moyens = suivant;
          supports.set(trousse, suivant);
        }
      };
    },
    joueur(usage, sujet) {
      if (!["compte", "reconnexion", "titulaire", "retour", "secondaire", "discord"].includes(usage) ||
          typeof sujet !== "string" || !sujet) throw refus();
      const service = usage === "discord" ? "discord" : "wargaming";
      demander(service, usage, sujet)();
    }
  };
}
