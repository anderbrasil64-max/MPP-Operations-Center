// L'origine vient de la configuration de la version, jamais du fragment de retour.
const cleOnglet = "mpp.wg.onglet";
const cleJoueur = "mpp.wg.joueur";
const cleReprise = "mpp.wg.reprise";
const hex = (b) =>
  Array.from(b, (v) => v.toString(16).padStart(2, "0")).join("");
const format = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);

export function clientWargaming(origine) {
  if (
    !/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(origine) ||
    location.origin !== "https://mpp-clan.fr"
  ) {
    throw new Error("Configuration invalide");
  }
  const base = origine + "/functions/v1/mpp-comptes-wg/";
  let generation = 0;
  function oublier() {
    generation++;
    sessionStorage.removeItem(cleJoueur);
    sessionStorage.removeItem(cleOnglet);
    sessionStorage.removeItem(cleReprise);
  }
  async function appel(route, donnees = {}) {
    const depart = generation;
    const headers = { "content-type": "application/json" };
    if (route !== "ouvrir") {
      const valeur = sessionStorage.getItem(cleJoueur);
      if (!format(valeur)) return { etat: "refus" };
      headers["x-mpp-session"] = valeur;
    }
    try {
      const rep = await fetch(base + route, {
        method: "POST",
        headers,
        redirect: "error",
        cache: "no-store",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(45000),
        body: JSON.stringify(donnees),
      });
      if (depart !== generation && route !== "fermer") return { etat: "refus" };
      if (!rep.ok) {
        if (route === "clan" && [403, 409, 422, 429].includes(rep.status)) {
          const retour = await rep.json().catch(() => null);
          if (depart !== generation) return { etat: "refus" };
          if (["interdit", "invalide", "conflit", "patience"].includes(retour?.etat)) {
            return { etat: retour.etat };
          }
        }
        if (rep.status === 401 || rep.status === 403) {
          if (depart === generation) oublier();
        }
        return { etat: rep.status === 503 ? "indisponible" : "refus" };
      }
      const r = await rep.json();
      if (depart !== generation && route !== "fermer") return { etat: "refus" };
      if (route !== "ouvrir") return r;
      if (r.etat === "actif" && format(r.session)) {
        sessionStorage.setItem(cleJoueur, r.session);
        return { etat: "actif" };
      }
      return {
        etat: ["attente", "preuve_requise"].includes(r.etat) ? r.etat : "refus",
      };
    } catch {
      return { etat: "indisponible" };
    }
  }
  function preparerRetour() {
    if (!location.hash.startsWith("#mpp-wg=")) return { etat: "sans_retour" };
    const ticket = location.hash.slice(8);
    history.replaceState(null, "", location.pathname);
    const verificateur = sessionStorage.getItem(cleOnglet);
    const reprise = sessionStorage.getItem(cleReprise) === "oui";
    oublier();
    if (!format(ticket) || !format(verificateur)) return { etat: "refus" };
    const depart = generation;
    const limite = performance.now() + 90000;
    let utilise = false;
    return {
      etat: "pret",
      reprise,
      async echanger(ancienCode) {
        if (utilise || depart !== generation || performance.now() >= limite) {
          return { etat: "refus" };
        }
        utilise = true;
        return appel("ouvrir", { ticket, verificateur, ancienCode });
      },
    };
  }
  return Object.freeze({
    preparerRetour,
    aUneSession: () => format(sessionStorage.getItem(cleJoueur)),
    oublier,
    async commencer(reprise = false) {
      oublier();
      const verificateur = hex(crypto.getRandomValues(new Uint8Array(32)));
      const empreinte = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(verificateur),
      );
      sessionStorage.setItem(cleOnglet, verificateur);
      if (reprise === true) sessionStorage.setItem(cleReprise, "oui");
      location.assign(base + "depart?onglet=" + hex(new Uint8Array(empreinte)));
    },
    async terminer(ancienCode) {
      const retour = preparerRetour();
      return retour.etat === "pret" ? retour.echanger(ancienCode) : retour;
    },
    moi: () => appel("moi"),
    clan: (action, champs = {}) => appel("clan", { ...champs, action }),
    file: () => appel("file"),
    decider: ({ dossier, revision }, accord) =>
      appel("decider", { dossier, revision, accord }),
    fermer() {
      const requete = appel("fermer");
      oublier();
      return requete;
    },
  });
}
