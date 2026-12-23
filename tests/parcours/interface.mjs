import { administration } from "./administration.mjs";

const main = document.querySelector("main");
const avis = document.querySelector("#avis");
const erreur = document.querySelector("#erreur");
let enCours = false;
let filtre = "compte";
let expiration;

function element(type, texte, classe) {
  const noeud = document.createElement(type);
  if (texte !== undefined) noeud.textContent = texte;
  if (classe) noeud.className = classe;
  return noeud;
}

function bouton(texte, action, classe = "") {
  const b = element("button", texte, classe);
  b.type = "button";
  b.addEventListener("click", action);
  return b;
}

function ligne(titre, valeur) {
  const ligne = element("div", undefined, "ligne");
  ligne.append(element("span", titre), element("strong", valeur));
  return ligne;
}

function parcours({ joueur: p, grades }) {
  const actif = p.compte === "valide";
  const etat = actif ? p.discord : p.compte;
  const lie = etat === "valide";
  const numero = actif ? (lie ? 3 : 2) : (etat === "attente" ? 1 : 0);
  const bloc = element("section", undefined, "parcours");
  const visuel = element("div", undefined, "visuel");
  const etapes = element("ol");
  etapes.setAttribute("aria-label", "Progression");
  ["Identité WoT", "Validation du compte", "Liaison Discord", "Liaison confirmée"].forEach((nom, i) => {
    const item = element("li", nom);
    if (i === numero) item.setAttribute("aria-current", "step");
    etapes.append(item);
  });
  visuel.append(element("p", "WORLD OF TANKS  /  MPP", "repere"),
    element("strong", "Même Pas Peur Compétition", "clan"), etapes);
  const panneau = element("div", undefined, "panneau");
  const etape = (titre, explication) => panneau.append(element("h1", titre), element("p", explication));
  const suite = (label, action) => panneau.append(bouton(label, () => envoyer({ action }), "accent"));
  panneau.append(element("span", actif ? "Compte validé" : "Première connexion", "repere"));
  if (!actif) {
    if (etat === "preuve") {
      etape("Créer mon compte", "Tu restes Réserviste sans droit d’accès jusqu’à la décision d’un responsable.");
      panneau.append(ligne("Identité vérifiée", p.pseudo), ligne("Grade WoT proposé", grades[p.wot]));
      suite("Envoyer ma demande", "inscrire");
    } else if (etat === "attente") {
      etape("Demande envoyée", "Un responsable doit valider ton compte avant ta demande de liaison Discord.");
      panneau.append(ligne("Joueur", p.pseudo), ligne("Accès", "En attente de validation"));
    } else {
      etape(etat === "refus" ? "Inscription refusée" : "Rejoindre le clan",
        p.motif || "Confirme ton identité World of Tanks pour demander ton accès à l’espace MPP.");
      panneau.append(ligne("Compte de jeu", p.pseudo));
      suite("Simuler la connexion Wargaming", "wot");
    }
  } else {
    const droits = p.grade === 11 ? "Seule la liaison Discord est disponible. Tu es exclu des calculs de présence."
      : p.grade === 4 ? "Tu peux gérer les compétitions, consulter les présences générales et renseigner les tiennes."
      : p.grade <= 3 ? "Tu peux valider les demandes des grades strictement inférieurs au tien."
      : "Tu peux renseigner tes présences et demander une liaison Discord.";
    if (etat === "preuve") etape("Confirmer mon Discord", "Un responsable examinera séparément cette liaison.");
    else if (etat === "attente") etape("Liaison en attente", "Ton compte MPP reste actif pendant la vérification.");
    else if (etat === "refus") etape("Liaison refusée", p.motif);
    else etape(lie ? "Discord lié" : "Mon espace MPP", droits);
    panneau.append(ligne("Joueur", p.pseudo), ligne("Grade", grades[p.grade] + (p.strateur ? " · Strateur" : "")));
    if (p.alias) panneau.append(ligne("Identité Discord", p.alias));
    if (etat === "preuve") suite("Demander la liaison Discord", "lier");
    if (etat === "nouveau" || etat === "refus") suite("Simuler la vérification Discord", "verifier");
  }
  bloc.append(visuel, panneau);
  main.append(bloc);
}

function blocCompte(titre, description) {
  const section = element("section", undefined, "panneau");
  section.append(element("p", "Espace MPP", "repere"), element("h1", titre), element("p", description));
  main.append(section);
  return section;
}

function compteSecondaire(s) {
  const section = element("section", undefined, "panneau");
  section.append(element("h2", "Compte secondaire"), ligne("Identité WoT simulée", s.pseudo));
  if (s.statut === "validee") section.append(element("p", "Secondaire validé. Tes droits restent ceux de ton principal."));
  else if (s.statut === "attente") section.append(element("p", "Validation du secondaire en attente."));
  else {
    if (s.motif) section.append(ligne("Motif du refus", s.motif));
    section.append(bouton("Demander l’ajout de " + s.pseudo, () => envoyer({ action: "secondaire" }), "accent"));
  }
  main.append(section);
}

function recours(section, retour) {
  if (retour?.etat === "attente") {
    section.append(element("p", "Un responsable examine ta demande. Aucun droit supplémentaire ne t’est accordé pendant l’examen."));
    return;
  }
  if (retour?.etat === "refuse") section.append(ligne("Motif du refus", retour.motif));
  section.append(bouton("Vérifier mes identités et demander un réexamen", () => envoyer({ action: "retour" }), "accent"));
}

function preferenceMessages({ actif, edition }) {
  const section = element("section", undefined, "panneau");
  section.setAttribute("aria-label", "Messages privés Discord");
  const titre = element("h2", "Messages privés Discord");
  const detail = element("p", "Le bot peut te prévenir si ton compte principal quitte le clan et te rappeler " +
    "de reconfirmer tes présences. Le choix reste facultatif. Aucun message réel ne part pendant cet essai.");
  detail.id = "explication-messages";
  const choix = bouton(actif ? "Désactiver les MP" : "Autoriser les MP", () =>
    envoyer({ action: "messages", actif: !actif, edition }, actif ?
      "Messages privés désactivés. Ta liaison Discord est conservée." : "Messages privés autorisés pour cette liaison."));
  choix.id = "preference-messages";
  choix.setAttribute("aria-describedby", detail.id);
  section.append(titre, ligne("Réception", actif ? "Autorisée" : "Désactivée"), detail, choix);
  main.append(section);
}

function remplacement({ changement: c, joueur, grades, messages }) {
  const etapes = {
    remplacement: ["Remplacer mon principal", c.ancien + " a quitté le clan. Seul un secondaire déjà validé peut le remplacer."],
    recours: ["Réexamen en cours", "Le délai est suspendu le temps de vérifier tes identités de jeu."],
    examen: ["Changement à l’examen", "Le délai est suspendu pendant l’examen de ta demande."],
    confirmation: ["Reconfirmer mes présences", "Sans réponse à l’échéance, seules tes présences encore futures sur " + c.ancien + " seront annulées."],
    termine: ["Changement terminé", joueur.pseudo + " est ton compte principal."],
    expire: ["Délai de réponse écoulé", "Les présences futures non reconfirmées ont été annulées."],
    hors_delai: ["Délai de remplacement écoulé", "Contacte un responsable du clan pour réexaminer ton dossier."],
    interrompu: ["Demande interrompue", "Contacte un responsable du clan."]
  };
  const section = blocCompte(...etapes[c.phase]);
  section.classList.add("transition");
  const resume = element("div", undefined, "resume");
  resume.append(ligne("Compte principal", joueur.pseudo), ligne("Grade effectif", grades[joueur.grade]));
  section.append(resume);
  if (["remplacement", "examen", "confirmation"].includes(c.phase)) {
    const h = Math.floor(c.minutes / 60);
    const minutes = c.minutes % 60;
    resume.append(ligne(c.phase === "examen" ? "Temps conservé" : "Temps restant",
      h + " h" + (minutes ? " " + minutes + " min" : "")));
  }
  if (c.phase === "remplacement") {
    if (c.motif) section.append(ligne("Motif du refus", c.motif));
    if (c.secondaireValide) section.append(bouton("Proposer " + c.cible + " comme principal",
      () => envoyer({ action: "proposer", tentative: c.tentative, dossier: c.dossier }), "accent"));
    else {
      section.append(element("p", "Aucun secondaire validé. Fais vérifier ton ancien compte et " + c.cible + "."));
      recours(section, c.retour);
    }
  }
  if (["hors_delai", "interrompu", "recours"].includes(c.phase)) recours(section, c.retour);
  if (c.phase === "examen") section.append(ligne("Principal proposé", c.cible));
  const format = new Intl.DateTimeFormat("fr-FR", {
    day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris"
  });
  if (c.creneaux.length) {
    const libelles = { prevue: "À reconfirmer", confirmee: "Confirmée", annulee: "Annulée" };
    section.append(element("h2", "Présences futures · heure de Paris"));
    for (const slot of c.creneaux) section.append(ligne(format.format(new Date(slot.debut)),
      slot.doublon ? "Déjà inscrit sur le nouveau principal" : libelles[slot.etat]));
  }
  if (c.phase === "confirmation") {
    if (c.restants > 1) section.append(element("p", c.restants +
      " demandes en attente. Celle qui expire en premier est affichée. Chaque réponse porte uniquement sur les créneaux ci-dessus."));
    if (c.autorise && c.creneaux.some(s => s.doublon)) {
      section.append(element("p", "Les doublons de l’ancien compte seront annulés. Les autres créneaux futurs seront transférés."),
        bouton("Garder mes inscriptions et confirmer le reste", () => envoyer({ action: "conserver", dossier: c.dossier }), "accent"));
    } else if (c.autorise) section.append(bouton("Reconfirmer mes présences",
      () => envoyer({ action: "reconfirmer", dossier: c.dossier }), "accent"));
    else section.append(element("p", "Ce grade ne permet pas de confirmer des présences. Contacte un responsable."));
  }
  const historique = element("section", undefined, "panneau");
  historique.classList.add("historique");
  historique.append(element("h2", messages ? "Avis du site" : "Messages privés simulés"), element("small", "Du plus récent au plus ancien · Heure de Paris"));
  if (!c.messages.length) historique.append(element("p", "Aucun message simulé."));
  for (const m of c.messages) {
    const nom = m.phase === "confirmation" ? "Présences" : "Principal";
    const message = element("article");
    const heure = element("time", format.format(new Date(m.emission)));
    heure.dateTime = m.emission;
    message.append(element("strong", nom + (m.seuil ? " · H−" + m.seuil : " · Avis")),
      heure, element("p", m.texte));
    historique.append(message);
  }
  main.append(historique);
  if (["termine", "expire", "confirmation"].includes(c.phase) && joueur.discord !== "valide") {
    const liaison = element("section", undefined, "panneau");
    liaison.append(element("h2", "Liaison Discord"));
    if (joueur.discord === "attente") liaison.append(element("p", "Validation de la liaison en attente."));
    else if (joueur.discord === "preuve") {
      liaison.append(ligne("Identité Discord", joueur.alias),
        bouton("Demander la liaison Discord", () => envoyer({ action: "lier" })));
    } else {
      if (joueur.motif) liaison.append(ligne("Motif du refus", joueur.motif));
      liaison.append(bouton("Simuler la vérification Discord", () => envoyer({ action: "verifier" })));
    }
    main.append(liaison);
  }
}

function fiche(d, grades) {
  const carte = element("article");
  const compte = d.type === "compte";
  const valider = {
    compte: ["Valider le compte", "Compte validé."],
    discord: ["Valider la liaison", "Liaison validée."],
    secondaire: ["Valider le secondaire", "Secondaire validé."],
    principal: ["Valider le changement", "Changement validé."],
    retour: ["Valider le réexamen", "Réexamen validé."]
  }[d.type];
  const titre = element("h3", d.pseudo);
  titre.id = "fiche-" + d.id;
  carte.setAttribute("aria-labelledby", titre.id);
  carte.append(titre, ligne("Grade WoT", grades[d.wot]));
  const choix = element("select");
  const strateur = element("input");
  strateur.type = "checkbox";
  if (compte) {
    const grade = element("label", "Grade à attribuer");
    grades.forEach((nom, i) => { if (i >= d.wot) choix.add(new Option(nom, String(i))); });
    grade.append(choix);
    const role = element("label", "Strateur", "role");
    role.prepend(strateur);
    function synchroniser() {
      role.hidden = choix.value !== "4";
      if (role.hidden) strateur.checked = false;
    }
    choix.addEventListener("change", synchroniser);
    synchroniser();
    carte.append(grade, role);
  } else if (d.type === "retour") {
    carte.append(ligne("Compte vérifié", d.candidat), ligne("Grade WoT vérifié", grades[d.rangCandidat]),
      element("p", d.reactivation ? "La réactivation impose une nouvelle connexion." :
        "Cette décision permet de présenter le secondaire. Le remplacement fera l’objet d’une décision distincte."));
  } else if (d.candidat) {
    carte.append(ligne(d.type === "principal" ? "Nouveau principal" : "Secondaire proposé", d.candidat),
      ligne("Grade WoT du candidat", grades[d.rangCandidat]), element("p", d.type === "principal"
        ? "Le joueur devra reconfirmer ses présences futures sous " + d.heures + " h."
        : "Le secondaire ne confère aucun droit supplémentaire."));
  } else {
    carte.append(ligne("Grade validé", grades[d.grade]), ligne("Identité Discord", d.alias),
      element("p", "La liaison ne modifie ni le grade ni l’accès au compte."));
  }
  const actions = element("div", undefined, "actions");
  const refus = element("form");
  refus.hidden = true;
  const label = element("label", "Motif du refus");
  const champ = element("textarea");
  champ.maxLength = 300;
  champ.required = true;
  label.append(champ);
  const ouvrir = bouton("Refuser", () => {
    actions.hidden = true;
    refus.hidden = false;
    champ.focus();
  });
  function fermer() {
    refus.hidden = true;
    actions.hidden = false;
    champ.value = "";
    champ.setCustomValidity("");
    ouvrir.focus();
  }
  champ.addEventListener("input", () => champ.setCustomValidity(""));
  refus.addEventListener("keydown", e => { if (e.key === "Escape") fermer(); });
  refus.addEventListener("submit", e => {
    e.preventDefault();
    if (!champ.value.trim()) {
      champ.setCustomValidity("Précise le motif du refus.");
      champ.reportValidity();
      return;
    }
    envoyer({ action: "refuser", id: d.id, motif: champ.value }, "Refus enregistré.");
  });
  refus.append(label, bouton("Annuler", fermer), element("button", "Confirmer le refus", "danger"));
  actions.append(ouvrir, bouton(valider[0], () => {
    const ordre = { action: "valider", id: d.id };
    if (compte) Object.assign(ordre, { grade: Number(choix.value), strateur: strateur.checked });
    envoyer(ordre, valider[1]);
  }, "accent"));
  carte.append(actions, refus);
  return carte;
}

function file(vue) {
  const zone = element("section", undefined, "file");
  if (vue.revue) zone.append(element("p", vue.technique ? "Administration privée" : "Guide · Officier du personnel", "repere"));
  zone.append(element(vue.technique || vue.revue ? "h1" : "h2", "Demandes en attente"));
  zone.id = "demandes";
  if (!vue.technique && !vue.revue) {
    const lien = element("a", "Examiner les demandes (" + vue.demandes.length + ")");
    lien.href = "#demandes";
    zone.tabIndex = -1;
    const panneau = main.querySelector(".panneau");
    if (!panneau.querySelector("a")) panneau.append(lien);
  }
  const compteurs = element("div", undefined, "compteurs");
  ["Membres validés", "Éligibles aux présences", "Discord liés"].forEach((nom, i) => {
    compteurs.append(ligne(nom, String(vue.stats[i])));
  });
  const choix = element("div", undefined, "actions");
  const liste = element("div", undefined, "liste");
  const categories = [["compte", "Comptes"], ["discord", "Discord"]];
  if (vue.revue || vue.membres) categories.push(["secondaire", "Secondaires"], ["principal", "Principaux"], ["retour", "Réexamens"]);
  for (const [type, nom] of categories) {
    const demandes = vue.demandes.filter(d => d.type === type);
    const b = bouton(nom + " (" + demandes.length + ")", () => {
      filtre = type;
      zone.remove();
      file(vue);
      main.querySelector('[aria-pressed="true"]').focus();
    });
    b.setAttribute("aria-pressed", String(filtre === type));
    choix.append(b);
    if (filtre === type) {
      if (!demandes.length) liste.append(element("p", "Aucune demande à traiter."));
      for (const d of demandes) liste.append(fiche(d, vue.grades));
    }
  }
  zone.append(compteurs, choix, liste);
  main.append(zone);
}

function competition(c, ouverte) {
  const section = element("details", undefined, "coupe");
  section.open = ouverte;
  const titre = element("summary", "Compétition · " + c.nom);
  const corps = element("div", undefined, "contenu");
  const portees = { competition: "Par compétition", journee: "Par journée", creneau: "Par créneau" };
  const aide = c.portee === "competition" ? "pour toute la compétition" :
    c.portee === "journee" ? "par journée, heure de Paris" : "par créneau";
  corps.append(element("p", c.ouverte ? "Inscriptions ouvertes" : "Inscriptions closes", "repere"),
    element("p", "Un seul compte de jeu " + aide + ". " +
      (c.discord ? "Les liaisons Discord manquantes sont signalées aux responsables." : "Discord facultatif.")));
  if (c.gestion) {
    const regles = element("fieldset");
    regles.append(element("legend", "Règles de la compétition"));
    function cocher(nom, valeur) {
      const label = element("label", nom, "role");
      const choix = element("input");
      choix.type = "checkbox";
      choix.checked = valeur;
      label.prepend(choix);
      regles.append(label);
      return choix;
    }
    const actif = cocher("Ouvrir les inscriptions", c.ouverte);
    const discord = cocher("Discord obligatoire", c.discord);
    const choix = element("label", "Choix du compte de jeu");
    const champ = element("select");
    for (const [valeur, texte] of Object.entries(portees)) champ.add(new Option(texte, valeur));
    champ.value = c.portee;
    choix.append(champ);
    regles.append(choix, bouton("Enregistrer les règles", () => envoyer({ action: "regles", revision: c.revision,
      ouverte: actif.checked, discord: discord.checked, portee: champ.value }, "Règles enregistrées.")));
    corps.append(regles);
  }
  if (c.bloquee) corps.append(element("p", "Reconfirme tes disponibilités avant de modifier ton inscription."));
  const grille = element("div", undefined, "grille");
  const format = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", weekday: "short",
    day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  corps.append(element("h2", "Créneaux · heure de Paris"));
  c.places.forEach((s, index) => {
    const carte = element("article");
    const horaire = element("h3", format.format(new Date(s.debut)));
    horaire.id = "date-" + index;
    carte.setAttribute("aria-labelledby", horaire.id);
    carte.append(horaire);
    if (c.comptes.length) {
      carte.append(element("strong", s.choix ? "Inscrit avec " + s.choix : "Pas d’inscription"));
      if (!s.futur) carte.append(element("small", "Créneau commencé"));
      else if (c.ouverte && !c.bloquee) {
        const label = element("label", "Mon compte");
        const compte = element("select");
        compte.add(new Option("Aucune inscription", ""));
        for (const j of c.comptes) compte.add(new Option(j.nom + (j.principal ? " · principal" : " · secondaire"), j.nom));
        compte.value = s.choix || "";
        label.append(compte);
        const enregistrer = bouton("Enregistrer ma présence", () => envoyer({ action: "presence",
          index, revision: c.revision, ancien: s.choix, choix: compte.value || null },
        compte.value ? "Présence enregistrée." : "Inscription annulée."), "accent");
        function verifier() {
          enregistrer.disabled = compte.value === (s.choix || "");
          enregistrer.textContent = s.choix && !compte.value ? "Annuler mon inscription" : "Enregistrer ma présence";
        }
        compte.addEventListener("change", verifier);
        verifier();
        carte.append(label, enregistrer);
      }
    }
    if (s.presents) {
      const attente = s.presents.filter(p => p.confirmer).length;
      const nombre = s.presents.length - attente;
      carte.append(element("p", nombre + (nombre > 1 ? " présents" : " présent") +
        (attente ? " · " + attente + " à reconfirmer" : ""), "repere"));
      for (const p of s.presents) carte.append(element("small", p.nom +
        (p.confirmer ? " · à reconfirmer" : "") + (p.manque ? " · Discord à lier" : "")));
    }
    grille.append(carte);
  });
  corps.append(grille);
  section.append(titre, corps);
  main.append(section);
}

function effacerSession() {
  clearTimeout(expiration);
  main.replaceChildren();
  document.title = "Accès au clan · MPP Operations Center";
  avis.textContent = "";
  filtre = "compte";
}

function sessionPrivee(restant) {
  const section = element("section", undefined, "gestion");
  section.setAttribute("aria-label", "Session privée");
  section.append(element("p", "Double vérification simulée · Session de 15 minutes maximum."),
    bouton("Fermer ma session privée", () => envoyer({ action: "deconnexion" })));
  main.append(section);
  clearTimeout(expiration);
  // L’interface masque les données à l’échéance. Le serveur fixe la limite.
  expiration = setTimeout(() => {
    effacerSession();
    erreur.textContent = "Session de simulation terminée.";
    erreur.tabIndex = -1;
    erreur.focus();
  }, restant);
}

async function envoyer(message, confirmation = "") {
  if (enCours) return;
  enCours = true;
  const coupeOuverte = Boolean(main.querySelector(".coupe[open]"));
  const actionCoupe = ["presence", "regles"].includes(message.action);
  main.inert = true;
  main.setAttribute("aria-busy", "true");
  avis.textContent = "";
  erreur.textContent = "";
  try {
    const reponse = await fetch("./action", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(message)
    });
    const vue = await reponse.json();
    if (!reponse.ok) {
      if (reponse.status === 401) effacerSession();
      else if (!actionCoupe || reponse.status !== 409) main.replaceChildren();
      erreur.textContent = vue.erreur;
      return;
    }
    if (vue.fermee) {
      effacerSession();
      blocCompte("Session fermée", "Tu peux fermer cet onglet.");
      return;
    }
    main.replaceChildren();
    document.title = (vue.technique ? "Administration" : vue.revue ? "Guide" : vue.joueur?.pseudo || "MPP") + " · Simulation MPP";
    if (vue.pause) {
      blocCompte("Simulation en pause", "Les modifications sont suspendues. Actualise à la reprise.");
    } else if (vue.suspension) {
      const suspendu = blocCompte("Compte suspendu", "Une nouvelle vérification et l’accord d’un responsable sont nécessaires pour revenir.");
      recours(suspendu, vue.retour);
    } else if (vue.reconnexion) {
      const session = blocCompte("Nouvelle connexion requise", "Tes droits ont changé. Vérifie de nouveau ton identité de jeu.");
      session.append(bouton("Simuler la reconnexion WoT", () => envoyer({ action: "reconnexion" }), "accent"));
    } else if (vue.changement) remplacement(vue);
    else if (vue.joueur) {
      parcours(vue);
      if (vue.secondaire) compteSecondaire(vue.secondaire);
    }
    if (!vue.pause && vue.messages) preferenceMessages(vue.messages);
    if (!vue.pause && vue.demandes) file(vue);
    if (!vue.pause && (vue.membres?.length || vue.delais)) main.append(administration(vue, { element, bouton, ligne, envoyer }));
    if (!vue.pause && vue.competition) competition(vue.competition, coupeOuverte);
    if (vue.technique && Number.isSafeInteger(vue.restant)) sessionPrivee(vue.restant);
    avis.textContent = confirmation;
  } catch {
    effacerSession();
    erreur.textContent = "Service indisponible. Actualise la page pour vérifier ta demande.";
  } finally {
    main.inert = false;
    main.setAttribute("aria-busy", "false");
    enCours = false;
    const cible = erreur.textContent ? erreur :
      message.action === "messages" ? main.querySelector("#preference-messages") : actionCoupe ?
      main.querySelector(message.action === "presence" ? "#date-" + message.index : ".coupe summary") :
      main.querySelector("h1");
    if (cible) {
      cible.tabIndex = -1;
      cible.focus();
    }
  }
}
document.querySelector("#actualiser").addEventListener("click", () => envoyer({ action: "lire" }));
envoyer({ action: "lire" });
