// API privée commune au runtime et aux scénarios de bout en bout.
// Aucune route n'accepte un identifiant de joueur, un pseudo ou un grade.
import {
  creerPointEntree,
  nomComptes,
  type Preuve,
  siteMPP,
  type Transport,
} from "./controle.ts";
import type { consulterOvh } from "./liaison.ts";
import { activite } from "./activites.ts";
import type { Transaction } from "./contrats.ts";
import { createHash, randomBytes } from "node:crypto";

type Parametre = string | number | boolean | null;
type Ligne = Record<string, unknown>;
export type Lire = (sql: string, params: Parametre[]) => Promise<Ligne[]>;
type Canal = ReturnType<typeof consulterOvh>;
type Config = {
  origine: string;
  clan: number;
  lire: Lire;
  consulter: Canal;
  envoyer?: Transport;
  transaction?: Transaction;
  secretDiscord?: () => string;
};
const tirage = () => randomBytes(32).toString("hex");
const h = (s: string) => createHash("sha256").update(s).digest("hex");
// 0xff n'est pas un préfixe UTF-8 valide. Les RPC historiques hachent du texte.
const hSession = (s: string) =>
  createHash("sha256").update(Uint8Array.of(255)).update(s).digest("hex");
const hex = (s: unknown): s is string =>
  typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const entier = (v: unknown) =>
  Number.isSafeInteger(Number(v)) && Number(v) > 0 && Number(v) < 1e10;
const headers = {
  "Access-Control-Allow-Origin": siteMPP,
  "Access-Control-Allow-Headers": "content-type,x-mpp-session",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
  "Cache-Control": "no-store, private",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
};
function repondre(etat: string, status = 200, extra: Ligne = {}) {
  return Response.json({ etat, ...extra }, { status, headers });
}
const indisponible = () => repondre("indisponible", 503);
const refus = () => repondre("refus", 403);
async function lireCorps(req: Request, limite: number): Promise<Ligne | null> {
  const n = Number(req.headers.get("content-length") ?? 0);
  if (
    !req.body || !Number.isSafeInteger(n) || n < 0 || n > limite ||
    !/^application\/json(?:;\s*charset=utf-8)?$/i.test(
      req.headers.get("content-type") ?? "",
    )
  ) return null;
  const flux = req.body.getReader(), b = new Uint8Array(limite);
  let i = 0;
  try {
    while (true) {
      const { done, value } = await flux.read();
      if (done) break;
      if (value.length + i > b.length) return null;
      b.set(value, i);
      i += value.length;
    }
    const v = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(b.subarray(0, i)),
    );
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    return v;
  } catch {
    return null;
  } finally {
    await flux.cancel().catch(() => {});
  }
}
export function droits(grade: number) {
  if (!Number.isInteger(grade) || grade < 1 || grade > 11) {
    throw new Error("Grade inconnu");
  }
  return {
    discord: true,
    presence: grade < 11,
    presencesGenerales: grade <= 4,
    competitions: grade <= 4,
    valider: grade <= 3,
    administration: false,
  };
}
export function creerComptes(
  { origine, clan, lire, consulter, envoyer, transaction, secretDiscord }:
    Config,
) {
  if (
    !entier(clan) || !/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(origine)
  ) throw new Error("Configuration invalide");
  const une = async (s: string, p: Parametre[] = []) => (await lire(s, p))[0];
  const disponible = async () =>
    (await une("select mpp_wg.disponible() as ok"))?.ok === true;
  async function observer(
    numero: number,
    revision: number,
    resultat: Awaited<ReturnType<Canal>>,
  ) {
    if (!resultat) return "indisponible";
    const r = await une("select mpp_wg.observer($1,$2,$3,$4,$5) as etat", [
      numero,
      clan,
      "absent" in resultat ? 0 : resultat.rang,
      revision,
      resultat.date,
    ]);
    return r?.etat;
  }
  async function enregistrer(
    numero: number,
    pseudo: string,
    preuve: Preuve,
    onglet: string,
  ) {
    const avant = await une(
      "select revision from mpp_wg.liens where compte=$1 and clan=$2",
      [numero, clan],
    );
    const constat = await consulter(numero, "connexion", preuve);
    if (!constat) return null;
    let revision = Number(avant?.revision ?? 0);
    if (revision) {
      const etat = await observer(numero, revision, constat);
      if (!["actif", "attente", "modifie", "absent"].includes(String(etat))) {
        return null;
      }
      if (etat === "modifie") revision++;
    }
    if ("absent" in constat || constat.clan !== clan) return null;
    const ticket = tirage();
    const enregistre = await une(
      "with purge as (delete from mpp_wg.preuves where cree<clock_timestamp()-interval '7 minutes') " +
        "insert into mpp_wg.preuves(empreinte,onglet,defi,reponse,compte,pseudo,clan,rang,revision) " +
        "select decode($1,'hex'),decode($2,'hex'),decode($3,'hex'),decode($4,'hex'),$5,$6,$7,$8,$9 " +
        "where mpp_wg.disponible() on conflict do nothing returning true as ok",
      [
        h(ticket),
        onglet,
        preuve.defi,
        preuve.trace,
        numero,
        pseudo,
        clan,
        constat.rang,
        revision,
      ],
    );
    return enregistre?.ok === true ? ticket : null;
  }
  const openid = creerPointEntree({
    origine,
    ouverture: 0,
    envoyer,
    enregistrer,
  });
  async function ouvrir(b: Ligne) {
    if (
      !hex(b.ticket) || !hex(b.verificateur) ||
      Object.keys(b).some((k) => !["ticket", "verificateur"].includes(k))
    ) return refus();
    const preuves = [h(b.ticket), h(b.verificateur)];
    const p = await une(
      "select compte,rang,floor(extract(epoch from cree)*1000)::bigint as instant " +
        "from mpp_wg.preuves where empreinte=decode($1,'hex') and onglet=decode($2,'hex') " +
        "and clan=$3 and not utilise and cree>clock_timestamp()-interval '90 seconds'",
      [...preuves, clan],
    );
    if (!p || !entier(p.compte)) return refus();
    const r = await consulter(Number(p.compte), "depot");
    if (!r) return indisponible();
    const jeton = tirage();
    const ligne = await une(
      "select mpp_wg.ouvrir(decode($1,'hex'),decode($2,'hex'),decode($3,'hex'),$4,$5) as etat",
      [
        ...preuves,
        hSession(jeton),
        "absent" in r ? 0 : r.rang,
        r.date,
      ],
    );
    const etat = ligne?.etat;
    if (etat === "actif") return repondre("actif", 200, { session: jeton });
    if (etat === "attente") {
      return repondre(
        etat,
        202,
        Number(p.rang) === 1
          ? { finPreuve: Number(p.instant) + 300000, maintenant: Date.now() }
          : {},
      );
    }
    return etat === "indisponible" || etat === "maintenance"
      ? indisponible()
      : refus();
  }
  async function proteger(route: string, brut: string, b: Ligne) {
    const session = hSession(brut);
    if (route === "fermer") {
      await lire(
        "update app_private.sessions set revoque_a=clock_timestamp(),raison_revocation='deconnexion' " +
          "where token_hash=decode($1,'hex') and revoque_a is null",
        [session],
      );
      return repondre("ferme");
    }
    const a = await une(
      "select compte,revision,grade from mpp_wg.acteur(decode($1,'hex')) where clan=$2",
      [session, clan],
    );
    if (!a || !entier(a.compte)) return refus();
    const numero = Number(a.compte);
    const etat = await observer(
      numero,
      Number(a.revision),
      await consulter(numero, "validation"),
    );
    if (etat !== "actif") {
      return etat === "indisponible" ? indisponible() : refus();
    }
    // Un contrôle positif prolonge l'inactivité, jamais la limite absolue.
    const vivante = await une(
      "update app_private.sessions s set inactivite_expire_a=least(s.expire_a,clock_timestamp()+interval '10 minutes') " +
        "from mpp_wg.acteur(decode($1,'hex')) v where s.token_hash=decode($1,'hex') and s.joueur_id=v.joueur " +
        "and s.revoque_a is null and s.expire_a>clock_timestamp() and s.inactivite_expire_a>clock_timestamp() " +
        "and v.revision=$2 and v.controle>clock_timestamp()-interval '30 seconds' and mpp_wg.disponible() " +
        "returning true as ok",
      [session, Number(a.revision)],
    );
    if (!vivante?.ok) return refus();
    if (route === "moi") {
      const profil = await une(
        "select a.grade,a.wot,j.pseudo,l.dossier,l.couleur from mpp_wg.acteur(decode($1,'hex')) a " +
          "join mpp_wg.liens l on l.joueur=a.joueur " +
          "join public.joueurs j on j.id=a.joueur where a.controle>clock_timestamp()-interval '30 seconds' and mpp_wg.disponible()",
        [session],
      );
      if (!profil) return refus();
      const grade = Number(profil.grade);
      return repondre("actif", 200, {
        pseudo: profil.pseudo,
        couleur: profil.couleur,
        // Repère de brouillon propre au dossier validé, sans pouvoir d'accès.
        repere: h("brouillon-mpp:" + profil.dossier),
        grade,
        wot: profil.wot,
        droits: droits(grade),
      });
    }
    if (route === "clan") {
      const { etat, ...donnees } = await activite(b, {
        transaction,
        secretDiscord,
        session,
        clan,
        lire,
        grade: Number(a.grade),
        revision: Number(a.revision),
        revoir: async (n, v) =>
          await observer(n, v, await consulter(n, "validation")),
      });
      if (etat === "refus") return refus();
      if (etat === "indisponible") return indisponible();
      const status = etat === "ok"
        ? 200
        : etat === "interdit"
        ? 403
        : etat === "invalide"
        ? 422
        : etat === "patience"
        ? 429
        : 409;
      return repondre(String(etat), status, donnees);
    }
    if (Number(a.grade) > 3) return refus();
    if (route === "file") {
      const dossiers = await lire(
        "select * from mpp_wg.file(decode($1,'hex')) where mpp_wg.disponible()",
        [session],
      );
      return repondre("file", 200, { dossiers });
    }
    const { dossier, revision, accord } = b;
    if (
      typeof dossier !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
        .test(dossier) ||
      typeof revision !== "number" || !Number.isSafeInteger(revision) ||
      revision < 1 || revision > 2147483647 || typeof accord !== "boolean"
    ) return refus();
    const cible = await une(
      "select l.compte from mpp_wg.file(decode($1,'hex')) f join mpp_wg.liens l using(dossier) " +
        "where f.dossier=$2 and f.revision=$3",
      [session, dossier, revision],
    );
    if (!cible || !entier(cible.compte)) return refus();
    const id = Number(cible.compte);
    const maj = await observer(id, revision, await consulter(id, "validation"));
    if (maj !== "actif" && maj !== "attente") {
      return maj === "indisponible" ? indisponible() : refus();
    }
    const decision = await une(
      "select mpp_wg.decider(decode($1,'hex'),$2,$3,$4) as etat",
      [session, dossier, revision, accord],
    );
    const resultat = String(decision?.etat);
    return ["validation", "refus_dossier", "promotion", "rejet_promotion"]
        .includes(resultat)
      ? repondre(resultat)
      : refus();
  }
  return async (req: Request): Promise<Response> => {
    try {
      const url = new URL(req.url);
      const chemin = url.pathname.replace(/^\/functions\/v1\//, "/");
      const prefixe = "/" + nomComptes + "/";
      if (!chemin.startsWith(prefixe) || req.url.length > 6144 || url.hash) {
        return refus();
      }
      const route = chemin.slice(prefixe.length);
      if (["depart", "retour"].includes(route) && req.method === "GET") {
        if (!await disponible()) return repondre("maintenance", 503);
        return await openid(req);
      }
      if (
        url.search ||
        !["ouvrir", "moi", "file", "decider", "fermer", "clan"].includes(
          route,
        ) ||
        req.headers.get("origin") !== siteMPP
      ) return refus();
      if (req.method === "OPTIONS") {
        return new Response(null, { status: 204, headers });
      }
      if (req.method !== "POST") return refus();
      const session = req.headers.get("x-mpp-session");
      if (route === "ouvrir" ? session !== null : !hex(session)) return refus();
      const corps = await lireCorps(req, route === "clan" ? 8192 : 1024);
      if (
        !corps ||
        route !== "ouvrir" && route !== "clan" &&
          Object.keys(corps).sort().join(",") !==
            (route === "decider" ? "accord,dossier,revision" : "")
      ) return refus();
      if (!await disponible()) return repondre("maintenance", 503);
      return route === "ouvrir"
        ? await ouvrir(corps)
        : await proteger(route, session!, corps);
    } catch {
      return indisponible();
    }
  };
}
