import { creerSessionDirection } from "./admin-auth.mjs?v=0.14.0";

const date = new Intl.DateTimeFormat("fr-FR", {
  weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris"
});
const libelleDate = (jour) => date.format(new Date(jour + "T12:00:00Z"));
const maintenant = () => Date.now();
const duree = (fin) => {
  const s = Math.max(0, Math.ceil((fin - maintenant()) / 1000));
  return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
};

export function administration({ accueil, ecran, config, grades }) {
  const { element: el, bouton, champ } = window.MPPUI;
  const navigation = window.MPPNavigation;
  const contenu = document.getElementById("contenu");
  const icone = window.MPPIcons.creerIcone;
  const div = (classe, ...enfants) => el("div", { className: classe }, enfants);
  const texte = (s) => el("p", { className: "wg-texte" }, s);
  const discret = (s, action, icon) => bouton(s, action, { icon, className: "bouton-discret" });
  const lien = (s, action, icon) => bouton(s, action, { icon, className: "secondary-button" });
  let session, donnees, fin, limite, horloge, occupe = false, ferme = false, page = "tableau";
  let veille, miseAJour, recherche = "", decalage = 0;
  const tempsServeur = () => maintenant() + decalage;
  function minuter(d, cible) {
    const reste = d - tempsServeur();
    cible.textContent = reste > 0 ? "Temps restant · " + duree(d - decalage) : "Délai écoulé";
    return reste <= 0;
  }
  const cycle = new AbortController();
  const ecouter = (objet, nom, fn) => objet.addEventListener(nom, fn, { signal: cycle.signal });
  const vision = (identite, ...enfants) => {
    ecran("Administration", identite, ...enfants);
    contenu.querySelector(".wg-vue")?.classList.add("auth-direction");
  };
  function effacer() {
    contenu.querySelectorAll("input").forEach(i => { i.value = ""; });
    window.MPPDialog.fermer(true);
    contenu.replaceChildren();
    navigation.afficherEspace(null);
  }
  async function sortir(message, erreur = false, cache = false) {
    if (ferme) return;
    ferme = true;
    clearInterval(veille);
    miseAJour = undefined;
    clearTimeout(limite);
    clearInterval(horloge);
    cycle.abort();
    donnees = undefined;
    effacer();
    if (!cache) vision("Fermeture de la session…");
    const ok = session ? await session.fermer() : true;
    session = undefined;
    if (!cache) accueil(ok ? message : "Accès effacé de l’onglet. La fermeture distante est à vérifier.", erreur || !ok);
  }
  const quitter = () => sortir("Session administrateur fermée.");
  function expirer() { sortir("Session terminée. Identifie-toi à nouveau.", true); }
  function armer(echeance) {
    if (ferme) return;
    fin = echeance;
    clearTimeout(limite);
    limite = setTimeout(expirer, Math.max(0, fin - maintenant()));
  }
  function refuser() {
    return sortir("Accès administrateur non confirmé. Vérifie tes identifiants et utilise un code récent.", true);
  }
  ecouter(window, "pagehide", () => sortir("", false, true));
  ecouter(document, "visibilitychange", () => {
    if (fin && maintenant() >= fin) expirer();
    else if (!document.hidden && miseAJour) charger("", true);
  });
  ecouter(document, "keydown", e => {
    if (e.key === "Escape" && !donnees && !occupe) sortir("");
  });

  function connexion(second = false) {
    const email = !second && champ({
      id: "adresse-privee", label: "Adresse e-mail", type: "email", required: true,
      placeholder: "ton.adresse@exemple.fr", maxLength: 254, autocomplete: "username"
    });
    const saisie = second ? champ({
      id: "confirmation-privee", label: "Code de vérification", type: "text", required: true,
      inputMode: "numeric", minLength: 6, maxLength: 6, placeholder: "000000", autocomplete: "one-time-code"
    }) : champ({
      id: "acces-prive", label: "Mot de passe", type: "password", required: true,
      autocomplete: "current-password", maxLength: 256
    });
    if (second) saisie.controle.pattern = "[0-9]{6}";
    const valider = bouton(second ? "Ouvrir l’administration" : "Continuer", null,
      { type: "submit", icon: second ? "shield-check" : "log-in" });
    const formulaire = el("form", { className: "wg-formulaire", method: "post" }, [
      email && email.groupe, saisie.groupe, valider
    ]);
    formulaire.addEventListener("submit", async e => {
      e.preventDefault();
      if (occupe || ferme || !formulaire.isConnected || !formulaire.reportValidity()) return;
      occupe = true;
      valider.disabled = true;
      try {
        const action = second ? session.confirmer(saisie.controle.value) :
          session.identifier(email.controle.value.trim(), saisie.controle.value);
        formulaire.reset();
        effacer();
        vision("Vérification en cours…");
        await action;
        if (ferme) return;
        occupe = false;
        if (!second) {
          armer(maintenant() + 180000);
          connexion(true);
          return;
        }
        await charger();
      } catch {
        formulaire.reset();
        await refuser();
      }
    });
    vision(second ? "Vérification en deux étapes" : "Accès privé",
      texte(second ? "Saisis les six chiffres de ton application d’authentification." :
        "Connecte-toi avec ton compte administrateur MPP."), formulaire,
      discret("Retour à la connexion", () => sortir(""), "arrow-left"));
    (email || saisie).controle.focus({ preventScroll: true });
  }

  function ligne(iconeNom, classe, libelle, valeur) {
    return div("cartouche " + classe, icone(iconeNom), div("", el("span", {}, libelle), el("strong", {}, valeur)));
  }
  const total = () => donnees.dossiers.length + donnees.demandes.length;
  const titre = (s) => el("h3", {}, s);
  function rubrique(nom, liste) {
    return el("section", { className: "dashboard-card bloc-direction" }, [titre(nom), liste]);
  }
  function compteur(libelle, n, ic, classe) {
    return div("stat-direction " + classe, icone(ic), div("", el("span", {}, libelle), el("strong", {}, String(n))));
  }
  function agenda() {
    return rubrique("Prochaines dates", donnees.dates.length ? donnees.dates.map(d =>
      div("rang-direction", icone("calendar"), div("grandir", el("strong", {}, d.nom), texte(libelleDate(d.jour)))))
      : div("aucune", icone("calendar"), texte("Aucune date à venir pour les compétitions ouvertes.")));
  }
  function securite() {
    const temps = el("strong", { className: "minuteur-direction" }, duree(fin));
    clearInterval(horloge);
    horloge = setInterval(() => { temps.textContent = duree(fin); }, 1000);
    return rubrique("Session privée", [
      ligne("shield-check", "lie", "Identité", "Administrateur vérifié"),
      ligne("key", "grade", "Authentification", "Deux facteurs"),
      div("cartouche membre", icone("history"), div("", el("span", {}, "Fermeture dans"), temps)),
      texte("Cette session reste dans cet onglet. Le compte technique est absent des effectifs du clan.")
    ]);
  }
  function synthese() {
    const { bilan, dossiers, demandes, dates } = donnees;
    const prochaine = dates[0];
    const carte = el("section", { className: "affiche-clan" }, [
      el("span", { className: "surtitre" }, [icone("trophy"), prochaine ? "Prochaine compétition" : "World of Tanks"]),
      titre(prochaine?.nom || "Même Pas Peur"),
      el("p", { className: "accroche" }, prochaine ? libelleDate(prochaine.jour) : "Les prochaines dates apparaîtront ici dès leur ouverture."),
      bouton("Voir le calendrier", () => afficher("dates"), { icon: "calendar" })
    ]);
    function file(nom, n, i, cible) {
      return el("button", { className: "rang-direction lien-file", type: "button", on: { click: () => afficher(cible) } },
        [icone(i), el("span", { className: "grandir" }, nom), el("strong", {}, String(n))]);
    }
    const promotions = dossiers.filter(d => d.promotion).length;
    return [
      div("metriques",
        compteur("Membres actifs", bilan.actifs, "users", "membre"),
        compteur("Liaisons Discord", bilan.lies, "discord", "attente"),
        compteur("Compétitions ouvertes", bilan.ouvertes, "trophy", "lie"),
        compteur("En attente", total(), "clipboard-list", "grade")),
      div("accueil-grille",
        carte,
        rubrique("Demandes en attente", [
          file("Inscriptions", dossiers.length - promotions, "users", "inscriptions"),
          file("Promotions", promotions, "shield-check", "promotions"),
          file("Discord", demandes.length, "discord", "discord"),
          discret("Toutes les demandes", () => afficher("demandes"), "clipboard-list")
        ])),
      div("duo-direction", agenda(), securite())
    ];
  }

  async function charger(message = "", discret = false) {
    if (occupe || ferme) return;
    occupe = true;
    try {
      const r = await session.appeler({ action: "tableau" });
      if (ferme) return;
      if (r.etat === "maintenance") return sortir("Maintenance en cours. Les décisions sont suspendues.", true);
      if (r.etat !== "file" || !Array.isArray(r.dossiers) || !Array.isArray(r.demandes) ||
          !Array.isArray(r.dates) || !r.bilan || !Number.isSafeInteger(r.fin) || r.fin <= maintenant()) {
        return refuser();
      }
      decalage = Number.isSafeInteger(r.maintenant) ? r.maintenant - maintenant() : 0;
      armer(Math.min(r.fin - decalage, donnees ? fin : maintenant() + 900000));
      const change = !donnees || ["dossiers", "demandes", "renouveler"].some(c =>
        JSON.stringify(r[c]) !== JSON.stringify(donnees[c]));
      donnees = r;
      occupe = false;
      if (discret && miseAJour) {
        miseAJour(change);
        return;
      }
      afficher(page, message);
    } catch { await refuser(); }
  }

  async function examiner(d, discord) {
    if (ferme || occupe) return;
    occupe = true;
    const verrou = document.getElementById("app");
    let ecriture = false;
    try {
      let r;
      if (discord) {
        const accord = await window.MPPUI.confirmer("Valider la liaison Discord ?",
          d.pseudo + " · " + d.nom, "Valider la liaison");
        if (ferme || !accord) return;
        ecriture = true;
        r = await session.appeler({ action: "decider", demande: d.demande, accord: true });
      } else {
        verrou.setAttribute("aria-busy", "true");
        const vue = await session.appeler({ action: "examinerMembre", dossier: d.dossier });
        verrou.removeAttribute("aria-busy");
        if (ferme) return;
        if (vue.etat !== "apercu" || vue.pseudo !== d.pseudo || vue.grade !== d.grade ||
            vue.promotion !== d.promotion || !grades[vue.grade] || !vue.reference ||
            !Number.isSafeInteger(vue.fin) || vue.fin <= tempsServeur()) {
          occupe = false;
          return await charger("Dossier modifié ou vérification indisponible. Aucun accord transmis.");
        }
        const chrono = el("strong", { className: "chrono-mpp", role: "timer" });
        const confirmation = window.MPPUI.confirmer(vue.promotion ? "Valider la promotion ?" : "Valider l’inscription ?",
          [vue.pseudo + " · " + grades[vue.grade] + ". Le clan et le grade seront revérifiés avant validation.", chrono],
          "Valider " + vue.pseudo);
        const verifierFin = () => {
          if (minuter(vue.fin, chrono)) window.MPPDialog.fermer(true);
        };
        verifierFin();
        const rappel = setInterval(verifierFin, 500);
        const accord = await confirmation.finally(() => clearInterval(rappel));
        if (ferme) return;
        if (vue.fin <= tempsServeur()) {
          occupe = false;
          return await charger("Le délai est écoulé. Examine à nouveau le dossier.");
        }
        ecriture = accord;
        r = await session.appeler({ action: "confirmerMembre", reference: vue.reference, accord });
      }
      if (ferme) return;
      occupe = false;
      return await charger(r.etat === "valide" ? "Validation enregistrée. Le membre peut se reconnecter." :
        r.etat === "annule" ? "Décision annulée." : r.etat === "ok" ? "Liaison Discord validée." :
          "Décision non confirmée. Vérifie les demandes avant de réessayer.");
    } catch {
      await sortir(ecriture ? "Réponse interrompue. Vérifie les demandes avant tout nouvel accord." :
        "Session indisponible. Reconnecte-toi pour consulter les demandes.", true);
    } finally {
      verrou.removeAttribute("aria-busy");
      occupe = false;
    }
  }

  async function refuserDiscord(d) {
    if (occupe || ferme) return;
    occupe = true;
    try {
      const ok = await window.MPPUI.confirmer("Refuser la liaison Discord ?", d.pseudo + " · " + d.nom, "Refuser", { danger: true });
      if (ferme || !ok) return;
      const r = await session.appeler({ action: "decider", demande: d.demande, accord: false });
      occupe = false;
      return await charger(r.etat === "ok" ? "Liaison refusée." : "Décision non confirmée. Vérifie la liste.");
    } catch { await sortir("Réponse interrompue. Vérifie la liste avant de réessayer.", true); }
    finally { occupe = false; }
  }

  const onglets = [["demandes", "Toutes"], ["inscriptions", "Inscriptions"], ["promotions", "Promotions"], ["discord", "Discord"]];
  function demandes() {
    const rechercher = champ({ id: "recherche-membre", label: "Rechercher un membre", type: "search",
      placeholder: "Pseudo du joueur", autocomplete: "off", maxLength: 40 });
    const liste = div("liste-direction");
    rechercher.controle.value = recherche;
    const suivi = el("p", { className: "wg-texte suivi-file" });
    const heures = new Intl.DateTimeFormat("fr-FR", { timeStyle: "medium", timeZone: "Europe/Paris" });
    let delais = [];
    const filtres = div("filtres-direction", onglets.map(([cle, nom]) => {
      const b = lien(nom, () => afficher(cle), false);
      b.setAttribute("aria-pressed", String(cle === page));
      return b;
    }));
    function maj() {
      recherche = rechercher.controle.value;
      const filtre = recherche.trim().toLowerCase();
      const tous = [...donnees.dossiers.map(d => ({ d, type: d.promotion ? "promotions" : "inscriptions" })),
        ...donnees.demandes.map(d => ({ d, type: "discord" })),
        ...(donnees.renouveler || []).map(d => ({ d: { pseudo: d.pseudo, grade: 1, finPreuve: 0 }, type: "inscriptions" }))];
      delais = [];
      const lignes = tous.filter(({ d, type }) => (page === "demandes" || page === type) && d.pseudo.toLowerCase().includes(filtre));
      liste.replaceChildren(...lignes.map(({ d, type }) => {
        const discord = type === "discord";
        const detail = discord ? "Discord · " + d.nom : (d.promotion ? "Promotion" : "Inscription") + " · " + grades[d.grade];
        const action = bouton(discord ? "Valider" : "Examiner", () => examiner(d, discord),
          { icon: discord ? "check" : "eye", ariaLabel: (discord ? "Valider la liaison de " : "Examiner ") + d.pseudo });
        const chrono = !discord && d.grade === 1 && Number.isSafeInteger(d.finPreuve) &&
          el("strong", { className: "chrono-mpp", role: "timer" });
        if (chrono) delais.push(() => {
          if (minuter(d.finPreuve, chrono)) {
            action.hidden = action.disabled = true;
            chrono.textContent = "Reconnexion Wargaming requise";
          }
        });
        return div("rang-direction", icone(discord ? "discord" : "users"),
          div("grandir", el("strong", {}, d.pseudo), texte(detail), chrono),
          div("actions-direction", action,
          discord && bouton("Refuser", () => refuserDiscord(d), {
            className: "danger-button", icon: "x", ariaLabel: "Refuser la liaison de " + d.pseudo
          })));
      }));
      if (!lignes.length) liste.append(div("aucune", icone("check"), texte(filtre ? "Aucun membre trouvé." : "Aucune demande en attente.")));
      delais.forEach(f => f());
    }
    rechercher.controle.addEventListener("input", maj);
    miseAJour = change => {
      if (change) {
        const focus = liste.contains(document.activeElement) && document.activeElement.getAttribute("aria-label");
        maj();
        if (focus) (Array.from(liste.querySelectorAll("button")).find(b =>
          b.getAttribute("aria-label") === focus && !b.disabled) || rechercher.controle).focus({ preventScroll: true });
        const compteur = document.querySelector(".nav-demandes");
        if (compteur) {
          compteur.title = "Demandes · " + total();
          compteur.setAttribute("aria-label", compteur.title);
          compteur.querySelector(".button-label").textContent = compteur.title;
        }
      }
      suivi.textContent = "À jour à " + heures.format(tempsServeur()) + " · Actualisation automatique toutes les 25 s";
    };
    miseAJour(true);
    horloge = setInterval(() => delais.forEach(f => f()), 1000);
    veille = setInterval(() => {
      if (!document.hidden && !document.getElementById("modal-overlay")) charger("", true);
    }, 25000);
    return rubrique("File de validation", [filtres, rechercher.groupe, suivi, liste,
      texte("Pour valider le commandant, sa connexion Wargaming doit dater de moins de cinq minutes.")]);
  }

  function afficher(cible, message = "") {
    if (occupe || ferme) return;
    if (maintenant() >= fin) return expirer();
    clearInterval(horloge);
    clearInterval(veille);
    const entree = !miseAJour;
    miseAJour = undefined;
    page = cible;
    const selection = onglets.some(([id]) => id === cible) && cible !== "discord" ? "demandes" : cible;
    const noms = { tableau: "Tableau de bord", dates: "Calendrier du clan", demandes: "Demandes",
      discord: "Liaisons Discord", securite: "Sécurité du compte" };
    const liens = (c, nom, ic) => [c, nom, ic, () => afficher(c)];
    navigation.afficherEspace({
      type: "direction", espace: "Administration", repere: "MPP", nom: "Administrateur",
      section: selection, quitter, groupes: [
        ["Pilotage", [liens("tableau", "Tableau de bord", "grille"), liens("demandes", "Demandes · " + total(), "clipboard-list")]],
        ["Gestion du clan", [liens("dates", "Calendrier", "calendar"), liens("discord", "Liaisons Discord", "discord")]],
        ["Compte privé", [liens("securite", "Sécurité", "key")]]
      ]
    });
    const vue = cible === "tableau" ? synthese() : cible === "dates" ? agenda() :
      cible === "securite" ? securite() : demandes();
    const h = el("h2", { tabIndex: -1 }, noms[selection]);
    const rafraichir = lien("Actualiser", async () => {
      rafraichir.disabled = true;
      await charger("Données actualisées.");
      rafraichir.disabled = false;
    }, "refresh");
    contenu.replaceChildren(div("wg-vue vue-direction",
      div("entete-direction", div("", h, texte(date.format(new Date()))), rafraichir),
      message && el("p", { className: "wg-note", role: "status" }, message), vue));
    h.focus({ preventScroll: true });
    if (!miseAJour) recherche = "";
    else if (entree && !document.hidden) charger("", true);
  }
  try {
    session = creerSessionDirection(config);
    connexion();
  } catch { refuser(); }
}
