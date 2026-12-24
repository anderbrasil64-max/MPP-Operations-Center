// Une instance par ouverture. Aucun renouvellement automatique ni stockage navigateur.
const uuid = (id) => typeof id === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);

export function creerSessionDirection(configuration) {
  const { supabaseUrl, supabasePublishableKey } = configuration;
  if (location.origin !== "https://mpp-clan.fr" || window.top !== window ||
      !/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(supabaseUrl) ||
      !supabasePublishableKey.startsWith("sb_publishable_")) throw new Error("Accès indisponible");

  let preuve, facteur, fermee = false, autorisee = false;
  const verifier = (ok) => { if (!ok) throw new Error("Identification refusée"); };
  const requete = (route, valeur, session, sortie = false) => {
    const headers = { apikey: supabasePublishableKey, "content-type": "application/json" };
    if (session) headers.authorization = "Bearer " + session;
    if (route.startsWith("/functions/")) headers["x-mpp-direction"] = "web";
    return fetch(supabaseUrl + route, {
      method: valeur === null ? "GET" : "POST", headers,
      body: valeur === null ? undefined : JSON.stringify(valeur),
      credentials: "omit", redirect: "error", cache: "no-store",
      keepalive: sortie, signal: AbortSignal.timeout(15000), referrerPolicy: "no-referrer"
    });
  };
  const sortir = async (jeton) => {
    if (!jeton) return true;
    try {
      const rep = await requete("/auth/v1/logout?scope=local", {}, jeton, true);
      return rep.ok || rep.status === 401;
    } catch { return false; }
  };
  async function fermer() {
    fermee = true;
    autorisee = false;
    const jeton = preuve;
    preuve = facteur = undefined;
    return sortir(jeton);
  }
  async function authentifier(route, valeur) {
    verifier(!fermee);
    const reponse = requete("/auth/v1/" + route, valeur, preuve);
    valeur = null;
    const rep = await reponse;
    verifier(rep.ok);
    const resultat = await rep.json();
    if (fermee) {
      if (resultat.access_token) await sortir(resultat.access_token);
      throw new Error("Session fermée");
    }
    return resultat;
  }
  function retenir(r) {
    verifier(typeof r.access_token === "string" && r.access_token.length > 32);
    preuve = r.access_token;
  }
  async function identifier(email, password) {
    verifier(!preuve && !fermee);
    const enCours = authentifier("token?grant_type=password", { email, password });
    email = password = "";
    retenir(await enCours);
    const profil = await authentifier("user", null);
    const choix = profil.factors?.filter(f => f.status === "verified" && f.factor_type === "totp");
    verifier(profil.email_confirmed_at && choix?.length === 1 && uuid(choix[0].id));
    facteur = choix[0].id;
  }
  async function confirmer(code) {
    verifier(!!preuve && uuid(facteur) && !autorisee && /^\d{6}$/.test(code));
    const route = "factors/" + facteur;
    const defi = await authentifier(route + "/challenge", {});
    verifier(uuid(defi.id));
    const enCours = authentifier(route + "/verify", { challenge_id: defi.id, code });
    code = "";
    retenir(await enCours);
    autorisee = true;
    facteur = undefined;
  }
  async function appeler(action) {
    verifier(!fermee && autorisee && preuve);
    const r = await requete("/functions/v1/mpp-direction-session/direction", action, preuve);
    verifier(!fermee && r.ok);
    const d = await r.json();
    verifier(!fermee && d && typeof d.etat === "string" && d.etat !== "refus");
    return d;
  }
  return { identifier, confirmer, appeler, fermer };
}
