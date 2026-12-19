// Double serveur en mémoire pour Playwright. Aucune route sur le serveur du site.
// Chaque onglet est lié à une session par le banc de tests, jamais par son formulaire.
export const grades = Object.freeze([
  "", "Commandant", "Commandant en second", "Officier du personnel", "Officier de combat",
  "Officier du renseignement", "Quartier-maître", "Recruteur", "Officier subalterne",
  "Soldat", "Recrue", "Réserviste"
]);

const echec = (status, erreur) => ({ status, body: { erreur } });
const interdit = () => echec(403, "Tu ne peux pas effectuer cette action.");
const conflit = () => echec(409, "Cette demande a changé. Actualise la page.");
const invalide = () => echec(400, "Vérifie les informations de la demande.");

export function creerEssai() {
  const joueurs = new Map();
  const file = new Map();
  const administration = { technique: true };
  let numero = 0;

  // Les identités et grades WoT ne proviennent que du simulateur de preuve.
  function ajouter(pseudo, wot, alias, actif = false) {
    if (!Number.isInteger(wot) || !grades[wot] || !pseudo || !alias || joueurs.has(pseudo)) {
      throw new Error("Fixture invalide");
    }
    joueurs.set(pseudo, {
      pseudo, wot, alias, grade: actif ? wot : 11, strateur: false,
      compte: actif ? "valide" : "nouveau", discord: "nouveau", motif: ""
    });
  }

  function peutVoir(a, p) {
    return a === administration || (a.compte === "valide" && a.grade <= 3 &&
      a !== p && a.grade < Math.min(p.grade, p.wot));
  }

  function vue(a) {
    const technique = a === administration;
    const vue = { technique, grades };
    if (!technique) {
      const { pseudo, wot, grade, strateur, compte, discord, motif, alias } = a;
      vue.joueur = { pseudo, wot, grade, strateur, compte, discord, motif };
      if (discord !== "nouveau") vue.joueur.alias = alias;
    }
    if (technique || (a.compte === "valide" && a.grade <= 3)) {
      const membres = [...joueurs.values()].filter(p => p.compte === "valide");
      vue.stats = [membres.length, membres.filter(p => p.grade < 11).length,
        membres.filter(p => p.discord === "valide").length];
      vue.demandes = [];
      for (const [id, { personne: p, type }] of file) {
        if (!peutVoir(a, p)) continue;
        const fiche = { id, type, pseudo: p.pseudo, wot: p.wot, grade: p.grade };
        if (type === "discord") fiche.alias = p.alias;
        vue.demandes.push(fiche);
      }
    }
    return { status: 200, body: vue };
  }

  function joueur(a, action) {
    if (a === administration) return interdit();
    const compte = action === "wot" || action === "inscrire";
    const type = compte ? "compte" : "discord";
    if (!compte && a.compte !== "valide") return interdit();
    if (action === "wot" || action === "verifier") {
      if (!["nouveau", "refus"].includes(a[type])) return conflit();
      a[type] = "preuve";
      a.motif = "";
    } else {
      if (a[type] !== "preuve") return conflit();
      a[type] = "attente";
      file.set(++numero, { personne: a, type });
    }
    return vue(a);
  }

  function decider(a, demande) {
    if (a !== administration && (a.compte !== "valide" || a.grade > 3)) return interdit();
    const dossier = file.get(demande.id);
    if (!dossier) return conflit();
    const { personne: p, type } = dossier;
    if (!peutVoir(a, p)) return interdit();
    if (p[type] !== "attente" || (type === "discord" && p.compte !== "valide")) return conflit();
    const cles = Object.keys(demande).sort().join();
    if (demande.action === "refuser") {
      const motif = demande.motif;
      if (cles !== "action,id,motif" || typeof motif !== "string" ||
          !motif.trim() || motif.length > 300) return invalide();
      p.motif = motif.trim();
      p[type] = "refus";
    } else if (type === "compte") {
      const { grade, strateur } = demande;
      if (cles !== "action,grade,id,strateur" || !Number.isInteger(grade) ||
          grade < p.wot || grade > 11 || typeof strateur !== "boolean" ||
          (strateur && grade !== 4)) return invalide();
      Object.assign(p, { grade, strateur, compte: "valide" });
    } else {
      if (cles !== "action,id") return invalide();
      if ([...joueurs.values()].some(j => j.discord === "valide" && j.alias === p.alias)) {
        return echec(409, "Cette identité Discord est déjà liée.");
      }
      p.discord = "valide";
    }
    file.delete(demande.id);
    return vue(a);
  }

  function session(a) {
    if (!a) throw new Error("Acteur absent");
    let active = true;
    return {
      revoquer() { active = false; },
      traiter(message) {
        if (!active) return echec(401, "Session terminée. Reconnecte-toi.");
        if (!message || typeof message !== "object" || Array.isArray(message)) return invalide();
        const { action } = message;
        if (["valider", "refuser"].includes(action)) return decider(a, message);
        if (Object.keys(message).length !== 1) return invalide();
        if (action === "lire") return vue(a);
        if (["wot", "inscrire", "verifier", "lier"].includes(action)) return joueur(a, action);
        return invalide();
      }
    };
  }
  return { ajouter, ouvrir: pseudo => session(joueurs.get(pseudo)), administrer: () => session(administration) };
}
