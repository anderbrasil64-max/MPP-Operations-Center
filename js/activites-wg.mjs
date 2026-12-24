// Vue du membre. Chaque lecture et chaque décision repassent par la session du serveur.
const dateParis = new Intl.DateTimeFormat("fr-FR", {
  weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris"
});
const dateJour = (d) => dateParis.format(new Date(d.date + "T12:00:00Z"));
function publicCompetition(roles) {
  const liste = String(roles).split(",").map(r => r.trim());
  if (liste.join() === "Officier,Strateur,Soldat,Recrue") return "Tous les membres sauf les Réservistes";
  if (liste.join() === "Officier,Strateur") return "Officier de combat et grades supérieurs";
  return liste.map(r => r === "Strateur" ? "Officier de combat" :
    r === "Officier" ? "Officier du personnel et grades supérieurs" : r).join(", ");
}
const messages = {
  invalide: "Vérifie les champs et les horaires de ta demande.",
  interdit: "Ton grade ne permet pas cette action ou la demande n’est plus disponible.",
  conflit: "La demande a changé ou ne peut plus être modifiée. Recharge les données avant de recommencer.",
  patience: "Un code a déjà été demandé. Attends une minute et vérifie si une validation est en attente."
};

export function creerActivites({
  client, membre, attente, actif, courant, profil, incident, element, bouton, groupe, secondaire, texte, note
}) {
  const ui = window.MPPUI;
  const presences = window.MPPPresences;
  const competitions = window.MPPCompetitions;
  const retour = () => secondaire("Retour au profil", () => profil(), "house");
  const carte = (...enfants) => element("section", { className: "wg-carte" }, enfants);
  const titre = (s) => element("h3", {}, s);
  const entete = (s) => element("p", { className: "wg-rubrique" }, s);
  const options = (liste) => liste.map(value => ({ value, label: value }));
  function afficher(nom, contenu, actualiser, message) {
    membre("Espace membre", nom,
      groupe(retour(), secondaire("Actualiser", () => actualiser(), "refresh")),
      message && note(message), contenu);
  }

  async function appeler(action, valeurs, suite, recharger) {
    const id = attente("Vérification en cours…");
    const r = await client.clan(action, valeurs);
    if (!actif(id)) return;
    if (r.etat === "ok") return suite(r);
    if (!Object.hasOwn(messages, r.etat)) return incident(r);
    membre("Espace membre", "Action interrompue", note(messages[r.etat], true),
      groupe(recharger && secondaire("Recharger", () => recharger(), "refresh"), retour()));
  }
  async function confirmer(titre, details, libelle, danger, suite) {
    const id = courant();
    if (await ui.confirmer(titre, details, libelle, { danger }) && actif(id)) await suite();
  }
  function formulaire(champs, libelle, suite) {
    return element("form", { className: "wg-formulaire", on: {
      submit(e) {
        e.preventDefault();
        if (e.currentTarget.isConnected) suite();
      }
    } }, [champs, bouton(libelle, null, { type: "submit", icon: "save" })]);
  }

  function saisir(d) {
    const statut = ui.select({
      id: "choix-presence", label: "Ma réponse", value: d.statut, options: options(presences.statuts)
    });
    const selection = presences.horaires(d.dispos);
    const cases = presences.horaires(d.horaires).map((h, i) => ({
      horaire: h, ...ui.caseACocher("horaire-" + i, h, !selection.length || selection.includes(h))
    }));
    const horaires = element("fieldset", { className: "wg-heures" }, [
      element("legend", {}, "Mes disponibilités"), cases.map(item => item.groupe)
    ]);
    const erreur = note("Sélectionne au moins un horaire.", true);
    function ajuster() {
      horaires.hidden = !cases.length || !presences.autoriseHoraires(statut.controle.value);
      erreur.hidden = true;
    }
    ajuster();
    statut.controle.addEventListener("change", ajuster);
    const form = formulaire([statut.groupe, horaires, erreur], "Enregistrer ma présence", () => {
      const choix = presences.valeurControle({ date: { dateCompetition: d.date }, statut: statut.controle, cases });
      if (!horaires.hidden && !choix.horairesDisponibles) {
        erreur.hidden = false;
        cases[0].controle.focus();
        return;
      }
      return appeler("presence", {
        jour: d.jour, version: d.version, statut: choix.statut, horaires: choix.horairesDisponibles
      }, () => planning("Réponse enregistrée pour " + d.nom + "."), planning);
    });
    membre("Mes présences", d.nom, texte(dateJour(d)), d.description && texte(d.description), form,
      groupe(secondaire("Retour aux présences", () => planning())));
  }

  function planning(message) {
    return appeler("planning", {}, ({ jours }) => {
      afficher("Mes présences", jours.length ? jours.map(d => carte(
        entete(dateJour(d)), titre(d.nom),
        texte(presences.horaires(d.horaires).join(" · ") || "Horaires à préciser"),
        element("strong", {}, d.statut + (d.dispos ? " · " + d.dispos.split(",").join(" · ") : "")),
        d.suivi && note("Après validation de ton dossier, reconfirme ta réponse sous 24 h. Il reste " +
          Math.max(1, Number(d.suivi.minutes)) + " min. Sans réponse, ta présence future sera annulée."),
        d.suivi && bouton("Reconfirmer ma présence", () => confirmer("Reconfirmer ma présence",
          d.nom + " · " + dateJour(d), "Reconfirmer", false,
          () => appeler("reconfirmer", { jour: d.jour, version: d.version, dossier: d.suivi.dossier },
            () => planning("Présence reconfirmée."), planning)), { icon: "check" }),
        d.ouverture === "Ouverte" ? bouton("Répondre", () => saisir(d), {
          icon: "calendar", ariaLabel: "Répondre pour " + d.nom + " le " + dateJour(d)
        }) : texte("Les réponses sont fermées.")
      )) : texte("Aucune date à venir pour ton grade."), planning, message);
    });
  }

  function feuille(c, d) {
    return appeler("generales", { jour: d.jour, version: c.version }, ({ membres }) => {
      const lignes = membres.map(m => element("li", {}, [
        element("strong", {}, m.pseudo), element("span", {},
          m.statut + (m.horaires ? " · " + m.horaires.split(",").join(" · ") : ""))
      ]));
      const total = membres.filter(m => m.statut === "Présent").length;
      membre("Présences du clan", c.nom, texte(dateJour(d)),
        note("Présents · " + total + " sur " + membres.length),
        lignes.length ? element("ul", { className: "wg-feuille" }, lignes) : texte("Aucun joueur éligible."),
        groupe(secondaire("Retour aux dates", () => gestion(true))));
    }, () => gestion(true));
  }

  function editer(c, dateSeule = false) {
    const nom = ui.champ({ id: "nom-coupe", label: "Nom de la compétition", value: c?.nom, required: true, maxLength: 120 });
    const description = ui.champ({
      id: "description-coupe", label: "Description", multiline: true, value: c?.description, maxLength: 2000
    });
    const statut = ui.select({ id: "etat-coupe", label: "État des inscriptions",
      options: options(competitions.statuts.filter(s => s !== "Archivée")), value: c?.statut || "Brouillon" });
    const publicVise = ui.select({ id: "public-coupe", label: "Joueurs concernés", options: [
      { value: "clan", label: "Tous les membres sauf les Réservistes" },
      { value: "encadrement", label: "Officier de combat et grades supérieurs" },
      { value: "officiers", label: "Officier du personnel et grades supérieurs" }
    ] });
    const date = ui.champ({ id: "date-coupe", label: "Date de jeu", type: "date", required: true });
    const horaires = ui.champ({ id: "heures-coupe", label: "Horaires de Paris", required: true,
      aide: "Sépare les horaires par une virgule, par exemple 20:30, 21:15.", maxLength: 240 });
    const erreur = note("Vérifie le nom, la date et les heures, sans doublons.", true);
    erreur.hidden = true;
    const ajouter = !c || dateSeule;
    const operation = crypto.randomUUID();
    const envoyer = () => {
      const heures = competitions.analyserHoraires(horaires.controle.value);
      if ((!dateSeule && !nom.controle.value.trim()) ||
        (ajouter && (!competitions.dateIsoValide(date.controle.value) || !heures.horaires.length ||
          heures.invalides.length || heures.doublons.length))) {
        erreur.hidden = false;
        return;
      }
      const valeurs = c ? { competition: c.competition, version: c.version } : { operation, public: publicVise.controle.value };
      if (!dateSeule) Object.assign(valeurs, {
        nom: nom.controle.value.trim(), description: description.controle.value.trim(), statut: statut.controle.value
      });
      if (ajouter) Object.assign(valeurs, { date: date.controle.value, horaires: heures.horaires.join(",") });
      return appeler(!c ? "creer" : dateSeule ? "ajouterDate" : "modifier", valeurs,
        () => gestion(false, !c ? "Compétition créée." : dateSeule ? "Date ajoutée." : "Modifications enregistrées."),
        () => gestion(false));
    };
    const contenu = formulaire([
      dateSeule && texte(c.nom), !dateSeule && [nom.groupe, description.groupe, statut.groupe],
      !c && publicVise.groupe, ajouter && [date.groupe, horaires.groupe], erreur
    ], c ? "Enregistrer" : "Créer la compétition", envoyer);
    membre("Compétitions", !c ? "Nouvelle compétition" : dateSeule ? "Ajouter une date" : "Modifier la compétition",
      contenu, groupe(secondaire("Annuler", () => gestion(false))));
  }

  function gestion(consulter, message) {
    const actualiser = () => gestion(consulter);
    return appeler("competitions", {}, ({ competitions: liste }) => {
      const retirer = (c, d) => confirmer("Retirer cette date ?", c.nom + " · " + dateJour(d) +
        ". Seules les dates à venir sans réponse ni rappel peuvent être retirées.", "Retirer", true,
      () => appeler("retirerDate", { competition: c.competition, version: c.version, jour: d.jour },
        () => gestion(false, "Date retirée."), actualiser));
      const fiches = liste.map(c => carte(entete(c.statut), titre(c.nom), c.description && texte(c.description),
        !consulter && texte("Accès · " + publicCompetition(c.public)),
        c.jours.length ? c.jours.map(d => element("div", { className: "wg-ligne" }, [
          element("div", {}, [element("strong", {}, dateJour(d)),
            texte(presences.horaires(d.horaires).join(" · "))]),
          consulter ? secondaire("Voir la feuille", () => feuille(c, d), "users") :
            secondaire("Retirer", () => retirer(c, d), "x")
        ])) : texte("Aucune date programmée."),
        !consulter && groupe(secondaire("Modifier", () => editer(c), "pencil"),
          secondaire("Ajouter une date", () => editer(c, true), "plus"))
      ));
      afficher(consulter ? "Présences du clan" : "Compétitions", [
        !consulter && bouton("Nouvelle compétition", () => editer(), { icon: "plus" }),
        fiches.length ? fiches : texte("Aucune compétition disponible.")
      ], actualiser, message);
    });
  }

  function rappels(message) {
    return appeler("preferences", {}, r => {
      const changer = () => confirmer("Messages privés Discord", r.active ?
        "Les prochains rappels seront désactivés. Le délai de reconfirmation de tes présences restera applicable." :
        "J’accepte les rappels privés 12 h et 2 h avant mon premier créneau et les demandes de reconfirmation. Je pourrai les désactiver ici.",
      r.active ? "Désactiver" : "Activer", false, () => appeler("modifierRappels",
        { active: !r.active, revision: r.revision },
        () => rappels(r.active ? "Rappels désactivés." : "Rappels activés."), rappels));
      afficher("Mes rappels", [carte(titre(r.active ? "Rappels activés" : "Rappels désactivés"),
        texte("Tu peux recevoir un message privé sur Discord 12 h et 2 h avant ton premier créneau de jeu."),
        texte("Après la reprise de ton dossier, tu as 24 h pour reconfirmer tes présences à venir dans « Mes présences »."),
        r.lie ? bouton(r.active ? "Désactiver les rappels" : "Activer les rappels", changer) :
          [note("Fais vérifier ton compte Discord par un supérieur pour recevoir les rappels."),
            secondaire("Ouvrir Discord", () => discord(), "discord")])], rappels, message);
    }, rappels);
  }

  function discord(message) {
    return appeler("discord", {}, (r) => {
      const verifier = (d, accord) => confirmer(accord ? "Valider la liaison ?" : "Refuser la liaison ?",
        d.pseudo + " · Discord · " + d.nom, accord ? "Valider" : "Refuser", !accord,
      () => appeler("deciderDiscord", { demande: d.demande, accord },
        () => discord(accord ? "Liaison validée." : "Liaison refusée."), discord));
      const generer = () => appeler("codeDiscord", { operation: crypto.randomUUID() }, ({ code, fin }) => {
        const limite = new Date(fin);
        const affichage = element("strong", { className: "wg-code" }, code);
        membre("Discord", "Lier mon compte", texte("Utilise la commande /lier dans le serveur Discord du clan avec ce code."),
          affichage, texte("Valable jusqu’à " + limite.toLocaleTimeString("fr-FR", { timeZone: "Europe/Paris" }) +
            " (Paris). Garde ce code privé. Un supérieur vérifiera ta demande."),
          groupe(secondaire("Vérifier ma demande", () => discord(), "refresh")));
        const id = courant();
        setTimeout(() => {
          if (actif(id)) {
            affichage.textContent = "";
            discord("Le délai de liaison est écoulé.");
          }
        }, Math.max(0, Math.min(600000, limite.getTime() - Date.now())));
      }, discord);
      const statut = window.MPPDiscord.presentation({ discordLie: r.lie });
      afficher("Discord", [
        carte(titre(statut.libelle), !r.lie && (r.demande === "en_attente_validation" ?
          texte("Un supérieur doit valider ta demande.") : [
          texte("Un code permet de confirmer ton identité dans le serveur Discord du clan. Il expire après dix minutes."),
          bouton(r.demande === "code_genere" ? "Renouveler le code" : "Obtenir un code", generer, { icon: "key" })
        ])),
        r.demandes.length > 0 && titre("Liaisons à valider · " + r.demandes.length),
        r.demandes.map(d => carte(titre(d.pseudo), texte("Discord · " + d.nom),
          groupe(bouton("Valider la liaison", () => verifier(d, true), { icon: "check" }),
            bouton("Refuser", () => verifier(d, false), { className: "danger-button", icon: "x" }))))
      ], discord, message);
    });
  }

  return (p) => {
    const personnel = [], gestionClan = [];
    if (p.grade < 11 && p.droits?.presence === true) {
      personnel.push(["Mes présences", "Calendrier personnel", "calendar", () => planning()]);
      personnel.push(["Mes rappels", "Rappels privés", "calendar-check", () => rappels()]);
    }
    if (p.droits?.discord === true) personnel.push(["Discord", "Liaison Discord", "discord", () => discord()]);
    if (p.grade <= 4 && p.droits?.presencesGenerales === true) {
      gestionClan.push(["Présences du clan", "Feuilles de présence", "users", () => gestion(true)]);
    }
    if (p.grade <= 4 && p.droits?.competitions === true) {
      gestionClan.push(["Compétitions", "Gestion des compétitions", "trophy", () => gestion(false)]);
    }
    return { personnel, gestionClan };
  };
}
