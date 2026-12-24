// Deux lectures réservées au propriétaire. Aucune fiche retournée et aucune décision.
// L’empreinte réservée lie le titulaire Auth, son adresse confirmée et son facteur.
import { fournisseurDirection } from "./identite.ts";
import { cibleAutorisee } from "./perimetre.ts";
type Lire = Parameters<ReturnType<typeof fournisseurDirection>>[1];
type Validation = Parameters<typeof fournisseurDirection>[1];

const entetes = {
  "Cache-Control": "no-store, private",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
};
const refus = (status = 403) =>
  new Response(null, { status, headers: entetes });
const uuid = (s: string) =>
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s);
// L'identifiant seul ne suffit pas en cas de réattribution. Le pseudo seul
// ne suffit pas non plus. Le résultat ne quitte jamais le serveur.
const controlePersonnel = `
        , (
          select j.id from public.joueurs j
          where encode(sha256(convert_to('mpp-exclusion-v1:'||j.id::text||':'||
            lower(btrim(j.pseudo)),'UTF8')),'hex')=$6
          and not exists (
            select from public.joueurs autre where autre.id<>j.id
              and lower(btrim(autre.pseudo))=lower(btrim(j.pseudo))
          )
        ) as personnel`;
export function creerVerification(
  origine: string,
  reserve: string,
  verifier: Validation,
  lire: Lire,
  exclusion = "",
) {
  const autoriser = fournisseurDirection(origine, verifier);
  return async (req: Request) => {
    try {
      if (!/^[a-f0-9]{64}$/.test(reserve)) return refus(503);
      const u = new URL(req.url);
      const personnel = u.pathname.endsWith("/controle");
      if (
        req.method !== "POST" ||
        !/^\/(?:functions\/v1\/)?mpp-direction-session(?:\/controle)?$/.test(
          u.pathname,
        ) ||
        (personnel && !/^[a-f0-9]{64}$/.test(exclusion)) ||
        u.search || u.hash || req.headers.has("origin") ||
        req.headers.has("cookie") ||
        req.headers.has("x-mpp-session") ||
        !/^application\/json(?:;\s*charset=utf-8)?$/i.test(
          req.headers.get("content-type") ?? "",
        ) ||
        req.headers.get("content-length") !== "2" || !req.body
      ) return refus();
      const bearer = req.headers.get("authorization") ?? "";
      if (
        bearer.length > 8192 ||
        !/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(bearer)
      ) return refus();
      const flux = req.body.getReader();
      let n = 0;
      try {
        for (;;) {
          const { done, value } = await flux.read();
          if (done) break;
          if (value.length > 2 - n) return refus();
          for (const octet of value) {
            if (octet !== [123, 125][n++]) return refus();
          }
        }
      } finally {
        await flux.cancel().catch(() => {});
      }
      if (n !== 2) return refus();
      const id = await autoriser(bearer.slice(7), lire);
      if (
        !id || !uuid(id.titulaire) || !uuid(id.facteur) || !uuid(id.session) ||
        !Number.isSafeInteger(id.fin) || id.fin <= Date.now() ||
        !Number.isSafeInteger(id.confirme) ||
        id.confirme > Date.now() || Date.now() - id.confirme >= 900000
      ) return refus();
      const [etat] = await lire(
        `select not mpp_wg.disponible() and
        exists (select from mpp_maintenance.etat where manuelle and operation is null) as ferme` +
          (personnel ? controlePersonnel : "") + `
        from auth.users u join auth.sessions s on s.user_id=u.id
        join auth.mfa_factors f on f.user_id=u.id and f.id=s.factor_id
        join auth.mfa_amr_claims m on m.session_id=s.id and m.authentication_method='totp'
        where u.id=$1 and f.id=$2 and s.id=$3 and s.aal::text='aal2'
        and f.status::text='verified' and f.factor_type::text='totp'
        and u.email_confirmed_at<=clock_timestamp() and not u.is_anonymous and u.deleted_at is null
        and (u.banned_until is null or u.banned_until<=clock_timestamp())
        and (s.not_after is null or s.not_after>clock_timestamp())
        and m.updated_at>clock_timestamp()-interval '15 minutes'
        and floor(extract(epoch from m.updated_at)*1000)::bigint=$4
        and encode(sha256(convert_to('mpp-direction-v1:'||u.id::text||':'||f.id::text||':'||lower(btrim(u.email)),'UTF8')),'hex')=$5`,
        [
          id.titulaire,
          id.facteur,
          id.session,
          id.confirme,
          reserve,
          ...(personnel ? [exclusion] : []),
        ],
      );
      if (
        etat?.ferme !== true || Date.now() >= id.fin ||
        Date.now() - id.confirme >= 900000
      ) return refus();
      if (personnel) {
        const fiche = Number(etat.personnel);
        // Répéter le contrôle de cible sur la vraie fiche sans lancer d'action.
        if (
          !Number.isSafeInteger(fiche) || fiche <= 0 ||
          cibleAutorisee(fiche, fiche)
        ) return refus();
      }
      return Response.json({
        etat: "prive",
        maintenance: true,
        decisions: false,
        ...(personnel ? { exclusion: true } : {}),
      }, { headers: entetes });
    } catch {
      return refus();
    }
  };
}
