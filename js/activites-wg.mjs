import { retrouver, retenir, effacerBrouillon } from "./brouillon.mjs?v=0.15.0";
import { calendrier, datesProgrammees, synthese } from "./calendrier.mjs?v=0.15.0";
import { programmation } from "./programmation.mjs?v=0.15.0";
import { creerPilotage } from "./officier.mjs?v=0.15.0";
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
  client, membre, attente, actif, courant, profil, incident, element, bouton, groupe, secondaire, texte, note, identite,
  grades, demandes
}) {
  const ui = window.MPPUI;
  const presences = window.MPPPresences;
  const competitions = window.MPPCompetitions;
  const retour = () => secondaire("Retour au profil", () => profil(), "house");
  const carte = (...enfants) => element("section", { className: "wg-carte" }, enfants);
  const titre = (s) => element("h3", {}, s);
  const entete = (s) => element("p", { className: "wg-rubrique" }, s);
  const options = (liste) => liste.map(value => ({ value, label: value }));
  const pilote = creerPilotage({ membre, appeler, bouton, secondaire, element, groupe, texte, note,
    actif, courant, grades, gestion, demandes, feuille });
  function afficher(nom, contenu, actualiser, message, libelle = nom) {
    const cadre = nom === "Par compétition" || nom === "Compétitions du clan";
    membre(nom, libelle, message && note(message), contenu,
      groupe(cadre ? secondaire("Retour", pilote.accueil, "arrow-left") : retour(),
        secondaire("Actualiser", () => actualiser(), "refresh")));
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
    membre("Mes compétitions", d.nom, texte(dateJour(d)), d.description && texte(d.description), form,
      groupe(secondaire("Retour aux dates", () => planning(null, d.competition))));
  }

  function agenda() {
    return appeler("planning", {}, ({ jours }) => {
      membre("Calendrier personnel", "Calendrier personnel", calendrier(jours, element, bouton));
    }, agenda);
  }

  function ficheCompetition(c, ...actions) {
    return element("section", { className: "wg-carte competition-card" }, [
      titre(c.nom), element("p", { className: "competition-etat", dataset: { etat: c.statut } }, c.statut),
      c.description && texte(c.description), actions
    ]);
  }

  function planning(message, selection) {
    return appeler("planning", {}, ({ jours }) => {
      const parId = new Map();
      for (const d of jours) {
        const cle = d.competition ?? d.jour;
        if (!parId.has(cle)) parId.set(cle, { nom: d.nom, description: d.description,
          statut: d.ouverture, jours: [] });
        parId.get(cle).jours.push(d);
      }
      const cartes = liste => liste.map(d => carte(
        titre(dateJour(d)),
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
      ));
      function ouvrir(c) {
        membre("Mes compétitions", c.nom, c.description && texte(c.description),
          groupe(secondaire("Retour aux compétitions", () => planning(), "arrow-left")),
          element("div", { className: "dates-mpp" }, cartes(c.jours)));
      }
      if (parId.has(selection)) return ouvrir(parId.get(selection));
      afficher("Mes compétitions", jours.length ? [...parId.values()].map(c => {
        const d = c.jours[0], fin = c.jours.at(-1);
        const aConfirmer = c.jours.filter(j => j.suivi).length;
        return ficheCompetition(c,
          texte(d === fin ? dateJour(d) : c.jours.length + " journées · " + dateJour(d) + " – " + dateJour(fin)),
          aConfirmer > 0 && note("Présences à reconfirmer · " + aConfirmer),
          groupe(bouton("Ouvrir", () => ouvrir(c), { icon: "eye", ariaLabel: "Ouvrir " + c.nom })));
      }) : texte("Aucune date à venir pour ton grade."), planning, message);
    });
  }

  function feuille(c, d, sansReponse = false, revenir = () => gestion(true)) {
    return appeler("generales", { jour: d.jour, version: c.version }, ({ membres }) => {
      const lignes = membres.map(m => element("li", {}, [
        element("strong", {}, m.pseudo), element("span", {},
          m.statut + (m.horaires ? " · " + m.horaires.split(",").join(" · ") : ""))
      ]));
      const total = membres.filter(m => m.statut === "Présent").length;
      const heures = presences.horaires(d.horaires).sort();
      const bilan = synthese(heures, membres);
      const objectif = ui.champ({ id: "taille-equipe", label: "Effectif visé par créneau", type: "number",
        aide: "Simulation personnelle, sans compter les remplaçants." });
      objectif.controle.min = "1";
      objectif.controle.max = "150";
      const cibles = [];
      const resume = element("div", { className: "creneaux" }, bilan.map(b => {
        const detail = element("span", { className: "manque" });
        cibles.push(() => {
          const n = objectif.controle.valueAsNumber;
          detail.textContent = n && objectif.controle.validity.valid ?
            (b.presents >= n ? "Équipe complète" : "À pourvoir · " + (n - b.presents)) : "";
        });
        return element("article", { className: "creneau" }, [
          titre(b.heure), element("strong", {}, "Présents · " + b.presents),
          element("span", {}, "Remplaçants · " + b.remplacants), detail
        ]);
      }));
      objectif.controle.addEventListener("input", () => cibles.forEach(f => f()));
      const filtre = ui.select({ id: "statuts-equipe", label: "Réponses de la journée",
        value: sansReponse ? "Non renseigné" : "Tous les joueurs",
        options: options(["Tous les joueurs", ...presences.statuts]) });
      const heure = ui.select({ id: "heure-equipe", label: "Disponibilité",
        options: options(["Toute la journée", ...heures]) });
      const compteur = element("p", { role: "status", className: "wg-texte" });
      function filtrer() {
        const selection = filtre.controle.value;
        const sansHeures = ["Non renseigné", "Absent"].includes(selection);
        heure.controle.disabled = sansHeures;
        if (sansHeures) heure.controle.selectedIndex = 0;
        lignes.forEach((ligne, i) => {
          const m = membres[i];
          ligne.hidden = (filtre.controle.selectedIndex > 0 && selection !== m.statut) ||
            (heure.controle.selectedIndex > 0 && !presences.horaires(m.horaires).includes(heure.controle.value));
        });
        compteur.textContent = "Joueurs affichés · " + lignes.filter(l => !l.hidden).length;
      }
      filtre.controle.addEventListener("change", filtrer);
      heure.controle.addEventListener("change", filtrer);
      filtrer();
      membre("Par compétition", c.nom, texte(dateJour(d)),
        note("Présents sur la journée · " + total + " sur " + membres.length + "   /   Sans réponse · " +
          membres.filter(m => m.statut === "Non renseigné").length),
        heures.length > 0 && [resume, objectif.groupe],
        element("div", { className: "filtres-feuille" }, [filtre.groupe, heures.length > 0 && heure.groupe]), compteur,
        lignes.length ? element("ul", { className: "wg-feuille" }, lignes) : texte("Aucun joueur éligible."),
        groupe(secondaire("Retour aux dates", revenir)));
    }, revenir);
  }

  function reprendre() {
    const b = retrouver(identite());
    if (!b) return gestion(false, "Le brouillon a expiré.");
    return appeler("competitions", {}, ({ competitions: liste }) => {
      const source = liste.find(v => v.competition === b.competition);
      if (b.competition && (!source || source.version !== b.version)) {
        return membre("Compétitions du clan", "Vérifier la version",
          note("La compétition a changé. Ta saisie est affichée ci-dessous pour comparaison. Aucune modification envoyée.", true),
          texte(b.champs.nom), texte(b.champs.description), texte(b.champs.date + " · " + b.champs.horaires),
          secondaire("Revoir les compétitions", () => gestion(false)));
      }
      const prevues = new Set(datesProgrammees(b.champs.date, b.serie).dates);
      if (!b.competition && b.envoi && liste.some(v => v.nom === b.champs.nom.trim() &&
        v.jours.some(d => prevues.has(d.date)))) {
        return gestion(false, "Une compétition de même nom existe déjà sur une date prévue. Vérifie la liste avant de supprimer ton brouillon.");
      }
      editer(source, b.dateSeule, b);
    }, () => gestion(false));
  }
  function proposition() {
    const b = retrouver(identite());
    if (!b) return null;
    return carte(entete("Brouillon dans cet onglet"), titre(b.champs.nom || "Compétition sans titre"),
      b.envoi && texte("Enregistrement à vérifier. La liste du serveur sera relue avant la reprise."),
      groupe(bouton("Reprendre le brouillon", reprendre, { icon: "pencil" }),
        secondaire("Supprimer le brouillon", () => confirmer("Supprimer le brouillon ?",
          "La copie de cet onglet sera effacée.", "Supprimer", true, () => {
            effacerBrouillon();
            return gestion(false);
          }))));
  }
  function editer(c, dateSeule = false, brouillon) {
    if (!brouillon && retrouver(identite())) {
      return gestion(false, "Reprends ou supprime le brouillon en cours avant une nouvelle saisie.");
    }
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
    const operation = brouillon?.operation || crypto.randomUUID();
    const controles = { nom, description, statut, public: publicVise, date, horaires };
    if (brouillon) for (const [k, item] of Object.entries(controles)) item.controle.value = brouillon.champs[k];
    const programme = !c ? programmation(date, horaires, brouillon?.serie) : null;
    const etat = element("small", { className: "etat-brouillon" }, brouillon
      ? "Brouillon restauré. Vérifie les informations avant d’enregistrer."
      : "Brouillon automatique dans cet onglet pendant 30 min. La déconnexion volontaire l’efface.");
    function sauvegarder(envoi = false) {
      const ok = retenir(identite(), { operation, competition: c?.competition, version: c?.version, dateSeule,
        serie: programme?.lire(),
        envoi: envoi || brouillon?.envoi === true,
        champs: Object.fromEntries(Object.entries(controles).map(([k, v]) => [k, v.controle.value])) });
      etat.textContent = ok ? "Brouillon conservé 30 min dans cet onglet. La déconnexion volontaire l’efface." :
        "Brouillon indisponible sur cet appareil. Conserve une copie avant de quitter.";
    }
    const envoyer = () => {
      const heures = competitions.analyserHoraires(horaires.controle.value);
      const prevision = programme?.calcul();
      const serie = programme?.lire();
      if ((!dateSeule && !nom.controle.value.trim()) || prevision?.erreur ||
        (ajouter && (!competitions.dateIsoValide(date.controle.value) || !heures.horaires.length ||
          heures.invalides.length || heures.doublons.length || heures.horaires.length > 32))) {
        erreur.textContent = prevision?.erreur || "Vérifie le nom, la date et les horaires. Indique 1 à 32 horaires différents au format 20:30.";
        erreur.hidden = false;
        erreur.tabIndex = -1;
        erreur.focus();
        return;
      }
      const valeurs = c ? { competition: c.competition, version: c.version } : { operation, public: publicVise.controle.value };
      if (!dateSeule) Object.assign(valeurs, {
        nom: nom.controle.value.trim(), description: description.controle.value.trim(), statut: statut.controle.value
      });
      if (ajouter) Object.assign(valeurs, { date: date.controle.value, horaires: heures.horaires.join(",") });
      if (serie) Object.assign(valeurs, serie);
      sauvegarder(true);
      const action = serie ? "creerSerie" : !c ? "creer" : dateSeule ? "ajouterDate" : "modifier";
      return appeler(action, valeurs,
        () => {
          effacerBrouillon();
          if (serie) return gestion(false, prevision.dates.length === 1 ? "Compétition créée pour 1 journée." :
            "Compétition créée pour " + prevision.dates.length + " journées.");
          return gestion(false, !c ? "Compétition créée." : dateSeule ? "Date ajoutée." : "Modifications enregistrées.");
        },
        () => gestion(false));
    };
    const contenu = formulaire([
      dateSeule && texte(c.nom), !dateSeule && [nom.groupe, description.groupe, statut.groupe],
      !c && publicVise.groupe, programme?.zone || (dateSeule && [date.groupe, horaires.groupe]), etat, erreur
    ], c ? "Enregistrer" : "Créer la compétition", envoyer);
    const modification = () => {
      erreur.hidden = true;
      sauvegarder();
    };
    contenu.addEventListener("input", modification);
    contenu.addEventListener("change", modification);
    membre("Compétitions du clan", !c ? "Nouvelle compétition" : dateSeule ? "Ajouter une date" : "Modifier la compétition",
      contenu, groupe(secondaire("Annuler", () => gestion(false))));
  }

  function gestion(consulter, message) {
    const actualiser = () => gestion(consulter);
    return appeler("competitions", {}, ({ competitions: liste }) => {
      const retirer = (c, d) => confirmer("Retirer cette date ?", c.nom + " · " + dateJour(d) +
        ". Seules les dates à venir sans réponse ni rappel peuvent être retirées.", "Retirer", true,
      () => appeler("retirerDate", { competition: c.competition, version: c.version, jour: d.jour },
        () => gestion(false, "Date retirée."), actualiser));
      function changerEtat(c) {
        const statut = c.statut === "Ouverte" ? "Fermée" : "Ouverte";
        const action = statut === "Fermée" ? "Fermer" : "Ouvrir";
        return confirmer(action + " les inscriptions ?", c.nom + " · Toutes les dates de cette compétition.",
          action, false, () => appeler("modifier", { competition: c.competition, version: c.version,
            nom: c.nom, description: c.description || "", statut },
          () => gestion(false, statut === "Fermée" ? "Inscriptions fermées." : "Inscriptions ouvertes."), actualiser));
      }
      const fiches = liste.map(c => {
        if (consulter) {
          if (!c.jours.length) return ficheCompetition(c, texte("Aucune date programmée."));
          const aujourdHui = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Paris" }).format(new Date());
          const prochaine = c.jours.find(d => d.date >= aujourdHui) || c.jours.at(-1);
          const choix = ui.select({ id: "feuille-" + c.competition, label: "Date de jeu", value: String(prochaine.jour),
            options: c.jours.map(d => ({ value: String(d.jour), label: dateJour(d) })) });
          const selection = () => c.jours.find(d => d.jour === Number(choix.controle.value));
          return ficheCompetition(c, c.jours.length > 1 ? choix.groupe : texte(dateJour(prochaine)),
            groupe(bouton("Consulter les présences", () => feuille(c, selection()), { icon: "clipboard-list" }),
              secondaire("Voir les sans réponse", () => feuille(c, selection(), true), "users")));
        }
        const listeDates = element("div", { className: "dates-mpp", id: "dates-" + c.competition, hidden: true }, [
          c.jours.length ? c.jours.map(d => element("div", { className: "wg-ligne" }, [
            element("div", {}, [element("strong", {}, dateJour(d)), texte(presences.horaires(d.horaires).join(" · "))]),
            secondaire("Retirer", () => retirer(c, d), "x")
          ])) : texte("Aucune date programmée."),
          groupe(secondaire("Ajouter une date", () => editer(c, true), "plus"))
        ]);
        const dates = secondaire("Dates", () => {
          listeDates.hidden = !listeDates.hidden;
          dates.setAttribute("aria-expanded", String(!listeDates.hidden));
        }, "calendar");
        dates.setAttribute("aria-controls", listeDates.id);
        dates.setAttribute("aria-expanded", "false");
        return ficheCompetition(c, texte("Accès · " + publicCompetition(c.public)),
          groupe(secondaire("Modifier", () => editer(c), "pencil"), dates,
            c.statut === "Ouverte" ? secondaire("Fermer", () => changerEtat(c), "x") :
              bouton("Ouvrir", () => changerEtat(c), { icon: "eye" })), listeDates);
      });
      afficher(consulter ? "Par compétition" : "Compétitions du clan", [
        fiches.length ? fiches : texte("Aucune compétition disponible."),
        !consulter && (proposition() || groupe(bouton("Nouvelle compétition", () => editer(), { icon: "plus" })))
      ], actualiser, message, consulter ? "Tableaux de présences" : "Gestion des compétitions");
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
      afficher("Paramètres des rappels Discord", [carte(titre(r.active ? "Rappels activés" : "Rappels désactivés"),
        texte("Tu peux recevoir un message privé sur Discord 12 h et 2 h avant ton premier créneau de jeu."),
        texte("Après la reprise de ton dossier, tu as 24 h pour reconfirmer tes présences à venir dans « Mes compétitions »."),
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
        membre("Liaison Discord", "Lier mon compte", texte("Utilise la commande /lier dans le serveur Discord du clan avec ce code."),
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
      const demande = r.demande === "en_attente_validation";
      afficher("Liaison Discord", [
        element("ol", { className: "parcours-discord" }, [
          element("li", {}, r.lie || demande ? "Compte confirmé avec /lier" : "Utilise /lier sur Discord"),
          element("li", {}, r.lie ? "Liaison validée" : demande ? "Validation en attente" : "Validation par un supérieur"),
          identite()?.grade < 11 && element("li", {}, r.lie
            ? secondaire("Gérer mes rappels", () => rappels(), "message-circle") : "Rappels privés facultatifs")
        ]),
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
    const personnel = [], compte = [], pilotage = [], gestionClan = [];
    const lien = (nom, icone, lancer) => [nom, nom, icone, lancer];
    const jouer = p.grade < 11 && p.droits?.presence === true;
    if (jouer) {
      personnel.push(lien("Mes compétitions", "trophy", () => planning()),
        lien("Calendrier personnel", "calendar", agenda));
    }
    if (p.droits?.discord === true) {
      compte.push(lien("Liaison Discord", "discord", () => discord()));
      if (jouer) compte.push(lien("Paramètres des rappels Discord", "message-circle", () => rappels()));
    }
    if (p.grade <= 4 && p.droits?.presencesGenerales === true && p.droits?.competitions === true) {
      compte.push(lien("Espace officier", "shield-check", pilote.accueil));
      pilotage.push(lien("Vue d’ensemble", "grille", pilote.accueil),
        lien("Aujourd’hui", "calendar-check", pilote.aujourdHui),
        lien("Par compétition", "clipboard-list", () => gestion(true)));
      gestionClan.push(lien("Effectif", "users", () => pilote.effectif()),
        lien("Compétitions du clan", "trophy", () => gestion(false)),
        lien("Journal d’activité", "history", pilote.journal));
    }
    return { personnel, compte, pilotage, gestionClan, proposition, planning, discord, effectif: pilote.effectif };
  };
}
