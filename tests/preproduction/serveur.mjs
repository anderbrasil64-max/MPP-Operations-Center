// Banc local uniquement. Les identités fictives sont attribuées ici, sans
// formulaire de choix de rôle ni ouverture de session depuis une URL.
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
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
  if (!session || performance.now() >= session.fin) return refuser(401, "Session de simulation terminée.");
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
  const enCours = () => sessions.get(req.headers.authorization) === session && performance.now() < session.fin;
  if (!enCours()) return refuser(401, "Session de simulation terminée.");
  const rep = await session.acteur.traiter(message, enCours);
  return json(res, rep.status, rep.body);
}

export async function demarrerPreproduction(fabrique) {
  const registre = await creerRegistre({ avecAdministration: true, preproduction: true, fabrique });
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
  function canal(acteur) {
    const autorisation = "Bearer " + randomBytes(32).toString("base64url");
    sessions.set(autorisation, { acteur, fin: performance.now() + 3600000 });
    const revoquer = () => sessions.delete(autorisation);
    return {
      revoquer,
      async ouvrir(page) {
        await page.route("**/*", async route => {
          const requete = route.request();
          const url = new URL(requete.url());
          if (url.origin !== origine || !url.pathname.startsWith(chemin)) return route.abort();
          if (url.href === origine + action && requete.method() === "POST") {
            return route.continue({ headers: { ...requete.headers(), authorization: autorisation } });
          }
          return route.continue();
        });
        page.once("close", revoquer);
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

  return {
    origine,
    joueur: canal(registre.joueur), coequipier: canal(registre.coequipier),
    officier: canal(registre.officier),
    administration: canal(registre.administration),
    synchroniser: registre.synchroniser, depart: registre.depart,
    suspendre: registre.suspendre, avancer: registre.avancer,
    async fermer() {
      sessions.clear();
      const fin = new Promise(resolve => serveur.close(resolve));
      serveur.closeAllConnections();
      await fin;
      await registre.fermer();
    }
  };
}
