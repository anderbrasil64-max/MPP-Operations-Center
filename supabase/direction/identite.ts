// L'appelant fournit uniquement le vérificateur de signature du projet Auth.
// Une session du clan, une ancienne fiche SuperAdmin et un rôle déclaré sont sans effet.
type Lire = (
  texte: string,
  valeurs: (number | string | null | boolean)[],
) => Promise<Record<string, unknown>[]>;
type Verification = (preuve: string) => Promise<
  {
    sub: string;
    session_id: string;
    aal: string;
    exp: number;
    iss: string;
    aud: string;
  } | null
>;

export function fournisseurDirection(origine: string, valider: Verification) {
  if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(origine)) {
    throw Error("Projet invalide");
  }
  return async (preuve: string, q: Lire) => {
    const claims = await valider(preuve);
    if (
      !claims || claims.iss !== origine + "/auth/v1" ||
      claims.aud !== "authenticated" ||
      claims.aal !== "aal2" || !Number.isSafeInteger(claims.exp) ||
      claims.exp * 1000 <= Date.now()
    ) return null;
    const [r] = await q(
      `select u.id as titulaire,s.id as session,f.id as facteur,
      floor(extract(epoch from m.updated_at)*1000)::bigint as confirme
      from auth.users u join auth.sessions s on s.user_id=u.id
      join auth.mfa_factors f on f.id=s.factor_id and f.user_id=u.id
      join auth.mfa_amr_claims m on m.session_id=s.id and m.authentication_method='totp'
      where u.id=$1 and s.id=$2 and s.aal::text='aal2'
        and u.email_confirmed_at<=clock_timestamp() and not u.is_anonymous and u.deleted_at is null
        and (u.banned_until is null or u.banned_until<=clock_timestamp())
        and (s.not_after is null or s.not_after>clock_timestamp())
        and f.factor_type::text='totp' and f.status::text='verified'
        and f.last_challenged_at between s.created_at and clock_timestamp()
        and m.updated_at between greatest(s.created_at,clock_timestamp()-interval '15 minutes') and clock_timestamp()`,
      [claims.sub, claims.session_id],
    );
    if (!r) return null;
    return {
      titulaire: String(r.titulaire),
      session: String(r.session),
      facteur: String(r.facteur),
      niveau: "aal2",
      methode: "totp",
      confirme: Number(r.confirme),
      fin: claims.exp * 1000,
    };
  };
}
