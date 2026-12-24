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
import { creerDirection } from "./console.ts";

type Verifier = Parameters<typeof fournisseurDirection>[1];
type Config = {
  origine: string;
  clan: number;
  reserve: string;
  verifier: Verifier;
  transaction: Transaction;
  consulter: ReturnType<typeof consulterOvh>;
};
type Identite = NonNullable<
  Awaited<ReturnType<ReturnType<typeof fournisseurDirection>>>
>;
const uuid = (v: unknown): v is string =>
  typeof v === "string" &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const limite = (id: Identite) => Math.min(id.fin, id.confirme + 900000);
const digest = (id: Identite, d: Objet) =>
  createHash("sha256").update(JSON.stringify([
    "mpp-direction-validation-v2",
    id.titulaire,
    id.facteur,
    id.session,
    id.confirme,
    d.grade,
    d.wot,
    d.etat,
    d.dossier,
    d.joueur,
    d.compte,
    d.revision,
    d.pseudo,
    d.auth_version,
    d.preuve,
    d.instant,
  ])).digest("hex");

// Les candidatures découlent d'une preuve OpenID consommée par mpp_wg.ouvrir.
// Pour le commandant, exiger aussi une preuve récente et une candidature unique.
const candidats = ` from mpp_wg.liens l join public.joueurs j on j.id=l.joueur
   left join lateral (select * from mpp_wg.preuves where compte=l.compte order by cree desc limit 1) p on l.wot=1
   where l.clan=$1 and (
     (l.etat='attente' and l.grade=11 and j.statut='Inactif' and j.roles='Réserviste')
     or (l.etat='actif' and l.wot<l.grade and not l.promotion_refusee
          and j.statut='Actif' and j.roles=mpp_wg.role_site(l.grade)))
     and (l.wot<>1 or (p.clan=l.clan and p.rang=1 and p.utilise
     and lower(p.pseudo)=lower(btrim(j.pseudo)) and (p.revision=l.revision or (p.revision=0 and l.revision=1))
     and p.cree between clock_timestamp()-interval '5 minutes' and clock_timestamp()
     and not exists(select from mpp_wg.liens autre where autre.clan=l.clan
       and autre.joueur<>l.joueur and autre.etat in ('actif','attente') and autre.wot=1)))`;

async function candidat(q: Lire, clan: number, choix: string | number) {
  const rows = await q(
    `select l.joueur,l.compte,l.dossier,l.revision,j.pseudo,j.auth_version,l.wot,l.grade,l.etat,
     encode(p.empreinte,'hex') as preuve,floor(extract(epoch from p.cree)*1000)::bigint as instant` +
      candidats +
      (typeof choix === "number" ? " and l.joueur=$2" : " and l.dossier=$2"),
    [clan, choix],
  );
  if (rows.length !== 1) return null;
  const d = rows[0];
  exiger(
    Number.isSafeInteger(Number(d.joueur)) && Number(d.joueur) > 0 &&
      /^[a-z0-9_]{3,24}$/i.test(String(d.pseudo)) && Number(d.wot) >= 1 &&
      Number(d.wot) <= 11,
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
      `select mpp_wg.disponible() as ouvert from auth.users u
      where u.id=$1 and encode(sha256(convert_to('mpp-direction-v1:'||u.id::text||':'||$2::text||':'||lower(btrim(u.email)),'UTF8')),'hex')=$3`,
      [i.titulaire, i.facteur, c.reserve],
    );
    exiger(
      rows.length === 1 &&
        (!attendu ||
          (attendu.confirme === i.confirme &&
            attendu.session === i.session &&
            attendu.facteur === i.facteur &&
            attendu.titulaire === i.titulaire)),
      "refus",
    );
    exiger(rows[0].ouvert === true, "maintenance");
    return i;
  }
  async function grade(d: Objet) {
    const r = await c.consulter(Number(d.compte), "validation");
    exiger(
      r && !("absent" in r) && r.clan === c.clan && r.rang === Number(d.wot) &&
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
          Number.isSafeInteger(c.clan) && c.clan > 0 && preuve.length >= 32 &&
          preuve.length <= 8192,
        "refus",
      );
      const { id } = await c.transaction(async (q) => ({
        id: await proprietaire(preuve, q),
      })) as { id: Identite };
      const tableau = b.action === "tableau";
      if (tableau) exiger(Object.keys(b).length === 1, "refus");
      if (tableau || b.action === "file" || b.action === "decider") {
        const direction = creerDirection({
          titulaire: id.titulaire,
          facteur: id.facteur,
          exclure: null,
          clan: c.clan,
          transaction: c.transaction,
          consulter: c.consulter,
          authentifier: (p, q) => proprietaire(p, q, id),
        });
        const reponse = await direction(
          preuve,
          tableau ? { action: "file" } : b,
        );
        if (reponse.etat !== "file") return reponse;
        return await c.transaction(async (q) => {
          await proprietaire(preuve, q, id);
          const dossiers = await q(
            "select l.dossier,j.pseudo,l.wot as grade,l.etat='actif' as promotion" +
              (tableau
                ? ",floor(extract(epoch from p.cree)*1000)::bigint as instant"
                : "") +
              candidats +
              " order by l.wot,lower(j.pseudo),l.dossier",
            [c.clan],
          );
          if (!tableau) return { ...reponse, dossiers };
          // Une inscription expirée est informative, sans référence de décision.
          const renouveler = await q(
            `select j.pseudo from mpp_wg.liens l join public.joueurs j on j.id=l.joueur
             where l.clan=$1 and l.wot=1 and l.etat='attente' and l.grade=11
               and j.statut='Inactif' and j.roles='Réserviste'
               and not exists(select from mpp_wg.preuves p where p.compte=l.compte
                 and p.clan=l.clan and p.rang=1 and p.utilise
                 and p.cree>=clock_timestamp()-interval '5 minutes')
               and not exists(select from mpp_wg.liens autre where autre.clan=l.clan
                 and autre.joueur<>l.joueur and autre.etat in ('actif','attente') and autre.wot=1)`,
            [c.clan],
          );
          // Aucun identifiant du fournisseur, aucune fiche administrative ou donnée de connexion.
          const [bilan] = await q(
            `select count(*)::int as actifs,
               count(*) filter (where nullif(btrim(j.discord_id),'') is not null)::int as lies,
               (select count(*)::int from public.competitions where statut='Ouverte') as ouvertes
             from mpp_wg.liens l join public.joueurs j on j.id=l.joueur
             where l.clan=$1 and l.etat='actif' and j.statut='Actif'`,
            [c.clan],
          );
          const dates = await q(
            `select c.nom,d.date_competition::text as jour
             from public.dates_competition d join public.competitions c on c.id=d.competition_id
             where c.statut='Ouverte' and d.date_competition >= (clock_timestamp() at time zone 'Europe/Paris')::date
             order by d.date_competition,c.nom,d.id limit 5`,
            [],
          );
          await proprietaire(preuve, q, id);
          return {
            ...reponse,
            bilan,
            dates,
            maintenant: Date.now(),
            renouveler: renouveler.filter((j) =>
              !dossiers.some((d) => d.pseudo === j.pseudo)
            ),
            dossiers: dossiers.map(({ instant, ...d }) =>
              Number(d.grade) === 1
                ? { ...d, finPreuve: Number(instant) + 300000 }
                : d
            ),
          };
        });
      }
      const examen = b.action === "examinerMembre";
      exiger(
        examen
          ? Object.keys(b).sort().join() === "action,dossier" && uuid(b.dossier)
          : b.action === "confirmerMembre" &&
            Object.keys(b).sort().join() === "accord,action,reference" &&
            uuid(b.reference) && typeof b.accord === "boolean",
        "refus",
      );
      // Consommer la référence avant tout appel distant, y compris pour un refus ou une panne.
      const vue = await c.transaction(async (q) => {
        await proprietaire(preuve, q, id);
        if (examen) return { d: await candidat(q, c.clan, String(b.dossier)) };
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
        return { d: await candidat(q, c.clan, Number(r.joueur_id)), r };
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
        const relu = await candidat(q, c.clan, joueur);
        exiger(
          relu && digest(id, relu) === empreinte && Date.now() - date < 30000 &&
            date <= Date.now(),
          "conflit",
        );
        const fin = Math.min(
          limite(id),
          Number(d.wot) === 1 ? Number(d.instant) + 300000 : limite(id),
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
          return {
            etat: "apercu",
            pseudo: d.pseudo,
            grade: Number(d.wot),
            promotion: d.etat === "actif",
            reference,
            fin,
          };
        }
        const rang = Number(d.wot), promotion = d.etat === "actif";
        const [controle] = await q(
          "select mpp_wg.observer($1,$2,$3,$4,$5) as etat",
          [Number(d.compte), c.clan, rang, Number(d.revision), date],
        );
        exiger(controle?.etat === d.etat, "conflit");
        await q("select mpp_wg.invalider($1,'decision_officier')", [joueur]);
        const fiche = await q(
          "update public.joueurs set statut='Actif',roles=mpp_wg.role_site($2::smallint) where id=$1 and auth_version>=$3 returning id",
          [joueur, rang, Number(d.auth_version)],
        );
        const lien = await q(
          `update mpp_wg.liens set etat='actif',grade=wot,dossier=gen_random_uuid(),revision=revision+1,promotion_refusee=false
     where joueur=$1 and dossier=$2 and revision=$3 and etat=$4 and wot=$5 and grade=$6 and mpp_wg.disponible() returning joueur`,
          [
            joueur,
            String(d.dossier),
            Number(d.revision),
            String(d.etat),
            rang,
            Number(d.grade),
          ],
        );
        exiger(fiche.length === 1 && lien.length === 1, "conflit");
        await q(
          "insert into mpp_wg.decisions(dossier,joueur,officier,motif,avant,apres) values($1,$2,null,$3,$4,$5)",
          [
            String(d.dossier),
            joueur,
            promotion ? "promotion" : "validation",
            Number(d.grade),
            rang,
          ],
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
  const site = "https://mpp-clan.fr";
  const base = {
    "Vary": "Origin",
    "Cache-Control": "no-store, private",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  };
  return async (req: Request) => {
    const origin = req.headers.get("origin");
    const web = origin === site;
    const headers = new Headers(base);
    if (web) headers.set("Access-Control-Allow-Origin", site);
    const refuser = () => new Response(null, { status: 403, headers });
    try {
      const u = new URL(req.url);
      const auth = req.headers.get("authorization") ?? "";

      if (
        u.search || u.hash ||
        !/^\/(?:functions\/v1\/)?mpp-direction-session\/direction$/.test(
          u.pathname,
        ) ||
        (origin !== null && !web) || req.headers.has("cookie") ||
        req.headers.has("x-mpp-session")
      ) return refuser();
      if (req.method === "OPTIONS") {
        const permis = [
          "authorization",
          "content-type",
          "apikey",
          "x-mpp-direction",
        ];
        const souhaite =
          (req.headers.get("access-control-request-headers") ?? "")
            .toLowerCase().split(",").map((v) => v.trim());
        if (
          !web || req.headers.get("access-control-request-method") !== "POST" ||
          !souhaite.includes("x-mpp-direction") ||
          !souhaite.includes("authorization") ||
          souhaite.some((v) => !permis.includes(v))
        ) return refuser();
        headers.set("Access-Control-Allow-Methods", "POST");
        headers.set("Access-Control-Allow-Headers", permis.join(", "));
        return new Response(null, { status: 204, headers });
      }
      const taille = req.headers.get("content-length");
      const n = taille === null && web ? 512 : Number(taille);
      if (
        req.method !== "POST" ||
        (web
          ? req.headers.get("x-mpp-direction") !== "web"
          : req.headers.has("x-mpp-direction")) ||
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
      if (index < 2 || (taille !== null && index !== n)) return refuser();
      const b = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          data.subarray(0, index),
        ),
      );
      if (!b || typeof b !== "object" || Array.isArray(b)) return refuser();
      const r = await agir(auth.slice(7), b);
      return r.etat === "refus" ? refuser() : Response.json(r, { headers });
    } catch {
      return refuser();
    }
  };
}
