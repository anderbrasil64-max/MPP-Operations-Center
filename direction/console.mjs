// Interface de la passerelle privée. Aucune ressource du portail joueur.
export function ouvrirConsole(racine, { identifier, requete, fermer }) {
  const conteneur = document.createElement("section");
  conteneur.className = "direction";
  racine.replaceChildren(conteneur);
  let canal, minuterie, revision = 0;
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
    if (ancienne) Promise.resolve().then(() => fermer(ancienne)).catch(() => {});
    vue("Accès administrateur", texte("p", message), bouton("Vérifier mon identité", connexion));
  }
  const quitter = () => bouton("Fermer ma session privée", () => terminer());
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
      bouton("Actualiser", () => charger()), quitter());
    clearTimeout(minuterie);
    minuterie = setTimeout(() => terminer("Session expirée."), Math.min(900000, r.fin - Date.now()));
  }
  async function charger(decision) {
    if (attente || !canal) return;
    attente = true;
    const tour = revision;
    vue("Vérification en cours", quitter());
    try {
      let message = "";
      if (decision) {
        const rep = await requete(canal, decision);
        if (tour !== revision) return;
        if (rep.etat !== "ok") throw Error();
        message = decision.accord ? "Liaison validée." : "Liaison refusée.";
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
