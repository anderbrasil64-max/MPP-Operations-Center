// Fournisseurs fictifs du pilote Node. Les demandes et les attestations
// ne sont jamais sérialisées, ni acceptées d’un navigateur.
import { createHash, randomBytes } from "node:crypto";

export const dureeProprietaire = 15 * 60 * 1000;
const dureeDefi = 60 * 1000;
const refus = () => Object.assign(new Error("Vérification refusée."), { status: 403 });

// Le pilote joue le rôle d’un fournisseur externe indépendant du serveur.
// Le pilote conserve les moyens confirmés, même si le serveur s’arrête.
// L’option de réserve est choisie avant la création du banc.
const supports = new WeakMap();
const empreinte = valeur => createHash("sha256").update(valeur).digest();
function nouveauxMoyens(proprietaire, reserve) {
  return { proprietaire, facteur: randomBytes(32), secours: randomBytes(32),
    reserve: reserve ? randomBytes(32) : null };
}
function empreintes({ proprietaire, facteur, secours, reserve }) {
  return [empreinte(proprietaire), empreinte(facteur), empreinte(secours), reserve && empreinte(reserve)];
}

export function trousseSimulee({ reserve = false } = {}) {
  const support = Object.freeze({});
  supports.set(support, { actifs: nouveauxMoyens(randomBytes(32), reserve === true), candidat: null });
  return support;
}

export function identitesSimulees({
  maintenant = () => performance.now(), simuler = ({ confirmer }) => confirmer(), trousse = trousseSimulee()
} = {}) {
  const support = supports.get(trousse);
  if (!support) throw refus();
  let moyens = support.actifs;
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

  function confirmerRemplacement(cible, usage) {
    const compte = demander("proprietaire", usage, proprietaire);
    const facteur = demander("nouveau-facteur", usage, cible.facteur);
    const secours = demander("nouveau-secours", usage, cible.secours);
    const reserve = cible.reserve && demander("nouvelle-reserve", usage, cible.reserve);
    return () => {
      compte();
      facteur();
      secours();
      reserve?.();
    };
  }

  // L’acquittement est lié aux empreintes que SQL a effectivement acceptées.
  // Une instance qui détenait seulement les anciens moyens ne peut les rétablir.
  function confirmation(cible, verifier) {
    let valide = false;
    return {
      verifier() {
        verifier();
        if (moyens !== support.actifs || cible !== (support.candidat ?? moyens)) throw refus();
        valide = true;
        return empreintes(cible);
      },
      adopter() {
        if (!valide || moyens !== support.actifs || cible !== (support.candidat ?? moyens)) throw refus();
        valide = false;
        support.actifs = cible;
        moyens = cible;
        support.candidat = null;
      }
    };
  }

  return {
    installation() {
      return empreintes(moyens);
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
    preparerPerte(double = false) {
      const actuel = moyens.facteur;
      const compte = demander("proprietaire", double ? "double-perte" : "perte", proprietaire);
      return () => {
        compte();
        return [empreinte(proprietaire), empreinte(actuel)];
      };
    },
    preparerRecuperation(double = false) {
      const ancien = moyens;
      const preuve = double ? ancien.reserve : ancien.secours;
      if (!preuve) throw refus();
      const suivant = nouveauxMoyens(proprietaire, ancien.reserve);
      const usage = double ? "double-perte" : "recuperation";
      const legitimer = demander(double ? "reserve" : "secours", usage, preuve);
      const confirmer = confirmerRemplacement(suivant, usage);
      let valide = false;
      let depose = false;
      return {
        verifier() {
          confirmer();
          legitimer();
          valide = true;
          const [titulaire, ...nouveaux] = empreintes(suivant);
          return [titulaire, empreinte(preuve), ...nouveaux];
        },
        // Une seule proposition par support, après le contrôle sous verrou.
        // Un rollback peut laisser ce candidat inactif. SQL refuse sa reprise.
        deposer() {
          if (!valide || support.actifs !== ancien || depose) throw refus();
          valide = false;
          support.candidat = suivant;
          depose = true;
        },
        confirmation: confirmation(suivant, () => {
          if (!depose) throw refus();
          depose = false;
        })
      };
    },
    preparerReprise() {
      const cible = support.candidat ?? moyens;
      return confirmation(cible, confirmerRemplacement(cible, "reprise"));
    },
    joueur(usage, sujet) {
      if (!["compte", "reconnexion", "titulaire", "retour", "secondaire", "discord"].includes(usage) ||
          typeof sujet !== "string" || !sujet) throw refus();
      const service = usage === "discord" ? "discord" : "wargaming";
      demander(service, usage, sujet)();
    }
  };
}
