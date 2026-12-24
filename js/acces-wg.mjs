import { clientWargaming } from "./client-wargaming.mjs?v=0.13.0.15";
import { creerActivites } from "./activites-wg.mjs?v=0.13.0.15";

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
    document.getElementById("app").classList.remove("wg-connecte");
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
    const demarrer = async () => {
      const id = attente("Redirection vers Wargaming…");
      try { await client.commencer(); }
      catch { if (vue === id) accueil("Autorise le stockage de cet onglet pour continuer.", true); }
    };
    ecran("World of Tanks · Europe", "Accès au clan",
      texte("Connecte-toi avec ton compte Wargaming pour vérifier ton appartenance au clan et ton grade."),
      !ouvert ? note("Maintenance en cours. Les connexions et les inscriptions sont suspendues.") :
        message && note(message, erreur),
      bouton("Continuer avec Wargaming", demarrer, { icon: "link", disabled: !ouvert }),
      texte("Première connexion ? Ta demande sera transmise aux responsables du clan. Aucun code MPP n’est nécessaire.")
    );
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

  const quitter = () => secondaire("Se déconnecter", deconnexion);
  function membre(rubrique, titre, ...enfants) {
    ecran(rubrique, titre, ...enfants);
    document.getElementById("app").classList.add("wg-connecte");
    minuterie = setTimeout(() => {
      window.MPPDialog.fermer(true);
      deconnexion();
    }, 10 * 60 * 1000);
  }
  const activites = creerActivites({
    client, membre, attente, actif: id => vue === id, courant: () => vue, profil,
    incident, quitter, element, bouton, groupe, secondaire, texte, note
  });
  function incident(r) {
    if (r.etat === "indisponible" && client.aUneSession()) {
      membre("Espace membre", "Vérification indisponible",
        note("Le serveur ne peut pas confirmer tes droits. Actualise ton profil avant de continuer.", true),
        groupe(bouton("Réessayer", () => profil(), { icon: "refresh" }), quitter()));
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
    membre("Espace membre", p.pseudo,
      message && note(message),
      element("dl", { className: "wg-grades" }, [
        element("dt", {}, "Grade MPP"), element("dd", {}, grades[p.grade]),
        element("dt", {}, "World of Tanks"), element("dd", {}, grades[p.wot])
      ]),
      p.wot < p.grade && note("Ton grade MPP reste inchangé tant que la promotion n’est pas validée."),
      activites(p),
      demandes, groupe(secondaire("Actualiser", () => profil(), "refresh"), quitter()));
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
