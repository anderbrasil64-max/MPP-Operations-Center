// Contrôles de la maquette uniquement. L'acteur est imposé par l'onglet.
// Chaque opération est vérifiée à nouveau dans le registre et dans PostgreSQL.
export function administration(vue, { element, bouton, ligne, envoyer }) {
  const conteneur = element("div", undefined, "gestion");
  function nombre(zone, libelle, valeur, maximum) {
    const champ = element("input");
    champ.type = "number";
    champ.min = "1";
    champ.max = String(maximum);
    champ.required = true;
    champ.value = String(valeur);
    const label = element("label", libelle);
    label.append(champ);
    zone.append(label);
    return champ;
  }

  function caseACocher(zone, libelle, valeur) {
    const label = element("label", libelle, "role");
    const champ = element("input");
    champ.type = "checkbox";
    champ.checked = valeur;
    label.prepend(champ);
    zone.append(label);
    return champ;
  }

  function panneau(titre) {
    const zone = element("section", undefined, "panneau");
    zone.append(element("h2", titre));
    conteneur.append(zone);
    return zone;
  }

  for (const suivi of vue.suivis || []) {
    const date = new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeZone: "Europe/Paris" });
    const bloc = panneau("Dossier suspendu · " + suivi.pseudo);
    bloc.append(ligne("Réexamen prévu", date.format(new Date(suivi.reexaminer_le))),
      element("p", suivi.a_revoir ? "Dossier à examiner. Aucune suppression automatique." :
        "Le joueur peut demander une réactivation après vérification de ses comptes."));
  }

  for (const p of vue.membres) {
    const donnees = { cible: p.cible, version: p.version, wot: p.wot, effectif: p.effectif };
    const titre = "Gestion du grade · " + p.pseudo;
    const bloc = panneau(titre);
    bloc.setAttribute("aria-label", titre);
    bloc.append(ligne("Grade en vigueur", vue.grades[p.effectif]), ligne("Rang WoT vérifié", vue.grades[p.wot]));
    const actions = element("select");
    const choix = element("label", "Décision sur le grade");
    choix.append(actions);
    if (p.effectif > p.wot) actions.add(new Option("Valider le rang WoT", "promotion"));
    if (vue.technique && p.effectif < p.wot) actions.add(new Option("Retirer la dérogation", "retrait"));
    if (vue.technique && p.effectif >= p.wot && p.wot > 1) {
      actions.add(new Option("Dérogation temporaire", "temporaire"));
      actions.add(new Option("Dérogation permanente", "permanente"));
    }
    if (actions.length) {
      const formulaire = element("form");
      const grade = element("select");
      for (let i = p.wot - 1; i > 0; i--) grade.add(new Option(vue.grades[i], String(i)));
      const label = element("label", "Grade exceptionnel");
      label.append(grade);
      formulaire.append(choix, label);
      const jours = nombre(formulaire, "Durée de la dérogation en jours", 1, 3650);
      const strateur = caseACocher(formulaire, "Strateur", false);
      const motif = element("textarea");
      motif.required = true;
      motif.maxLength = 300;
      const raison = element("label", "Motif de la décision");
      raison.append(motif);
      formulaire.append(raison, element("button", "Confirmer le grade", "accent"));
      const rang = () => actions.value === "promotion" ? p.wot : actions.value === "retrait" ? null : Number(grade.value);
      function adapter() {
        label.hidden = ["promotion", "retrait"].includes(actions.value);
        jours.parentElement.hidden = jours.disabled = actions.value !== "temporaire";
        strateur.parentElement.hidden = rang() !== 4;
        if (rang() !== 4) strateur.checked = false;
      }
      grade.addEventListener("change", adapter);
      actions.addEventListener("change", adapter);
      adapter();
      motif.addEventListener("input", () => motif.setCustomValidity(""));
      formulaire.addEventListener("submit", e => {
        e.preventDefault();
        if (!motif.value.trim()) {
          motif.setCustomValidity("Précise le motif.");
          motif.reportValidity();
          return;
        }
        envoyer({ action: "grade", ...donnees, nature: actions.value, grade: rang(), strateur: strateur.checked,
          jours: jours.disabled ? null : jours.valueAsNumber, motif: motif.value }, "Décision enregistrée. Nouvelle connexion requise.");
      });
      bloc.append(formulaire);
    }
    if (vue.technique) {
      const detail = element("details");
      detail.append(element("summary", "Suspendre le compte · " + p.pseudo),
        element("p", "Les sessions seront révoquées. Une nouvelle validation sera nécessaire pour revenir."),
        bouton("Confirmer la suspension", () => envoyer({ action: "suspension", ...donnees }, "Compte suspendu."), "danger"));
      bloc.append(detail);
    }
  }

  if (vue.delais) {
    const d = vue.delais;
    const bloc = panneau("Délais et rappels");
    bloc.append(element("p", "Changer une durée ne modifie pas les échéances déjà fixées. Les réglages de rappel et de silence s’appliquent dès le prochain traitement. Les messages privés sont simulés."));
    const formulaire = element("form");
    const changement = nombre(formulaire, "Remplacement du principal en heures", d.heures_remplacement, 720);
    const confirmation = nombre(formulaire, "Reconfirmation en heures", d.heures_confirmation, 720);
    const conservation = nombre(formulaire, "Réexamen des suspensions en jours", d.jours_conservation, 3650);
    const geler = caseACocher(formulaire, "Geler les délais de réponse pendant la pause", d.geler);
    const silence = caseACocher(formulaire, "Silence de minuit à 8 h, heure de Paris", d.silence);
    const rappels = [24, 4, 12, 2].map((h, i) => {
      const nom = i < 2 ? "Remplacement" : "Présences";
      return [h, caseACocher(formulaire, nom + " · H−" + h, d.rappels.includes(h))];
    });
    formulaire.append(element("button", "Enregistrer les délais", "accent"));
    formulaire.addEventListener("submit", e => {
      e.preventDefault();
      envoyer({ action: "delais", version: d.version_regles, changement: changement.valueAsNumber,
        confirmation: confirmation.valueAsNumber, conservation: conservation.valueAsNumber, geler: geler.checked,
        silence: silence.checked, rappels: rappels.filter(([, entree]) => entree.checked).map(([h]) => h) },
      "Délais enregistrés.");
    });
    bloc.append(formulaire);
  }
  return conteneur;
}
