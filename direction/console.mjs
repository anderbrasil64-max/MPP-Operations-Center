// Interface de la passerelle privée. Aucune ressource du portail joueur.
export function ouvrirConsole(racine, { identifier, requete, fermer }) {
  const conteneur = document.createElement("section");
  conteneur.className = "direction";
  racine.replaceChildren(conteneur);
  let canal, minuterie, echeance, revision = 0;
  let attente = false;
  function texte(tag, valeur) {
    const n = document.createElement(tag);
    n.textContent = valeur;
    return n;
  }
  function bouton(nom, action) {
    const n = texte("button", nom);
    n.type = "button";
    n.addEventListener("click", action);
    return n;
  }
  function vue(titre, ...blocs) {
    const h = texte("h1", titre);
    h.tabIndex = -1;
    conteneur.replaceChildren(texte("p", "MPP   /   ADMINISTRATION PRIVÉE"), h, ...blocs);
    h.focus();
  }
  function terminer(message = "Session privée fermée.") {
    const ancienne = canal;
    revision++;
    attente = false;
    canal = undefined;
    clearTimeout(minuterie);
    clearTimeout(echeance);
    if (ancienne) Promise.resolve().then(() => fermer(ancienne)).catch(() => {});
    vue("Accès administrateur", texte("p", message), bouton("Vérifier mon identité", connexion));
  }
  const quitter = () => bouton("Fermer ma session privée", () => terminer());
  async function examinerPremier() {
    if (attente || !canal) return;
    attente = true;
    const tour = revision;
    vue("Vérification du commandant", quitter());
    try {
      const d = await requete(canal, { action: "examinerPremier" });
      if (tour !== revision) return;
      if (d.etat !== "apercuEssai" || typeof d.pseudo !== "string" ||
          !/^[a-z0-9_]{3,24}$/i.test(d.pseudo) || typeof d.reference !== "string" ||
          !Number.isSafeInteger(d.fin) || d.fin <= Date.now() || d.fin > Date.now() + 120000) {
        throw Error();
      }
      let traite = false;
      const repondre = (accord) => {
        if (traite || attente || tour !== revision) return;
        traite = true;
        clearTimeout(echeance);
        const expire = Date.now() >= d.fin;
        return charger({ action: "confirmerPremier", reference: d.reference, accord: accord && !expire }, expire);
      };
      vue("Premier commandant", texte("p", "Simulation sur une copie · Aucun droit réel"),
        texte("h2", d.pseudo),
        texte("p", "Commandant du clan vérifié. Sa fiche MPP est actuellement inactive au grade Réserviste."),
        texte("p", "La confirmation revérifie son grade. Il devra se reconnecter pour accéder au site. Il ne recevra aucun droit administrateur."),
        texte("p", "Si le délai de deux minutes expire, reprends la vérification."),
        bouton("Annuler", () => repondre(false)),
        bouton("Confirmer la simulation pour " + d.pseudo, () => repondre(true)), quitter());
      echeance = setTimeout(() => repondre(false), Math.max(0, d.fin - Date.now()));
    } catch {
      if (tour === revision) terminer("Aucun dossier vérifiable. Contrôle la connexion du candidat puis réessaie.");
    } finally { if (tour === revision) attente = false; }
  }
  function confirmer(d, accord) {
    const action = accord ? "Valider" : "Refuser";
    vue(action + " la liaison Discord ?", texte("h2", d.pseudo),
      texte("p", "Compte Discord · " + d.nom),
      texte("p", "Cette décision concerne uniquement la liaison Discord. Le grade et les accès du joueur restent inchangés."),
      bouton("Annuler", () => charger()), bouton("Confirmer", () =>
        charger({ action: "decider", demande: d.demande, accord })), quitter());
  }
  function afficher(r, message) {
    const liste = document.createElement("ul");
    for (const d of r.demandes) {
      const item = document.createElement("li");
      item.append(texte("h2", d.pseudo), texte("p", d.grade === 1 && d.wot === 1 ?
        "Commandant du clan" : "Grade MPP " + d.grade + " · Grade WoT " + d.wot),
      texte("p", "Discord · " + d.nom), bouton("Valider " + d.pseudo, () => confirmer(d, true)),
      bouton("Refuser " + d.pseudo, () => confirmer(d, false)));
      liste.append(item);
    }
    const avis = texte("p", message);
    avis.setAttribute("role", "status");
    vue("Liaisons Discord", texte("p", "Administrateur · Double authentification vérifiée"), avis,
      liste.childNodes.length ? liste : texte("p", "Aucune demande à traiter."),
      bouton("Actualiser", () => charger()),
      ...(r.essaiPremier === true ? [
        texte("h2", "Premier commandant"),
        texte("p", "Simulation sur une copie, indépendante des demandes Discord."),
        bouton("Examiner le dossier du commandant", examinerPremier)
      ] : []), quitter());
    clearTimeout(minuterie);
    minuterie = setTimeout(() => terminer("Session expirée."), Math.min(900000, r.fin - Date.now()));
  }
  async function charger(decision, expire = false) {
    if (attente || !canal) return;
    attente = true;
    const tour = revision;
    vue("Vérification en cours", quitter());
    try {
      let message = "";
      if (decision) {
        const rep = await requete(canal, decision);
        if (tour !== revision) return;
        if (decision.action === "confirmerPremier") {
          if (rep.etat !== (decision.accord ? "simulationValidée" : "annule")) throw Error();
          message = decision.accord ? "Simulation réussie. Aucun droit réel attribué." :
            expire ? "Dossier expiré. Vérifie à nouveau le candidat." : "Simulation annulée.";
        } else {
          if (rep.etat !== "ok") throw Error();
          message = decision.accord ? "Liaison validée." : "Liaison refusée.";
        }
      }
      const r = await requete(canal, { action: "file" });
      if (tour !== revision) return;
      if (r.etat !== "file" || !Number.isSafeInteger(r.fin) || r.fin <= Date.now()) throw Error();
      afficher(r, message);
    } catch {
      if (tour === revision) terminer("Vérification interrompue. Reconnecte-toi pour vérifier la décision.");
    } finally { if (tour === revision) attente = false; }
  }
  async function connexion() {
    if (attente) return;
    const tour = ++revision;
    attente = true;
    vue("Confirmation en deux étapes", bouton("Annuler", () => terminer()));
    try {
      const preuve = await identifier();
      if (tour !== revision) {
        if (preuve) await fermer(preuve);
        return;
      }
      if (!preuve) throw Error();
      canal = preuve;
      attente = false;
      await charger();
    } catch { if (tour === revision) terminer("Identification refusée."); }
  }
  window.addEventListener("pagehide", () => terminer());
  terminer("Utilise ton accès privé et ton second facteur.");
}
