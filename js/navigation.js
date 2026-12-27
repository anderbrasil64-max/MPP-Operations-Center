/* Navigation locale. Les actions déléguées passent par les contrôles de session existants. */
(function initialiserNavigation(global) {
  "use strict";

  const UI = global.MPPUI;
  const State = global.MPPState;
  const app = document.getElementById("app");
  const barre = document.getElementById("barre-clan");
  const nav = document.getElementById("navigation-clan");
  const couleurs = new Map([
    ["orange", "Orange MPP"], ["ambre", "Ambre"], ["menthe", "Menthe"],
    ["bleu", "Bleu glacier"], ["lilas", "Lilas"], ["corail", "Corail"]
  ]);
  const cleCouleur = "mpp_apparence_v1";
  const cleFormat = "mpp_format_v1";
  let installation;
  global.addEventListener("beforeinstallprompt", function (event) {
    event.preventDefault();
    installation = event;
  });
  global.addEventListener("appinstalled", function () { installation = null; });
  let actions = null;
  let section = "accueil";
  let menu = null;

  function choisirCouleur(valeur) {
    document.documentElement.dataset.accent = couleurs.has(valeur) ? valeur : "orange";
  }

  function personnaliser() {
    const dialogue = global.MPPDialog.creer("Apparence", { fermetureEchap: true });
    const groupe = UI.element("div", { className: "palette-clan" });
    const info = UI.element("p", { className: "field-help" }, "La couleur est enregistrée dans ce navigateur.");
    const controles = [];
    function cocher() {
      controles.forEach(function (b) {
        b.setAttribute("aria-pressed", String(b.dataset.choix === document.documentElement.dataset.accent));
      });
    }
    couleurs.forEach(function (libelle, id) {
      const touche = UI.bouton(libelle, function () {
        choisirCouleur(id);
        cocher();
        try { localStorage.setItem(cleCouleur, id); }
        catch (_erreur) { info.textContent = "Cette couleur sera utilisée jusqu’au rechargement."; }
      }, { className: "secondary-button", icon: "check" });
      touche.dataset.choix = id;
      controles.push(touche);
      groupe.appendChild(touche);
    });
    cocher();
    dialogue.contenu.append(UI.element("p", {}, "Couleur d’accent"), groupe, info);
    optionsLocales(dialogue, info);
    dialogue.actions.appendChild(UI.bouton("Terminer", function () { dialogue.fermer(); }, { icon: "check" }));
    dialogue.focaliser(groupe.querySelector('[aria-pressed="true"]'));
  }

  function optionsLocales(dialogue, info) {
    if (["joueur", "officier"].includes(app.dataset.espace)) {
      const compact = UI.caseACocher("format-clan", "Vue compacte de mon profil",
        document.documentElement.dataset.format === "compact");
      compact.controle.addEventListener("change", function () {
        const format = compact.controle.checked ? "compact" : "normal";
        document.documentElement.dataset.format = format;
        try { localStorage.setItem(cleFormat, format); }
        catch { info.textContent = "Le format sera utilisé jusqu’au rechargement."; }
      });
      dialogue.contenu.append(compact.groupe);
      if (installation) dialogue.contenu.append(UI.bouton("Installer MPP", async function () {
        const demande = installation;
        installation = null;
          global.MPPDialog.fermer(true);
        await demande?.prompt().catch(() => {});
      }));
      else if (!global.matchMedia("(display-mode: standalone)").matches) {
        dialogue.contenu.append(UI.element("p", { className: "field-help" },
          "Sur mobile, utilise « Ajouter à l’écran d’accueil » dans le menu du navigateur si proposé. Connexion Internet requise."));
      }
    }
  }

  function fermerMenu(rendreFocus) {
    if (!app.classList.contains("menu-ouvert")) return;
    app.classList.remove("menu-ouvert");
    menu?.setAttribute("aria-expanded", "false");
    if (rendreFocus) menu?.focus();
  }

  function basculer() {
    if (!global.matchMedia("(max-width: 979px)").matches) {
      const reduit = app.classList.toggle("menu-reduit");
      menu.setAttribute("aria-expanded", String(!reduit));
      return;
    }
    if (app.classList.contains("menu-ouvert")) return fermerMenu(true);
    app.classList.add("menu-ouvert");
    menu.setAttribute("aria-expanded", "true");
    nav.querySelector("button")?.focus();
  }

  function groupe(titre, liens) {
    const zone = UI.element("div", { className: "nav-groupe" }, UI.element("p", {}, titre));
    liens.forEach(function ([id, texte, icone, lancer]) {
      const b = UI.bouton(texte, function () {
        fermerMenu(true);
        lancer();
      }, { icon: icone, title: texte, ariaLabel: texte, className: "nav-item" });
      if (id === "demandes") b.classList.add("nav-demandes");
      if (section === id) b.setAttribute("aria-current", "page");
      zone.appendChild(b);
    });
    nav.appendChild(zone);
  }

  function actualiser(page, charge) {
    if (!app || !barre || !nav || !actions) return;
    fermerMenu(false);
    const joueur = State.etat.utilisateur;
    const officier = State.etat.vue === "officier" && State.etat.accesAdmin;
    const visiteur = !joueur || page.matches(".auth-form");
    app.dataset.espace = visiteur ? "visiteur" : officier ? "officier" : "joueur";
    nav.hidden = barre.hidden = visiteur;
    nav.replaceChildren();
    barre.replaceChildren();
    global.scrollTo(0, 0);
    if (visiteur) return;

    if (officier) {
      groupe("Pilotage", [
        ["tableau", "Vue d’ensemble", "grille", actions.tableau],
        ["jour", "Aujourd’hui", "calendar-check", actions.jour],
        ["presences", "Par compétition", "clipboard-list", actions.presences]
      ]);
      const gestion = [
        ["effectif", "Effectif", "users", actions.effectif],
        ["gestion", "Compétitions du clan", "trophy", actions.gestion]
      ];
      if (State.etat.estSuperAdmin) gestion.push(["demandes", "Liaisons Discord", "discord", actions.demandes]);
      gestion.push(["journal", "Journal d’activité", "history", actions.journal]);
      groupe("Gestion du clan", gestion);
      groupe("Mon espace", [
        ["securite", "Sécurité officier", "key", actions.securite],
        ["accueil", "Espace joueur", "house", actions.accueil]
      ]);
    } else {
      groupe("Mon espace", [
        ["accueil", "Accueil du clan", "grille", actions.accueil],
        ["competitions", "Mes compétitions", "trophy", actions.competitions]
      ]);
      const compte = [["code", "Code personnel", "key", actions.code]];
      if (!joueur.discordLie) compte.unshift(["discord", "Liaison Discord", "discord", actions.discord]);
      if (State.estOfficier()) compte.push(["officier", "Espace officier", "shield-check", actions.officier]);
      groupe("Mon compte", compte);
    }
    groupe("Préférences", [["couleurs", "Apparence", "palette", personnaliser]]);
    const court = global.matchMedia("(max-width: 979px)").matches;
    menu = UI.bouton("Menu", basculer, {
      icon: court ? "menu" : "panneau", title: "Menu", className: "nav-toggle", ariaLabel: "Menu"
    });
    menu.setAttribute("aria-controls", "navigation-clan");
    menu.setAttribute("aria-expanded", String(!court && !app.classList.contains("menu-reduit")));
    const quitter = UI.bouton("Se déconnecter", actions.quitter, {
      icon: "log-out", title: "Se déconnecter", ariaLabel: "Se déconnecter", className: "nav-quit"
    });
    const espace = officier ? "Espace officier" : "Espace joueur";
    barre.append(menu, UI.element("span", { className: "nav-lieu" }, espace),
      UI.element("strong", { className: "nav-clan" }, "[-MPP1]"),
      UI.element("span", { className: "identite" }, [
        global.MPPIcons.creerIcone(officier ? "shield-check" : "users"),
        UI.element("span", {}, "Connecté : " + joueur.pseudo)
      ]), quitter);
    nav.inert = barre.inert = charge;
  }

  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") fermerMenu(true);
  });
  document.addEventListener("pointerdown", function (e) {
    if (!nav?.contains(e.target) && !menu?.contains(e.target)) fermerMenu(false);
  });
  document.addEventListener("focusin", function (e) {
    if (!nav?.contains(e.target) && !menu?.contains(e.target)) fermerMenu(false);
  });
  global.matchMedia?.("(max-width: 979px)").addEventListener("change", function (e) {
    fermerMenu(false);
    menu?.setAttribute("aria-expanded", String(!e.matches && !app.classList.contains("menu-reduit")));
    menu?.querySelector("svg")?.replaceWith(global.MPPIcons.creerIcone(e.matches ? "menu" : "panneau"));
  });
  try {
    choisirCouleur(localStorage.getItem(cleCouleur));
    if (localStorage.getItem(cleFormat) === "compact") document.documentElement.dataset.format = "compact";
  }
  catch (_erreur) { choisirCouleur("orange"); }
  // Les vues Wargaming et la direction ne partagent aucun état de connexion.
  function afficherEspace(profil) {
    fermerMenu(false);
    nav.replaceChildren();
    barre.replaceChildren();
    nav.hidden = barre.hidden = !profil;
    app.dataset.espace = profil?.type || "visiteur";
    app.querySelector(".marque h1")?.setAttribute("aria-hidden", String(Boolean(profil)));
    app.classList.remove("wg-connecte");
    if (!profil) {
      menu = null;
      return;
    }
    section = profil.section;
    nav.inert = barre.inert = false;
    nav.setAttribute("aria-label", profil.type === "direction" ? "Administration du clan" : "Navigation du clan");
    for (const [titre, liens] of profil.groupes) if (liens.length) groupe(titre, liens);
    groupe("Préférences", [["couleurs", "Apparence", "palette", profil.apparence || personnaliser]]);
    const court = global.matchMedia("(max-width: 979px)").matches;
    menu = UI.bouton("Menu", basculer, {
      icon: court ? "menu" : "panneau", title: "Menu", className: "nav-toggle", ariaLabel: "Menu"
    });
    menu.setAttribute("aria-controls", "navigation-clan");
    menu.setAttribute("aria-expanded", String(!court && !app.classList.contains("menu-reduit")));
    const quitter = UI.bouton("Se déconnecter", profil.quitter, {
      icon: "log-out", title: "Se déconnecter", className: "nav-quit", ariaLabel: "Se déconnecter"
    });
    barre.append(UI.element("h1", { className: "visually-hidden" }, "MPP Operations Center · " + profil.espace),
      menu, UI.element("span", { className: "nav-lieu" }, profil.espace),
      UI.element("strong", { className: "nav-clan" }, profil.repere),
      UI.element("span", { className: "identite" }, [
        global.MPPIcons.creerIcone(profil.type === "joueur" ? "users" : "shield-check"),
        UI.element("span", {}, profil.type === "direction" ? profil.nom : "Connecté · " + profil.nom)
      ]), quitter);
    global.scrollTo(0, 0);
  }

  function suspendre() {
    if (nav.hidden || barre.hidden) return false;
    fermerMenu(false);
    nav.inert = barre.inert = true;
    return true;
  }

  global.MPPNavigation = Object.freeze({
    afficherEspace, optionsLocales, suspendre,
    actualiser,
    configurer: function (fonctions) { actions = fonctions; },
    selectionner: function (nom) { section = nom; }
  });
})(window);
