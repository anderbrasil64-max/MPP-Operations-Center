import { synthese } from "./calendrier.mjs?v=0.15.0";

const dateParis = new Intl.DateTimeFormat("fr-FR", { dateStyle: "full", timeZone: "Europe/Paris" });
const instant = new Intl.DateTimeFormat("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Paris" });
const libelleDate = date => date ? instant.format(new Date(date)) : "Jamais";
const compte = (liste, statut) => liste.filter(m => m.statut === statut).length;
const normaliser = mot => mot.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

export function creerPilotage({ membre, appeler, bouton, secondaire, element, groupe, texte, note,
  actif, courant, grades, gestion, demandes, feuille }) {
  const ui = window.MPPUI;
  const icone = window.MPPIcons.creerIcone;
  const tableau = (caption, entetes, lignes) => ui.tableau(entetes, lignes, { caption, rowHeaders: true });
  const retour = () => secondaire("Retour", () => accueil(), "arrow-left");
  const actualiser = ouvrir => secondaire("Actualiser", () => ouvrir(), "refresh");
  const date = () => element("p", { className: "date-clan wg-texte" }, dateParis.format(new Date()));
  function accueil() {
    return appeler("tableau", {}, ({ joueurs: j, competitions: c }) => {
      const bloc = (titre, symbole, lignes) => element("section", { className: "dashboard-card" }, [
        element("h3", {}, [icone(symbole), titre]),
        lignes.map(([nom, valeur]) => element("div", { className: "dashboard-metric" }, [
          element("span", {}, nom), element("strong", {}, String(valeur))
        ]))
      ]);
      membre("Vue d’ensemble", "Tableau de bord officier",
        element("div", { className: "sous-entete" }, [date(), actualiser(accueil)]),
        element("div", { className: "dashboard-grid" }, [
          bloc("Joueurs", "users", [["Total", j.total], ["Actifs", j.actifs], ["Inactifs", j.inactifs], ["Suspendus", j.suspendus]]),
          bloc("Activité", "activite", [["Connectés ≤ 7 jours", j.semaine], ["Connectés ≤ 30 jours", j.mois],
            ["Inactifs > 30 jours", j.anciens], ["Jamais connectés", j.jamais]]),
          bloc("Compétitions", "trophy", [["Ouvertes", c.ouvertes], ["Brouillons", c.brouillons],
            ["Fermées", c.fermees], ["Archivées", c.archivees]])
        ]),
        element("section", { className: "affiche-clan suivi-clan" }, [
          element("span", { className: "surtitre" }, [icone("trophy"), "Suivi du clan"]),
          element("h3", {}, "Présences du jour"),
          element("p", { className: "accroche" }, "Consulte les réponses du clan et les effectifs par créneau."),
          bouton("Présences du jour", aujourdHui, { icon: "calendar-check" })
        ]),
        element("nav", { ariaLabel: "Accès rapides", className: "wg-navigation" }, [
          secondaire("Consulter les présences", () => gestion(true), "clipboard-list"),
          secondaire("Gérer les compétitions", () => gestion(false), "trophy"),
          secondaire("Voir les joueurs", () => effectif(), "users"),
          secondaire("Consulter le journal", journal, "history")
        ]));
    }, accueil);
  }

  function indicateurs(membres, nombre) {
    const valeurs = [["Présents", compte(membres, "Présent")], ["Remplaçants", compte(membres, "Remplaçant")],
      ["Absents", compte(membres, "Absent")], ["Sans réponse", compte(membres, "Non renseigné")]];
    if (nombre !== undefined) valeurs.unshift(["Compétitions", nombre]);
    return element("div", { className: "totaux-clan" }, valeurs.map(([nom, chiffre]) =>
      element("div", { className: "stat-card", dataset: { etat: nom } },
        [element("strong", {}, String(chiffre)), element("span", {}, nom)])));
  }

  function soiree(d) {
    const membres = d.membres;
    const parHeure = synthese(window.MPPPresences.horaires(d.horaires), membres);
    const liste = element("div");
    let filtre = false;
    const bascule = secondaire("Voir les sans réponse", () => { filtre = !filtre; afficher(); }, "users");
    function afficher() {
      const lignes = filtre ? membres.filter(m => m.statut === "Non renseigné") : membres;
      bascule.querySelector(".button-label").textContent = filtre ? "Tous les joueurs" : "Voir les sans réponse";
      liste.replaceChildren(lignes.length ?
        tableau(filtre ? "Sans réponse" : "Présences du jour", ["Joueur", "Statut", "Horaires"],
          lignes.map(m => [m.pseudo, m.statut, m.horaires.split(",").join(" · ") || "—"])) :
        texte(filtre ? "Tous les joueurs ont répondu." : "Aucun joueur éligible."));
    }
    afficher();
    const consulter = () => appeler("competitions", {}, ({ competitions }) => {
      const c = competitions.find(c => c.jours.some(j => j.jour === d.jour));
      if (!c) return aujourdHui();
      return feuille(c, c.jours.find(j => j.jour === d.jour), false, aujourdHui);
    }, aujourdHui);
    return element("section", { className: "wg-carte soiree-clan" }, [
      element("h3", {}, d.nom), indicateurs(membres), liste,
      parHeure.length > 0 && tableau("Effectif du jour par horaire", ["Horaire", "Présents", "Remplaçants"],
        parHeure.map(b => [b.heure, String(b.presents), String(b.remplacants)])),
      groupe(bouton("Consulter les présences", consulter, { icon: "clipboard-list" }), bascule)
    ]);
  }
  function aujourdHui() {
    return appeler("aujourdhui", {}, ({ jours }) => {
      membre("Aujourd’hui", "Présences du jour",
        element("div", { className: "sous-entete" }, [date(), actualiser(aujourdHui)]),
        indicateurs(jours.flatMap(d => d.membres), jours.length),
        jours.length > 1 && texte("Chaque joueur est compté une fois par compétition."),
        jours.length ? jours.map(soiree) : texte("Aucune compétition prévue aujourd’hui."), groupe(retour()));
    }, aujourdHui);
  }

  function effectif(message) {
    return appeler("effectif", {}, async ({ membres }) => {
      const id = courant();
      const file = await demandes();
      if (!file || !actif(id)) return;
      const recherche = ui.champ({ id: "chercher-joueur", type: "search", label: "Rechercher", placeholder: "Pseudo ou rôle" });
      const statut = ui.select({ id: "statut-joueur", label: "Statut",
        options: ["Tous", "Actif", "Inactif", "Suspendu"].map(value => ({ value, label: value })) });
      const resultats = element("div");
      const extrait = element("p", { className: "field-help", role: "status" });
      let croissant = true;
      function filtrer() {
        const terme = normaliser(recherche.controle.value);
        const liste = membres.filter(m => (statut.controle.value === "Tous" || statut.controle.value === m.statut) &&
          normaliser(m.pseudo + " " + grades[m.grade]).includes(terme));
        liste.sort((a,b) => (croissant ? 1 : -1) * a.pseudo.localeCompare(b.pseudo, "fr", { numeric:true }));
        const tri = secondaire(croissant ? "Pseudo ↑" : "Pseudo ↓", () => {
          croissant = !croissant;
          filtrer();
          resultats.querySelector("button")?.focus();
        }, false);
        extrait.textContent = "Joueurs affichés · " + liste.length;
        resultats.replaceChildren(liste.length ? tableau("Liste des joueurs",
          [{ contenu: tri, libelle: "Pseudo", attributs: { ariaSort: croissant ? "ascending" : "descending" } },
            "Rôle dans le clan", "Statut", "Dernière connexion"],
          liste.map(m => [m.pseudo, grades[m.grade], m.statut, libelleDate(m.connexion)])) : texte("Aucun joueur trouvé."));
      }
      recherche.controle.addEventListener("input", filtrer);
      statut.controle.addEventListener("change", filtrer);
      filtrer();
      membre("Effectif", "Gestion des joueurs", message && note(message), file.zone,
        element("div", { className: "filtres-feuille" }, [recherche.groupe, statut.groupe]), extrait, resultats,
        groupe(retour(), actualiser(effectif)));
    }, effectif);
  }

  function journal() {
    return appeler("journal", {}, ({ lignes }) => {
      const recherche = ui.champ({ id: "filtre-journal", label: "Filtrer le journal", type: "search",
        placeholder: "Joueur, action ou compétition" });
      const resultat = element("div");
      function filtrer() {
        const mot = normaliser(recherche.controle.value);
        const liste = lignes.filter(l => normaliser([l.pseudo, l.action, l.details].join(" ")).includes(mot));
        resultat.replaceChildren(liste.length ?
          tableau("Activité des compétitions", ["Date", "Utilisateur", "Action", "Détails"],
            liste.map(l => [libelleDate(l.date), l.pseudo, l.action, l.details])) :
          texte(mot ? "Aucune action ne correspond à ta recherche." : "Aucune activité à afficher."));
      }
      recherche.controle.addEventListener("input", filtrer);
      filtrer();
      membre("Journal d’activité", "Journal d’activité", recherche.groupe,
        texte("Les 200 dernières actions des membres sur les compétitions et les présences, en heure de Paris."),
        resultat, groupe(retour(), actualiser(journal)));
    }, journal);
  }

  return { accueil, effectif, journal, aujourdHui };
}
