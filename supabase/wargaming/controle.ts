// OpenID EU. Le pilote temporaire et la liaison privée ont des chemins distincts.
export const nomFonction = "mpp-qualification-wg";
export const nomComptes = "mpp-comptes-wg";
export const siteMPP = "https://mpp-clan.fr";
const fournisseur = "https://eu.wargaming.net/id/openid/";
const ns = "http://specs.openid.net/auth/2.0";
const selection = ns + "/identifier_select";
const cookie = "__Host-mpp-wg";
const duree = 300_000;
const marge = 30_000;
const obligatoires = [
  "op_endpoint",
  "claimed_id",
  "identity",
  "return_to",
  "response_nonce",
  "assoc_handle",
];
// Wargaming peut joindre l'extension PAPE. Ses indications sont vérifiées
// avec le reste du message et ne confèrent aucun droit ni second facteur MPP.
const pape = [
  "ns.pape",
  "pape.auth_policies",
  "pape.auth_level.ns.nist",
  "pape.auth_level.nist",
];
const admis = new Set([
  "mode",
  "ns",
  "sig",
  "signed",
  ...obligatoires,
  ...pape,
]);
const protection = {
  "Cache-Control": "no-store, private",
  "Content-Type": "text/plain; charset=utf-8",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  "X-Robots-Tag": "noindex, nofollow",
};
const optionsCookie = "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=";

function exiger(condition: unknown): asserts condition {
  if (!condition) throw new Error("REFUS");
}
function hex(octets: Uint8Array) {
  return Array.from(octets, (n) => n.toString(16).padStart(2, "0")).join("");
}
async function empreinte(texte: string) {
  return hex(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(texte)),
    ),
  );
}
function lireCookie(req: Request, compte: boolean) {
  const valeurs = (req.headers.get("cookie") ?? "").split(";").map((c) =>
    c.trim()
  ).filter((c) => c.startsWith(cookie + "="));
  exiger(valeurs.length === 1);
  const valeur = valeurs[0].slice(cookie.length + 1);
  exiger(
    compte
      ? /^\d{13}\.[0-9a-f]{64}\.[0-9a-f]{64}$/.test(valeur)
      : /^\d{13}\.[0-9a-f]{64}$/.test(valeur),
  );
  return valeur;
}

export type Transport = (
  url: string,
  options: RequestInit,
) => Promise<Response>;
export type Preuve = Readonly<{ defi: string; trace: string }>;
type Configuration = {
  origine: string;
  ouverture: number;
  maintenant?: () => number;
  envoyer?: Transport;
  // Le banc local peut brancher ici son contrôle de clan, jamais le navigateur.
  verifierMembre?: (numero: number, preuve: Preuve) => Promise<boolean>;
  enregistrer?: (
    numero: number,
    pseudo: string,
    preuve: Preuve,
    onglet: string,
  ) => Promise<string | null>;
};

async function texteBorne(reponse: Response, max: number) {
  exiger(reponse.status === 200 && !reponse.redirected && reponse.body);
  const taille = Number(reponse.headers.get("content-length") ?? 0);
  exiger(Number.isSafeInteger(taille) && taille >= 0 && taille <= max);
  const flux = reponse.body.getReader();
  const tampon = new Uint8Array(max);
  let position = 0;
  try {
    while (true) {
      const { done, value } = await flux.read();
      if (done) break;
      exiger(position + value.byteLength <= max);
      tampon.set(value, position);
      position += value.byteLength;
    }
  } finally {
    await flux.cancel().catch(() => {});
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(
    tampon.subarray(0, position),
  );
}

// La vérification directe doit se faire auprès du serveur EU imposé par MPP.
// Aucun des champs du navigateur ne peut choisir un hôte ou ajouter des en-têtes.
async function verifierSignature(
  params: URLSearchParams,
  envoyer: Transport,
) {
  const requete = new URLSearchParams(params);
  requete.delete("defi");
  requete.set("openid.mode", "check_authentication");
  const commun: RequestInit = {
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
    referrerPolicy: "no-referrer",
  };
  const rep = await envoyer(fournisseur, {
    ...commun,
    method: "POST",
    body: requete,
  });
  const lignes = (await texteBorne(rep, 1024)).replace(/\r?\n$/, "").split(
    /\r?\n/,
  );
  const champs = new Map<string, string>();
  for (const ligne of lignes) {
    const sep = ligne.indexOf(":");
    const nom = ligne.slice(0, sep);
    exiger(
      sep > 0 && !champs.has(nom) &&
        ["ns", "is_valid", "invalidate_handle"].includes(nom),
    );
    champs.set(nom, ligne.slice(sep + 1));
  }
  exiger(champs.get("ns") === ns && champs.get("is_valid") === "true");
}

async function verifierProfil(identite: string, envoyer: Transport) {
  // Découverte de l'identité signée, sans accepter de délégation ni de DTD.
  const doc = await envoyer(identite, {
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
    referrerPolicy: "no-referrer",
    method: "GET",
    headers: { Accept: "application/xrds+xml" },
  });
  exiger(
    doc.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ===
      "application/xrds+xml",
  );
  const xml = (await texteBorne(doc, 8192)).trim().replace(/>\s+</g, "><");
  const debut = '<?xml version="1.0" encoding="UTF-8"?>';
  const enveloppe =
    '<xrds:XRDS xmlns:xrds="xri://$xrds" xmlns="xri://$xrd*($v*2.0)"><XRD>';
  const contenu = xml.startsWith(debut) ? xml.slice(debut.length) : xml;
  // Le profil EU peut annoncer aussi OpenID 1.0. On exige toujours 2.0 et
  // le même fournisseur HTTPS, sans possibilité de repli sur 1.0.
  const service = "<Type>" + ns + "/signon</Type>";
  const uri = "<URI>" + fournisseur + "</URI>";
  const fin = "</Service></XRD></xrds:XRDS>";
  const variantes = [
    uri,
    uri + "<LocalID>" + identite + "</LocalID>",
    "<Type>http://openid.net/signon/1.0</Type>" + uri +
    "<LocalID>" + identite + "</LocalID>",
  ];
  exiger(
    ['<Service priority="0">', "<Service>"].some((ouv) =>
      variantes.some((reste) =>
        contenu === enveloppe + ouv + service + reste + fin
      )
    ),
  );
}

function verifierExtension(p: URLSearchParams, signes: string[]) {
  if (!pape.some((n) => p.has("openid." + n))) return;
  exiger(pape.every((n) => signes.includes(n)));
  exiger(
    p.get("openid.ns.pape") === "http://specs.openid.net/extensions/pape/1.0",
  );
  exiger(
    p.get("openid.pape.auth_level.ns.nist") ===
      "http://csrc.nist.gov/publications/nistpubs/800-63/SP800-63V1_0_2.pdf",
  );
  exiger(/^[0-4]$/.test(p.get("openid.pape.auth_level.nist") ?? ""));
  const politiques = (p.get("openid.pape.auth_policies") ?? "").split(" ");
  const racine = "http://schemas.openid.net/pape/policies/2007/06/";
  exiger(
    politiques.length === new Set(politiques).size &&
      politiques.every((v) =>
        ["none", "multi-factor", "multi-factor-physical", "phishing-resistant"]
          .some((politique) => v === racine + politique)
      ) &&
      (!politiques.includes(racine + "none") || politiques.length === 1),
  );
}

function lireAssertion(
  url: URL,
  retour: string,
  debut: number,
  maintenant: number,
) {
  const p = url.searchParams;
  const connus = new Set<string>();
  for (const [nom, valeur] of p) {
    exiger(
      !connus.has(nom) &&
        (nom === "defi" ||
          (nom.startsWith("openid.") && admis.has(nom.slice(7)))),
    );
    exiger(
      valeur.length > 0 && valeur.length <= 1024 &&
        /^[ -~]+$/.test(valeur),
    );
    connus.add(nom);
  }
  exiger(p.get("openid.ns") === ns && p.get("openid.mode") === "id_res");
  exiger(
    p.get("openid.op_endpoint") === fournisseur &&
      p.get("openid.return_to") === retour,
  );
  const signes = (p.get("openid.signed") ?? "").split(",");
  exiger(
    signes.length === new Set(signes).size &&
      signes.every((n) => admis.has(n) && p.has("openid." + n)),
  );
  exiger(obligatoires.every((n) => signes.includes(n)) && p.has("openid.sig"));
  verifierExtension(p, signes);
  const identite = p.get("openid.claimed_id") ?? "";
  const profil =
    /^https:\/\/eu\.wargaming\.net\/id\/([1-9]\d{0,9})-([a-zA-Z0-9_]{3,24})\/$/
      .exec(identite);
  exiger(profil && identite === p.get("openid.identity"));
  const nonce = p.get("openid.response_nonce") ?? "";
  exiger(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ[!-~]{1,235}$/.test(nonce));
  const date = Date.parse(nonce.slice(0, 20));
  exiger(
    Number.isFinite(date) &&
      new Date(date).toISOString().replace(".000Z", "Z") === nonce.slice(0, 20),
  );
  exiger(
    date >= debut - marge && date <= maintenant + marge &&
      maintenant - date <= duree,
  );
  return { identite, numero: Number(profil[1]), pseudo: profil[2], nonce };
}

const expire = () =>
  new Response("Essai MPP fermé.", { status: 410, headers: protection });
function rediriger(url: string, valeur = "", statut = 303) {
  return new Response(null, {
    status: statut,
    headers: {
      ...protection,
      Location: url,
      "Set-Cookie": cookie + "=" + valeur + optionsCookie +
        (valeur ? "300" : "0"),
    },
  });
}

export function creerControle(config: Configuration) {
  const {
    origine,
    ouverture,
    maintenant = Date.now,
    envoyer = fetch,
    verifierMembre,
  } = config;
  const { enregistrer } = config;
  const chemin = "/functions/v1/" + (enregistrer ? nomComptes : nomFonction) +
    "/";
  const racine = origine + chemin;
  const actif = () =>
    !!enregistrer ||
    ouverture > 0 && maintenant() >= ouverture &&
      maintenant() - ouverture < 1_800_000;
  // Défense locale contre les doubles clics. Entre instances, OpenID §11.4.2
  // exige une seule réponse positive du fournisseur, même après redémarrage.
  const enCours = new Map<string, number>();
  return async function requete(req: Request): Promise<Response> {
    if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(origine) || !actif()) {
      return expire();
    }
    const url = new URL(req.url);
    if (
      req.method !== "GET" || req.body || req.url.length > 6144 || url.hash ||
      url.origin !== origine || !url.pathname.startsWith(chemin)
    ) {
      return new Response("Requête refusée.", {
        status: 400,
        headers: protection,
      });
    }
    const route = url.pathname.slice(chemin.length);
    if (!enregistrer && route === "etat" && !url.search) {
      return new Response("Vérification MPP prête.", { headers: protection });
    }
    if (!enregistrer && route === "fin" && !url.search) {
      return new Response(
        "Essai MPP terminé. Reviens dans ChatGPT pour le bilan. Aucun accès au site n’a été créé.",
        { headers: protection },
      );
    }
    if (
      /^refus\/(navigateur|defi|reponse|doublon|signature|profil|delai|clan)$/
        .test(route) && !url.search
    ) {
      return new Response(
        "Connexion non confirmée. Reviens dans ChatGPT sans copier l’adresse.",
        { status: 403, headers: protection },
      );
    }
    if (
      route === "depart" &&
      (enregistrer ? /^\?onglet=[0-9a-f]{64}$/.test(url.search) : !url.search)
    ) {
      const secret = maintenant() + "." +
        hex(crypto.getRandomValues(new Uint8Array(32))) +
        (enregistrer ? "." + url.searchParams.get("onglet") : "");
      const retour = racine + "retour?defi=" + await empreinte(secret);
      const demande = new URLSearchParams({
        "openid.ns": ns,
        "openid.mode": "checkid_setup",
        "openid.realm": racine,
        "openid.return_to": retour,
        "openid.identity": selection,
        "openid.claimed_id": selection,
      });
      return rediriger(fournisseur + "?" + demande, secret);
    }
    if (route !== "retour") {
      return new Response("Introuvable.", { status: 404, headers: protection });
    }
    // Code de diagnostic fermé. Aucun paramètre de la réponse n'est réaffiché.
    let etape = "navigateur";
    try {
      const secret = lireCookie(req, !!enregistrer);
      const debut = Number(secret.slice(0, 13));
      const instant = maintenant();
      exiger(debut >= ouverture && instant >= debut && instant - debut < duree);
      etape = "defi";
      const defi = await empreinte(secret);
      exiger(url.searchParams.get("defi") === defi);
      const retour = racine + "retour?defi=" + defi;
      etape = "reponse";
      const validation = lireAssertion(url, retour, debut, instant);
      etape = "doublon";
      const trace = await empreinte(validation.nonce);
      for (const [cle, fin] of enCours) if (fin <= instant) enCours.delete(cle);
      exiger(enCours.size < 1000 && !enCours.has(defi) && !enCours.has(trace));
      enCours.set(defi, debut + duree);
      enCours.set(trace, instant + duree + marge);
      etape = "signature";
      await verifierSignature(url.searchParams, envoyer);
      etape = "profil";
      await verifierProfil(validation.identite, envoyer);
      etape = "delai";
      exiger(actif() && maintenant() - debut < duree);
      etape = "clan";
      if (enregistrer) {
        const ticket = await enregistrer(validation.numero, validation.pseudo, {
          defi,
          trace,
        }, secret.split(".")[2]);
        exiger(
          ticket && /^[0-9a-f]{64}$/.test(ticket) &&
            maintenant() - debut < duree,
        );
        return rediriger(siteMPP + "/#mpp-wg=" + ticket);
      }
      if (verifierMembre) {
        exiger(await verifierMembre(validation.numero, { defi, trace }));
      }
      etape = "delai";
      exiger(actif() && maintenant() - debut < duree);
      return rediriger(racine + "fin");
    } catch {
      if (enregistrer) return rediriger(siteMPP + "/#mpp-wg=refus");
      return rediriger(racine + "refus/" + etape, "", 302);
    }
  };
}

// La passerelle peut retirer /functions/v1 et changer l'origine interne.
// Seule la configuration fournit l'origine publique, y compris pour le retour.
export function creerPointEntree(config: Configuration) {
  const traiter = creerControle(config);
  return (req: Request) => {
    if (
      req.method !== "GET" || req.body ||
      !/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(config.origine)
    ) {
      return traiter(req);
    }
    const url = new URL(req.url);
    const chemin = url.pathname.startsWith(
        "/" + (config.enregistrer ? nomComptes : nomFonction) + "/",
      )
      ? "/functions/v1" + url.pathname
      : url.pathname;
    const headers = new Headers();
    const cookieRecu = req.headers.get("cookie");
    if (cookieRecu) headers.set("cookie", cookieRecu);
    return traiter(
      new Request(config.origine + chemin + url.search + url.hash, { headers }),
    );
  };
}
