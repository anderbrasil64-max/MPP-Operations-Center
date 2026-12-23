// Module privé. Sa présence dans le dépôt ne modifie pas le site en maintenance.
// L'origine vient de la configuration de la version, jamais du fragment de retour.
const cleOnglet = "mpp.wg.onglet";
const cleJoueur = "mpp.wg.joueur";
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
  async function appel(route, donnees = {}) {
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
      if (!rep.ok) {
        if (rep.status === 401 || rep.status === 403) {
          sessionStorage.removeItem(cleJoueur);
        }
        return { etat: rep.status === 503 ? "indisponible" : "refus" };
      }
      const r = await rep.json();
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
  return Object.freeze({
    async commencer() {
      sessionStorage.removeItem(cleJoueur);
      const verificateur = hex(crypto.getRandomValues(new Uint8Array(32)));
      const empreinte = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(verificateur),
      );
      sessionStorage.setItem(cleOnglet, verificateur);
      location.assign(base + "depart?onglet=" + hex(new Uint8Array(empreinte)));
    },
    terminer(ancienCode) {
      if (!location.hash.startsWith("#mpp-wg=")) {
        return Promise.resolve({ etat: "sans_retour" });
      }
      const ticket = location.hash.slice(8);
      history.replaceState(null, "", location.pathname);
      const verificateur = sessionStorage.getItem(cleOnglet);
      sessionStorage.removeItem(cleOnglet);
      sessionStorage.removeItem(cleJoueur);
      if (!format(ticket) || !format(verificateur)) {
        return Promise.resolve({ etat: "refus" });
      }
      return appel("ouvrir", { ticket, verificateur, ancienCode });
    },
    moi: () => appel("moi"),
    file: () => appel("file"),
    decider: ({ dossier, revision }, accord) =>
      appel("decider", { dossier, revision, accord }),
    async fermer() {
      try {
        return await appel("fermer");
      } finally {
        sessionStorage.removeItem(cleJoueur);
        sessionStorage.removeItem(cleOnglet);
      }
    },
  });
}
