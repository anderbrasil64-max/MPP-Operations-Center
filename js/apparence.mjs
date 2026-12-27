const palette = new Map([
  ["#ff893d", ["orange", "Orange MPP"]], ["#ffbf4a", ["ambre", "Ambre"]],
  ["#4bd9af", ["menthe", "Menthe"]], ["#75bdff", ["bleu", "Bleu glacier"]],
  ["#bd9aff", ["lilas", "Lilas"]], ["#ff8181", ["corail", "Corail"]]
]);
const defaut = "#ff893d";
const valide = s => typeof s === "string" && /^#[0-9a-f]{6}$/.test(s);

// Garder le choix exact sur les boutons. Éclaircir uniquement les petits textes
// et les repères si la couleur ne se distingue pas du fond de l’interface.
export function tons(hex) {
  const couleur = valide(hex) ? hex : defaut;
  const rgb = [1, 3, 5].map(i => Number.parseInt(couleur.slice(i, i + 2), 16));
  const luminance = canaux => {
    const [r, v, b] = canaux.map(c => c <= 10 ? c / 3294.6 : ((c / 255 + .055) / 1.055) ** 2.4);
    return .2126 * r + .7152 * v + .0722 * b;
  };
  let accent = rgb;
  for (let i = 1; i <= 20 && luminance(accent) < .39; i++) {
    accent = rgb.map(c => Math.round(c + (255 - c) * i / 20));
  }
  return {
    couleur, encre: luminance(rgb) > .18 ? "#000000" : "#ffffff",
    accent: "#" + accent.map(c => c.toString(16).padStart(2, "0")).join("")
  };
}

export function appliquerCouleur(hex) {
  const racine = document.documentElement;
  const { couleur, accent, encre } = tons(hex);
  racine.dataset.accent = palette.get(couleur)?.[0] || "personnel";
  racine.style.setProperty("--accent", accent);
  racine.style.setProperty("--choix-compte", couleur);
  racine.style.setProperty("--encre-compte", encre);
}
export function retirerCouleur() {
  const racine = document.documentElement;
  for (const nom of ["--accent", "--choix-compte", "--encre-compte"]) racine.style.removeProperty(nom);
  racine.dataset.accent = "orange";
}

export function apparence(profil, enregistrer) {
  const { element, bouton, champ } = window.MPPUI;
  const annuler = () => appliquerCouleur(profil.couleur);
  const options = { fermetureEchap: true, onClose: annuler };
  const boite = window.MPPDialog.creer("Apparence", options);
  const choix = element("div", { className: "palette-clan" });
  const message = element("p", { className: "field-help", role: "status" });
  const nuance = champ({ id: "palette-personnelle", label: "Couleur personnalisée", type: "color" });
  const code = champ({ id: "code-couleur", label: "Code hexadécimal", maxLength: 7 });
  const touches = new Map();
  function essayer(valeur, saisir = false) {
    const couleur = valeur.toLowerCase();
    const ok = valide(couleur);
    sauver.disabled = !ok;
    code.controle.setAttribute("aria-invalid", String(!ok));
    message.textContent = ok ? "L’aperçu s’applique aux deux espaces. Enregistre pour garder cette couleur sur ton compte." :
      "Saisis # suivi de six chiffres ou lettres de A à F.";
    if (!ok) return;
    if (!saisir) code.controle.value = couleur.toUpperCase();
    nuance.controle.value = couleur;
    appliquerCouleur(couleur);
    touches.forEach((b, cle) => b.setAttribute("aria-pressed", String(cle === couleur)));
  }
  palette.forEach(([id, libelle], hex) => {
    const b = bouton(libelle, () => essayer(hex), { className: "secondary-button", icon: "check" });
    b.dataset.choix = id;
    touches.set(hex, b);
    choix.appendChild(b);
  });
  nuance.controle.addEventListener("input", () => essayer(nuance.controle.value));
  code.controle.addEventListener("input", () => essayer(code.controle.value, true));
  const abandon = bouton("Annuler", () => { annuler(); boite.fermer(); }, { className: "secondary-button", icon: "x" });
  const sauver = bouton("Enregistrer", async () => {
    const couleur = code.controle.value.toLowerCase();
    if (!valide(couleur) || sauver.disabled) return;
    options.fermetureEchap = false;
    for (const controle of boite.overlay.querySelectorAll("input,button")) controle.disabled = true;
    message.textContent = "Enregistrement de la couleur…";
    boite.boite.focus();
    try {
      await enregistrer(couleur);
    } finally {
      // Une expiration de session peut avoir fermé cette boîte entre-temps.
      if (boite.overlay.isConnected) boite.fermer();
    }
  }, { icon: "save" });
  boite.contenu.append(element("p", {}, "Couleur d’accent"), choix,
    element("div", { className: "teinte-libre" }, [nuance.groupe, code.groupe]), message);
  window.MPPNavigation.optionsLocales(boite, message);
  boite.actions.append(abandon, sauver);
  const depart = valide(profil.couleur) ? profil.couleur : defaut;
  essayer(depart);
  boite.focaliser(touches.get(depart) || nuance.controle);
}
