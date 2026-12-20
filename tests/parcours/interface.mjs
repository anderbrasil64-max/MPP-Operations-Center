const main = document.querySelector("main");
const avis = document.querySelector("#avis");
const erreur = document.querySelector("#erreur");
let enCours = false;
let filtre = "compte";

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
  section.append(element("h2", "Compte secondaire"), ligne("Identité WoT simulée", "Sommet"));
  if (s.statut === "validee") section.append(element("p", "Secondaire validé. Tes droits restent ceux de ton principal."));
  else if (s.statut === "attente") section.append(element("p", "Validation du secondaire en attente."));
  else {
    if (s.motif) section.append(ligne("Motif du refus", s.motif));
    section.append(bouton("Demander l’ajout de Sommet", () => envoyer({ action: "secondaire" }), "accent"));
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

function remplacement({ changement: c, joueur, grades }) {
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
      () => envoyer({ action: "proposer", tentative: c.tentative }), "accent"));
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
    for (const slot of c.creneaux) section.append(ligne(format.format(new Date(slot.debut)), libelles[slot.etat]));
  }
  if (c.phase === "confirmation") {
    if (c.autorise) section.append(bouton("Reconfirmer mes présences", () => envoyer({ action: "reconfirmer" }), "accent"));
    else section.append(element("p", "Ce grade ne permet pas de confirmer des présences. Contacte un responsable."));
  }
  const historique = element("section", undefined, "panneau");
  historique.classList.add("historique");
  historique.append(element("h2", "Messages privés simulés"), element("small", "Du plus récent au plus ancien · Heure de Paris"));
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
        ? "Le joueur devra reconfirmer ses présences futures sous 24 h."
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
  if (vue.revue) zone.append(element("p", "Guide · Officier du personnel", "repere"));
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
  if (vue.revue) categories.push(["secondaire", "Secondaires"], ["principal", "Principaux"], ["retour", "Réexamens"]);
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

async function envoyer(message, confirmation = "") {
  if (enCours) return;
  enCours = true;
  main.inert = true;
  main.setAttribute("aria-busy", "true");
  avis.textContent = "";
  erreur.textContent = "";
  try {
    const reponse = await fetch("./action", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(message)
    });
    const vue = await reponse.json();
    main.replaceChildren();
    if (!reponse.ok) {
      erreur.textContent = vue.erreur;
      return;
    }
    document.title = (vue.revue ? "Guide" : vue.joueur?.pseudo || "MPP") + " · Simulation MPP";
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
    if (!vue.pause && vue.demandes) file(vue);
    avis.textContent = confirmation;
  } catch {
    main.replaceChildren();
    erreur.textContent = "Service indisponible. Actualise la page pour vérifier ta demande.";
  } finally {
    main.inert = false;
    main.setAttribute("aria-busy", "false");
    enCours = false;
    const cible = erreur.textContent ? erreur : main.querySelector(confirmation ? ".file h1, .file h2" : "h1");
    if (cible) {
      cible.tabIndex = -1;
      cible.focus();
    }
  }
}
document.querySelector("#actualiser").addEventListener("click", () => envoyer({ action: "lire" }));
envoyer({ action: "lire" });
