// Les décisions sont liées à la session AAL2 et à la version du dossier relu en base.
import { createHash, randomUUID } from "node:crypto";
import {
  exiger,
  type Objet,
  Rejet,
  type Transaction,
} from "../wargaming/contrats.ts";
import type { Lire } from "../wargaming/comptes.ts";
import type { consulterOvh } from "../wargaming/liaison.ts";
import { fournisseurDirection } from "./identite.ts";
import { cibleAutorisee } from "./perimetre.ts";
import { creerDirection } from "./console.ts";

type Verifier = Parameters<typeof fournisseurDirection>[1];
type Config = {
  origine: string;
  clan: number;
  reserve: string;
  exclusion: string;
  verifier: Verifier;
  transaction: Transaction;
  consulter: ReturnType<typeof consulterOvh>;
};
type Identite =
  & NonNullable<Awaited<ReturnType<ReturnType<typeof fournisseurDirection>>>>
  & { exclure: number };
const uuid = (v: unknown): v is string =>
  typeof v === "string" &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const limite = (id: Identite) => Math.min(id.fin, id.confirme + 900000);
const digest = (id: Identite, d: Objet) =>
  createHash("sha256").update(JSON.stringify([
    "mpp-premier-v1",
    id.titulaire,
    id.facteur,
    id.session,
    id.confirme,
    id.exclure,
    d.dossier,
    d.joueur,
    d.compte,
    d.revision,
    d.pseudo,
    d.auth_version,
    d.preuve,
    d.instant,
  ])).digest("hex");

async function candidat(q: Lire, clan: number, id: Identite) {
  const rows = await q(
    `select l.joueur,l.compte,l.dossier,l.revision,j.pseudo,j.auth_version,
   encode(p.empreinte,'hex') as preuve,floor(extract(epoch from p.cree)*1000)::bigint as instant
   from mpp_wg.liens l join public.joueurs j on j.id=l.joueur
   join lateral (select * from mpp_wg.preuves where compte=l.compte order by cree desc limit 1) p on true
   where l.clan=$1 and l.etat='attente' and l.wot=1 and l.grade=11
     and j.statut='Inactif' and j.roles='Réserviste' and p.clan=l.clan and p.rang=1 and p.utilise
     and lower(p.pseudo)=lower(btrim(j.pseudo)) and (p.revision=l.revision or (p.revision=0 and l.revision=1))
     and p.cree between clock_timestamp()-interval '5 minutes' and clock_timestamp()
     and (select count(*) from mpp_wg.liens where clan=$1 and etat='attente' and wot=1)=1
     and not exists(select from mpp_wg.liens where etat='actif')
     and not exists(select from mpp_wg.decisions where motif='validation')`,
    [clan],
  );
  if (rows.length !== 1) return null;
  const d = rows[0];
  exiger(
    cibleAutorisee(id.exclure, Number(d.joueur)) &&
      /^[a-z0-9_]{3,24}$/i.test(String(d.pseudo)),
    "refus",
  );
  return d;
}

export function creerDecisions(c: Config) {
  const identifier = fournisseurDirection(c.origine, c.verifier);
  async function proprietaire(
    preuve: string,
    q: Lire,
    attendu?: Identite,
  ): Promise<Identite> {
    const i = await identifier(preuve, q);
    exiger(
      i && uuid(i.titulaire) && uuid(i.facteur) && uuid(i.session) &&
        Number.isSafeInteger(i.confirme) && Number.isSafeInteger(i.fin) &&
        i.confirme <= Date.now() &&
        i.confirme + 900000 > Date.now() && i.fin > Date.now(),
      "refus",
    );
    const rows = await q(
      `select j.id as personnel,mpp_wg.disponible() as ouvert from public.joueurs j
      join auth.users u on u.id=$1
      where encode(sha256(convert_to('mpp-direction-v1:'||u.id::text||':'||$2::text||':'||lower(btrim(u.email)),'UTF8')),'hex')=$3
      and encode(sha256(convert_to('mpp-exclusion-v1:'||j.id::text||':'||lower(btrim(j.pseudo)),'UTF8')),'hex')=$4
      and not exists(select from public.joueurs a where a.id<>j.id and lower(btrim(a.pseudo))=lower(btrim(j.pseudo)))`,
      [i.titulaire, i.facteur, c.reserve, c.exclusion],
    );
    const exclure = Number(rows[0]?.personnel);
    exiger(
      rows.length === 1 && Number.isSafeInteger(exclure) && exclure > 0 &&
        (!attendu ||
          (attendu.exclure === exclure && attendu.confirme === i.confirme &&
            attendu.session === i.session &&
            attendu.facteur === i.facteur &&
            attendu.titulaire === i.titulaire)),
      "refus",
    );
    exiger(rows[0].ouvert === true, "maintenance");
    return { ...i, exclure };
  }
  async function grade(d: Objet) {
    const r = await c.consulter(Number(d.compte), "validation");
    exiger(
      r && !("absent" in r) && r.clan === c.clan && r.rang === 1 &&
        Number.isSafeInteger(r.date) &&
        Date.now() >= r.date && Date.now() - r.date < 30000,
      "indisponible",
    );
    return r.date;
  }
  return async (preuve: string, b: Objet): Promise<Objet> => {
    try {
      exiger(
        /^[a-f0-9]{64}$/.test(c.reserve) &&
          /^[a-f0-9]{64}$/.test(c.exclusion) &&
          Number.isSafeInteger(c.clan) && c.clan > 0 && preuve.length >= 32 &&
          preuve.length <= 8192,
        "refus",
      );
      const { id } = await c.transaction(async (q) => ({
        id: await proprietaire(preuve, q),
      })) as { id: Identite };
      if (b.action === "file" || b.action === "decider") {
        const direction = creerDirection({
          titulaire: id.titulaire,
          facteur: id.facteur,
          exclure: id.exclure,
          clan: c.clan,
          transaction: c.transaction,
          consulter: c.consulter,
          authentifier: (p, q) => proprietaire(p, q, id),
        });
        return await direction(preuve, b);
      }
      const examen = b.action === "examinerPremier";
      exiger(
        examen
          ? Object.keys(b).length === 1
          : b.action === "confirmerPremier" &&
            Object.keys(b).sort().join() === "accord,action,reference" &&
            uuid(b.reference) && typeof b.accord === "boolean",
        "refus",
      );
      // Consommer la référence avant tout appel distant, y compris pour un refus ou une panne.
      const vue = await c.transaction(async (q) => {
        await proprietaire(preuve, q, id);
        if (examen) return { d: await candidat(q, c.clan, id) };
        const [r] = await q(
          `update app_private.admin_operations
      set termine_a=clock_timestamp(),resultat=jsonb_build_object('etat', $3::text)
      where operation_id=$1 and session_id=$2 and action='modifier_joueur'
       and termine_a is null and expire_a>clock_timestamp() and expire_a<=cree_a+interval '121 seconds'
      returning joueur_id,encode(request_digest,'hex') as empreinte,
       floor(extract(epoch from expire_a)*1000)::bigint as fin`,
          [String(b.reference), id.session, b.accord ? "consomme" : "annule"],
        );
        exiger(r, "refus");
        if (!b.accord) return { annule: true };
        return { d: await candidat(q, c.clan, id), r };
      }) as { d?: Objet; r?: Objet; annule?: boolean };
      if (vue.annule) return { etat: "annule" };
      const d = vue.d;
      if (!d) return { etat: examen ? "aucun" : "conflit" };
      const empreinte = digest(id, d);
      if (!examen) {
        exiger(
          vue.r?.empreinte === empreinte &&
            Number(vue.r.joueur_id) === Number(d.joueur),
          "conflit",
        );
      }
      const date = await grade(d);
      return await c.transaction(async (q) => {
        await q("set local lock_timeout='5s'", []);
        await q("set local statement_timeout='7s'", []);
        await proprietaire(preuve, q, id);
        const joueur = Number(d.joueur);
        if (!examen) {
          await q(
            "select pg_advisory_xact_lock(hashtextextended('mpp-wg-premier',0))",
            [],
          );
          await q("select app_private.verrou_auth_joueur($1)", [joueur]);
          await q(
            "select 1 from mpp_wg.liens l join public.joueurs j on j.id=l.joueur where l.joueur=$1 for update of l,j",
            [joueur],
          );
        }
        const relu = await candidat(q, c.clan, id);
        exiger(
          relu && digest(id, relu) === empreinte && Date.now() - date < 30000 &&
            date <= Date.now(),
          "conflit",
        );
        const fin = Math.min(
          limite(id),
          Number(d.instant) + 300000,
          examen ? Date.now() + 120000 : Number(vue.r?.fin),
        );
        exiger(Number.isSafeInteger(fin) && Date.now() < fin, "refus");
        if (examen) {
          const reference = randomUUID();
          await q(
            `insert into app_private.admin_operations(operation_id,joueur_id,session_id,action,request_digest,expire_a)
     values($1,$2,$3,'modifier_joueur',decode($4,'hex'),to_timestamp($5::double precision/1000))`,
            [reference, joueur, id.session, empreinte, fin],
          );
          await proprietaire(preuve, q, id);
          return { etat: "apercu", pseudo: d.pseudo, reference, fin };
        }
        const [controle] = await q(
          "select mpp_wg.observer($1,$2,1,$3,$4) as etat",
          [Number(d.compte), c.clan, Number(d.revision), date],
        );
        exiger(controle?.etat === "attente", "conflit");
        await q("select mpp_wg.invalider($1,'decision_officier')", [joueur]);
        const fiche = await q(
          "update public.joueurs set statut='Actif',roles=mpp_wg.role_site(1) where id=$1 and statut='Inactif' and roles='Réserviste' returning id",
          [joueur],
        );
        const lien = await q(
          `update mpp_wg.liens set etat='actif',grade=1,dossier=gen_random_uuid(),revision=revision+1
     where joueur=$1 and dossier=$2 and revision=$3 and etat='attente' and wot=1 and grade=11 and mpp_wg.disponible() returning joueur`,
          [joueur, String(d.dossier), Number(d.revision)],
        );
        exiger(fiche.length === 1 && lien.length === 1, "conflit");
        await q(
          "insert into mpp_wg.decisions(dossier,joueur,officier,motif,avant,apres) values($1,$2,null,'validation',11,1)",
          [String(d.dossier), joueur],
        );
        await q(
          "update app_private.admin_operations set resultat=jsonb_build_object('etat','valide'::text) where operation_id=$1 and session_id=$2",
          [String(b.reference), id.session],
        );
        await proprietaire(preuve, q, id);
        exiger(Date.now() < fin && Date.now() - date < 30000, "refus");
        return { etat: "valide" };
      });
    } catch (e) {
      return { etat: e instanceof Rejet ? e.etat : "indisponible" };
    }
  };
}

export function passerellePrivee(c: Config) {
  const agir = creerDecisions(c);
  const headers = {
    "Cache-Control": "no-store, private",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  };
  return async (req: Request) => {
    const refuser = () => new Response(null, { status: 403, headers });
    try {
      const u = new URL(req.url);
      const auth = req.headers.get("authorization") ?? "";
      const n = Number(req.headers.get("content-length"));
      if (
        req.method !== "POST" || u.search || u.hash ||
        !/^\/(?:functions\/v1\/)?mpp-direction-session\/direction$/.test(
          u.pathname,
        ) ||
        req.headers.has("origin") || req.headers.has("cookie") ||
        req.headers.has("x-mpp-session") ||
        !/^application\/json(?:;\s*charset=utf-8)?$/i.test(
          req.headers.get("content-type") ?? "",
        ) ||
        !Number.isSafeInteger(n) || n < 2 || n > 512 || !req.body ||
        auth.length > 8192 || !/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(auth)
      ) return refuser();
      const data = new Uint8Array(n), flux = req.body.getReader();
      let index = 0;
      try {
        for (;;) {
          const { done, value } = await flux.read();
          if (done) break;
          data.set(value, index);
          index += value.length;
        }
      } finally {
        await flux.cancel().catch(() => {});
      }
      if (index !== n) return refuser();
      const b = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(data),
      );
      if (!b || typeof b !== "object" || Array.isArray(b)) return refuser();
      const r = await agir(auth.slice(7), b);
      return r.etat === "refus" ? refuser() : Response.json(r, { headers });
    } catch {
      return refuser();
    }
  };
}
