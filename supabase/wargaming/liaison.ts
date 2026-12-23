// Échanges entre serveurs uniquement. Le navigateur n'apporte ni l'URL,
// ni le numéro du clan, ni les champs de la preuve OpenID vérifiée.
import { createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { request } from "node:https";
import type { Preuve } from "./controle.ts";
import { preparerConstat } from "./adhesion.ts";

type Etape = "connexion" | "depot" | "validation" | "reconnexion";
type Reponse = { texte: string; signature: string };
type Canal = (corps: string, signature: string) => Promise<Reponse>;
const empreinte = /^[a-f0-9]{64}$/;
const valide = (n: number) => Number.isSafeInteger(n) && n > 0 && n < 1e10;
const chemin = "/mpp-clan-v1/";
const limite = 1024;
const refus = () => new Error("Contrôle indisponible");

export function transportOvh(serveur: string, site: string): Canal {
  // Le certificat est celui du frontal du cluster. Le nom virtuel est
  // strictement celui de l'hébergement technique de ce même cluster.
  if (
    !/^cluster[0-9]{1,4}\.hosting\.ovh\.net$/.test(serveur) ||
    !/^[a-z0-9]{2,30}$/.test(site)
  ) throw refus();
  return (corps, signature) =>
    new Promise<Reponse>((resolve, reject) => {
      const appel = request({
        host: serveur,
        port: 443,
        servername: serveur,
        rejectUnauthorized: true,
        agent: false,
        method: "POST",
        path: chemin,
        headers: {
          Host: site + "." + serveur,
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(corps),
          "X-Mpp-Signature": signature,
          "Cache-Control": "no-store",
          Connection: "close",
        },
      }, (rep) => {
        const mac = rep.headers["x-mpp-signature"];
        if (
          rep.statusCode !== 200 ||
          rep.headers["content-type"] !== "application/json" ||
          typeof mac !== "string" || !empreinte.test(mac) ||
          Number(rep.headers["content-length"] ?? 0) > limite
        ) {
          rep.destroy();
          return terminer();
        }
        const blocs: Buffer[] = [];
        let taille = 0;
        rep.on("data", (bloc: Buffer) => {
          taille += bloc.length;
          if (taille > limite) {
            rep.destroy();
            terminer();
          } else blocs.push(bloc);
        });
        rep.on("error", terminer);
        rep.on("aborted", terminer);
        rep.on("end", () => {
          clearTimeout(delai);
          resolve({
            texte: Buffer.concat(blocs).toString("utf8"),
            signature: mac,
          });
        });
      });
      function terminer() {
        clearTimeout(delai);
        reject(refus());
      }
      const delai = setTimeout(() => {
        appel.destroy();
        terminer();
      }, 19000);
      appel.on("error", terminer);
      appel.end(corps);
    });
}

export function consulterOvh(
  clan: number,
  cle: string,
  envoyer: Canal,
  maintenant = Date.now,
) {
  if (!valide(clan) || !empreinte.test(cle)) throw refus();
  const signer = (sens: string, texte: string) =>
    createHmac("sha256", Buffer.from(cle, "hex"))
      .update("mpp/v1/" + sens + "\n" + texte).digest("hex");
  return async (numero: number, etape: Etape, preuve?: Preuve) => {
    const identite = etape === "connexion" || etape === "reconnexion";
    if (
      !valide(numero) ||
      (!identite && etape !== "depot" && etape !== "validation")
    ) return null;
    if (
      identite
        ? (!preuve || !empreinte.test(preuve.defi) ||
          !empreinte.test(preuve.trace) || preuve.defi === preuve.trace)
        : preuve !== undefined
    ) return null;
    const id = crypto.randomUUID();
    const debut = maintenant();
    const corps = JSON.stringify([
      etape,
      Math.floor(debut / 1000),
      id,
      numero,
      clan,
      preuve?.defi ?? "",
      preuve?.trace ?? "",
    ]);
    try {
      const { texte, signature } = await envoyer(
        corps,
        signer("demande", corps),
      );
      const fin = maintenant();
      if (
        fin < debut || fin - debut >= 20000 || typeof texte !== "string" ||
        texte.length > limite ||
        typeof signature !== "string" || !empreinte.test(signature) ||
        !timingSafeEqual(
          Buffer.from(signature),
          Buffer.from(signer("reponse", texte)),
        )
      ) return null;
      const r: unknown = JSON.parse(texte);
      if (
        !Array.isArray(r) || r.length !== 6 || r[0] !== id ||
        !Number.isSafeInteger(r[1]) || Math.abs(fin - r[1] * 1000) > 30000 ||
        r[2] !== numero || r[3] !== clan
      ) return null;
      if (r[4] === "hors_clan" && r[5] === null) {
        return { absent: true, date: debut } as const;
      }
      if (r[4] !== "-MPP1" || typeof r[5] !== "string") return null;
      return await preparerConstat(numero, clan, debut, {
        status: "ok",
        data: {
          [numero]: {
            account_id: numero,
            clan: { clan_id: clan, tag: r[4] },
            role: r[5],
          },
        },
      }, fin);
    } catch {
      return null;
    }
  };
}

// Le pilote historique ne comprend que les réponses positives.
export function liaisonOvh(...args: Parameters<typeof consulterOvh>) {
  const consulter = consulterOvh(...args);
  return async (...appel: Parameters<typeof consulter>) => {
    const r = await consulter(...appel);
    return r && !("absent" in r) ? r : null;
  };
}
