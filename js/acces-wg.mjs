import { administration } from "./administration.mjs?v=0.13.0.16";
import { clientWargaming } from "./client-wargaming.mjs?v=0.13.0.16";
import { creerActivites } from "./activites-wg.mjs?v=0.13.0.16";

const grades = [
  "", "Commandant", "Commandant en second", "Officier du personnel",
  "Officier de combat", "Officier du renseignement", "Quartier-maître",
  "Recruteur", "Officier subalterne", "Soldat", "Recrue", "Réserviste"
];
const gradeValide = (v) => Number.isInteger(v) && v >= 1 && v < grades.length;
const decisions = {
  validation: "Compte validé.", promotion: "Promotion validée.",
  refus_dossier: "Demande refusée.", rejet_promotion: "Promotion refusée."
};

export async function demarrerAcces() {
  const ui = window.MPPUI;
  const { element, bouton } = ui;
  const zone = document.getElementById("contenu");
  const config = window.MPP_CONFIG;
  const ouvert = config.accesWargamingOuvert === true && location.origin === "https://mpp-clan.fr";
  const client = ouvert ? clientWargaming(config.supabaseUrl) : null;
  const navigation = window.MPPNavigation;
  let profilActif, liens;
  let vue = 0;
  let minuterie;
  const texte = (s) => element("p", { className: "wg-texte" }, s);
  const groupe = (...enfants) => element("div", { className: "wg-actions" }, enfants);
  const note = (s, erreur = false) => element("p", {
    className: "wg-note" + (erreur ? " wg-alerte" : ""), role: erreur ? "alert" : "status"
  }, s);
  const secondaire = (s, action, icon = false) =>
    bouton(s, action, { className: "secondary-button", icon });

  function ecran(rubrique, titre, ...enfants) {
    clearTimeout(minuterie);
    navigation.afficherEspace(null);
    const entete = element("h2", { tabIndex: -1 }, titre);
    zone.replaceChildren(element("div", { className: "wg-vue" }, [
      element("div", { className: "wg-entete" }, [
        element("p", { className: "wg-rubrique" }, rubrique), entete
      ]), enfants
    ]));
    zone.removeAttribute("aria-busy");
    entete.focus();
    return ++vue;
  }

  function accueil(message, erreur = false) {
    profilActif = liens = undefined;
    const demarrer = async () => {
      const id = attente("Redirection vers Wargaming…");
      try { await client.commencer(); }
      catch { if (vue === id) accueil("Autorise le stockage de cet onglet pour continuer.", true); }
    };
    ecran("World of Tanks · Europe", "Accès au clan",
      texte("Retrouve tes compétitions, tes présences et les activités du clan."),
      !ouvert ? note("Maintenance en cours. Les connexions et les inscriptions sont suspendues.") :
        message && note(message, erreur),
      bouton("Continuer avec Wargaming", demarrer, { icon: "log-in", disabled: !ouvert, className: "entree-wg" }),
      element("div", { className: "premier-acces" }, [
        window.MPPIcons.creerIcone("users"),
        element("div", {}, [element("strong", {}, "Première connexion ?"),
          texte("Ta demande sera transmise aux responsables du clan après vérification de ton grade.")])
      ]),
      element("div", { className: "entree-privee" }, bouton("Administration", () => {
        administration({ accueil, ecran, config, grades });
      }, { className: "bouton-discret", icon: "shield-check", disabled: !ouvert || window.top !== window })));
  }

  function attente(titre) {
    const id = ecran("Accès au clan", titre);
    zone.setAttribute("aria-busy", "true");
    return id;
  }

  async function deconnexion() {
    const id = attente("Déconnexion…");
    const r = await client.fermer();
    if (vue !== id) return;
    if (r.etat === "ferme") accueil("Tu es déconnecté.");
    else accueil("Accès effacé de cet onglet. La fermeture sur le serveur reste à confirmer.", true);
  }

  function membre(rubrique, titre, ...enfants) {
    ecran(rubrique, titre, ...enfants);
    if (profilActif && liens) {
      const section = rubrique === "Espace membre" ? titre : rubrique;
      navigation.afficherEspace({
        type: "joueur", espace: "Espace joueur", repere: "[-MPP1]", nom: profilActif.pseudo,
        quitter: deconnexion, section: titre === profilActif.pseudo ? "accueil" : section,
        groupes: [
          ["Mon espace", [["accueil", "Accueil du clan", "grille", () => profil()], ...liens.personnel]],
          ["Gestion du clan", liens.gestionClan]
        ]
      });
      zone.querySelector("h2")?.focus({ preventScroll: true });
    }
    minuterie = setTimeout(() => {
      window.MPPDialog.fermer(true);
      deconnexion();
    }, 10 * 60 * 1000);
  }
  const activites = creerActivites({
    client, membre, attente, actif: id => vue === id, courant: () => vue, profil,
    incident, element, bouton, groupe, secondaire, texte, note
  });
  function incident(r) {
    if (r.etat === "indisponible" && client.aUneSession()) {
      profilActif = liens = undefined;
      membre("Espace membre", "Vérification indisponible",
        note("Le serveur ne peut pas confirmer tes droits. Actualise ton profil avant de continuer.", true),
        groupe(bouton("Réessayer", () => profil(), { icon: "refresh" }), secondaire("Quitter la session", deconnexion)));
      return;
    }
    client.oublier();
    accueil(r.etat === "indisponible"
      ? "La vérification est indisponible. Réessaie dans quelques instants."
      : "Accès refusé ou session expirée. Recommence la connexion dans cet onglet.", true);
  }

  async function ouvrir(retour) {
    const id = attente("Vérification de ton compte…");
    const r = await retour.echanger();
    if (vue !== id) return;
    if (r.etat === "actif") return profil();
    if (r.etat === "attente") {
      ecran("Inscription", "En attente de validation",
        texte("Ta fiche est liée à Wargaming. Le grade initial est Réserviste. L’administrateur ou un officier habilité doit valider ton accès."),
        note("Tu pourras te reconnecter après la validation."),
        secondaire("Retour à l’accueil", () => accueil()));
      return;
    }
    incident(r);
  }

  async function decider(dossier, accord) {
    const id = vue;
    const choix = accord ? "Valider" : "Refuser";
    const oui = await ui.confirmer(choix + " la demande ?",
      [dossier.pseudo, grades[dossier.wot]].join(" · ") +
        ". Le serveur vérifiera à nouveau les deux grades avant d’enregistrer ta décision.",
      choix, { danger: !accord });
    if (!oui || vue !== id) return;
    const enCours = attente("Vérification des deux grades…");
    const r = await client.decider(dossier, accord);
    if (vue !== enCours) return;
    if (!Object.hasOwn(decisions, r.etat)) return incident(r);
    return profil(decisions[r.etat]);
  }

  function demande(d) {
    return element("li", { className: "wg-demande" }, [
      element("strong", {}, d.pseudo),
      texte("Grade demandé · " + grades[d.wot]),
      groupe(bouton("Valider", () => decider(d, true), { icon: "check", ariaLabel: "Valider " + d.pseudo }),
        bouton("Refuser", () => decider(d, false), {
          className: "danger-button", icon: "x", ariaLabel: "Refuser " + d.pseudo
        }))
    ]);
  }

  async function profil(message) {
    const id = attente("Contrôle du clan et du grade…");
    const p = await client.moi();
    if (vue !== id) return;
    if (p.etat !== "actif" || typeof p.pseudo !== "string" ||
        !gradeValide(p.grade) || !gradeValide(p.wot) || p.grade < p.wot) return incident(p);
    profilActif = p;
    liens = activites(p);
    let demandes;
    if (p.grade <= 3 && p.droits?.valider === true) {
      const file = await client.file();
      if (vue !== id) return;
      if (file.etat !== "file" || !Array.isArray(file.dossiers)) return incident(file);
      const dossiers = file.dossiers.filter((d) => gradeValide(d.wot) && gradeValide(d.grade) &&
        d.wot > p.grade && d.grade > p.grade && d.pseudo !== p.pseudo);
      demandes = element("section", { className: "wg-file" }, [
        element("h3", {}, "Demandes à valider · " + dossiers.length),
        dossiers.length ? element("ul", {}, dossiers.map(demande)) : texte("Aucune demande en attente.")
      ]);
    }
    const icone = window.MPPIcons.creerIcone;
    const ligne = (iconeNom, classe, libelle, valeur) => element("div", { className: "cartouche " + classe }, [
      icone(iconeNom), element("div", {}, [element("span", {}, libelle), element("strong", {}, valeur)])
    ]);
    const jouer = liens.personnel.find(([k]) => k === "Mes présences");
    const discord = liens.personnel.find(([k]) => k === "Discord");
    const banniere = element("section", { className: "affiche-clan" }, [
      element("span", { className: "surtitre" }, [icone("trophy"), "World of Tanks"]),
      element("h3", {}, jouer ? "Mes compétitions" : "Mon espace clan"),
      element("p", { className: "accroche" }, jouer
        ? "Consulte les prochaines dates et indique tes disponibilités."
        : "Retrouve le clan sur Discord et suis l’évolution de ton grade."),
      jouer ? bouton("Voir le calendrier", jouer[3], { icon: "calendar" }) :
        discord && bouton("Lier mon compte Discord", discord[3], { icon: "discord" })
    ]);
    const fiche = element("section", { className: "fiche-joueur" }, [
      element("h3", {}, "Mon profil"), ligne("users", "membre", "Pseudo", p.pseudo),
      ligne("shield-check", "grade", "Grade MPP", grades[p.grade]),
      ligne("trophy", "membre", "World of Tanks", grades[p.wot])
    ]);
    const acces = [...liens.personnel, ...liens.gestionClan].map(([nom, , ic, lancer]) => secondaire(nom, lancer, ic));
    membre("Accueil du clan", p.pseudo,
      element("div", { className: "sous-entete" }, [
        texte(new Date().toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" })),
        secondaire("Actualiser", () => profil(), "refresh")
      ]),
      message && note(message),
      p.wot < p.grade && note("Ton grade MPP reste inchangé tant que la promotion n’est pas validée."),
      element("div", { className: "accueil-grille" }, [banniere, fiche]),
      acces.length > 0 && element("section", { className: "acces-clan" }, [
        element("h3", {}, "Accès rapides"), element("nav", { ariaLabel: "Activités du clan", className: "wg-navigation" }, acces)
      ]), demandes);
  }

  window.addEventListener("pagehide", () => {
    ++vue;
    clearTimeout(minuterie);
    window.MPPDialog.fermer(true);
    zone.replaceChildren();
  });
  window.addEventListener("pageshow", (e) => { if (e.persisted) location.reload(); });
  if (!ouvert) {
    if (location.hash.startsWith("#mpp-wg=")) history.replaceState(null, "", location.pathname);
    if (location.origin === "https://mpp-clan.fr") clientWargaming(config.supabaseUrl).oublier();
    return accueil();
  }
  const retour = client.preparerRetour();
  if (retour.etat === "refus") return incident(retour);
  if (retour.etat === "pret") return ouvrir(retour);
  if (client.aUneSession()) return profil();
  accueil();
}
