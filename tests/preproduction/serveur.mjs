// Banc local uniquement. Les identités fictives sont attribuées ici, sans
// formulaire de choix de rôle ni ouverture de session depuis une URL.
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dureeProprietaire, identitesSimulees } from "./identites.mjs";
import { chemin, ressource } from "../parcours/onglet.mjs";
import { creerRegistre } from "../parcours/registre.mjs";

const hote = "127.0.0.1";
const action = chemin + "action";
const limite = 2048;
const securite = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'self'; connect-src 'self'; frame-ancestors 'none'; " +
    "base-uri 'none'; object-src 'none'; form-action 'none'"
};

function json(res, code, valeur) {
  res.writeHead(code, { ...securite, "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(valeur));
}

async function servir(req, res, origine, sessions) {
  const refuser = (code, erreur = "Requête refusée.") => json(res, code, { erreur });
  if (req.socket.remoteAddress !== hote || "http://" + req.headers.host !== origine) return refuser(403);
  if (!req.url.startsWith(chemin)) return refuser(404);
  if (req.url !== action) {
    const cible = ressource(req.url.slice(chemin.length));
    if (!cible || req.method !== "GET") return refuser(404);
    const donnees = await readFile(cible[0]);
    res.writeHead(200, { ...securite, "Content-Type": cible[1] });
    return res.end(donnees);
  }
  if (req.method !== "POST") return refuser(405);
  if (req.headers.origin !== origine) return refuser(403);
  const session = sessions.get(req.headers.authorization);
  const terminee = () => refuser(401, "Session de simulation terminée.");
  if (!session?.valide()) return terminee();
  if (req.headers["content-type"] !== "application/json") return refuser(415);
  const taille = Number(req.headers["content-length"]);
  if (!Number.isSafeInteger(taille)) return refuser(411);
  if (taille > limite) return refuser(413);
  let message;
  try {
    const morceaux = [];
    for await (const morceau of req) morceaux.push(morceau);
    message = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(morceaux)));
  } catch {
    return refuser(400);
  }
  if (!session.valide()) return terminee();
  if (message?.action === "deconnexion") {
    if (Object.keys(message).length !== 1) return refuser(400);
    await session.revoquer();
    return json(res, 200, { fermee: true });
  }
  const rep = await session.acteur.traiter(message, session.valide);
  if (rep.status === 401 || !session.valide()) {
    await session.revoquer();
    return terminee();
  }
  if (session.technique && rep.status === 200) rep.body.restant = session.restant();
  return json(res, rep.status, rep.body);
}

export async function demarrerPreproduction(fabrique, {
  maintenant = () => performance.now(), simuler, trousse, reprise = false, leverPause = false, repetition = false, socle, adhesion
} = {}) {
  const identites = identitesSimulees({ maintenant, simuler, trousse });
  const registre = await creerRegistre({
    avecAdministration: "sur-demande", preproduction: true, fabrique, identites, reprise, leverPause, repetition, socle, adhesion
  });
  const sessions = new Map();
  let origine;
  const serveur = createServer({ requestTimeout: 10000, headersTimeout: 5000 }, (req, res) => {
    servir(req, res, origine, sessions).catch(() => {
      if (!res.headersSent) json(res, 500, { erreur: "Simulation indisponible." });
      else res.destroy();
    });
  });
  try {
    serveur.listen({ host: hote, port: 0, exclusive: true });
    await once(serveur, "listening");
    origine = "http://" + hote + ":" + serveur.address().port;
  } catch {
    await registre.fermer();
    throw new Error("Serveur de préproduction locale indisponible.");
  }

  // Le pilote conserve la référence opaque en mémoire. La page ne connaît
  // ni cette référence, ni la session SQL, ni les commandes du banc.
  const retraits = new Set();
  let incident = false;
  let ferme = false;
  let direction;
  const ouvertures = new Set();
  function canal(acteur, technique = false) {
    const autorisation = "Bearer " + randomBytes(32).toString("base64url");
    const duree = technique ? dureeProprietaire : 3600000;
    const fin = maintenant() + duree;
    const restant = () => Math.ceil(fin - maintenant());
    let retrait;
    let ouvert = false;
    function revoquer() {
      if (!retrait) {
        sessions.delete(autorisation);
        clearTimeout(minuteur);
        retrait = acteur.revoquer();
        retraits.add(retrait);
        retrait.then(() => retraits.delete(retrait), () => {
          incident = true;
          retraits.delete(retrait);
        });
      }
      return retrait;
    }
    function valide() {
      if (retrait || ferme) return false;
      const reste = restant();
      if (reste > 0 && reste <= duree) return true;
      revoquer();
      return false;
    }
    const minuteur = setTimeout(revoquer, duree);
    minuteur.unref();
    sessions.set(autorisation, { acteur, valide, revoquer, technique, restant });
    return {
      revoquer,
      async ouvrir(page) {
        if (ouvert || !valide()) throw new Error("Canal indisponible.");
        ouvert = true;
        await page.route("**/*", async route => {
          const requete = route.request();
          const url = new URL(requete.url());
          if (url.origin !== origine || !url.pathname.startsWith(chemin)) return route.abort();
          if (url.href === origine + action && requete.method() === "POST") {
            return route.continue({ headers: { ...requete.headers(), authorization: autorisation } });
          }
          return route.continue();
        });
        page.once("close", () => { revoquer(); });
        await page.goto(origine + chemin);
        await page.getByRole("heading", { level: 1 }).waitFor();
      },
      // Client Node réservé aux essais du contrat HTTP. Destination fixe.
      async envoyer(message) {
        const reponse = await fetch(origine + action, {
          method: "POST", redirect: "error",
          headers: { origin: origine, authorization: autorisation, "content-type": "application/json" },
          body: JSON.stringify(message)
        });
        return { status: reponse.status, body: await reponse.json() };
      }
    };
  }

  // Pilotage Node seulement. Aucun chemin HTTP ne crée de canal privilégié.
  async function connecterProprietaire() {
    if (ferme) throw new Error("Banc fermé.");
    const acteur = await registre.connecterProprietaire();
    if (ferme) {
      await acteur.revoquer();
      throw new Error("Banc fermé.");
    }
    direction?.revoquer();
    direction = canal(acteur, true);
    return direction;
  }

  function piloter(operation) {
    if (ferme) return Promise.reject(new Error("Banc fermé."));
    const ouverture = operation();
    ouvertures.add(ouverture);
    const terminer = () => ouvertures.delete(ouverture);
    ouverture.then(terminer, terminer);
    return ouverture;
  }

  function declarerPerte(operation) {
    return piloter(async () => {
      await operation();
      await direction?.revoquer();
    });
  }

  return {
    origine,
    ...(repetition ? { clan: registre.clan.map(acteur => canal(acteur)), creerCoupe: registre.creerCoupe } :
      { joueur: canal(registre.joueur), coequipier: canal(registre.coequipier), officier: canal(registre.officier) }),
    connecterProprietaire: () => piloter(connecterProprietaire),
    signalerPerte: () => declarerPerte(registre.signalerPerte),
    signalerDoublePerte: () => declarerPerte(registre.signalerDoublePerte),
    // Aucune récupération ne crée de canal. Une connexion complète doit suivre.
    recupererProprietaire: () => piloter(registre.recupererProprietaire),
    utiliserReserve: () => piloter(registre.utiliserReserve),
    reprendreRecuperation: () => piloter(registre.reprendreRecuperation),
    synchroniser: registre.synchroniser, depart: registre.depart,
    suspendre: registre.suspendre, avancer: registre.avancer,
    async fermer() {
      ferme = true;
      for (const session of sessions.values()) session.revoquer();
      const fin = new Promise(resolve => serveur.close(resolve));
      serveur.closeAllConnections();
      await fin;
      await Promise.allSettled(ouvertures);
      await Promise.allSettled(retraits);
      await registre.fermer();
      if (incident) throw new Error("Retrait de session incomplet.");
    }
  };
}
