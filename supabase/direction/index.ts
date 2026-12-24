// La copie du dépôt est inerte. L'empreinte du titulaire et du facteur est
// associée au seul paquet privé après vérification indépendante dans Auth.
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { creerVerification } from "./session.ts";
const reserve = "";
// Uniquement dans la copie privée installée, jamais dans le client Windows.
const exclusion = "";
const env = (k: string) => Deno.env.get(k) ?? "";
const ferme = () =>
  new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } });
function preparer() {
  const url = env("SUPABASE_URL"),
    publique = env("SUPABASE_ANON_KEY"),
    base = env("SUPABASE_DB_URL");
  if (
    !base || !publique || !reserve ||
    !/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url)
  ) return ferme;
  const client = createClient(url, publique, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      fetch: (input, options) =>
        fetch(input, {
          ...options,
          redirect: "error",
          signal: AbortSignal.timeout(4500),
        }),
    },
  });
  const sql = postgres(base, {
    ssl: true,
    max: 2,
    prepare: false,
    connect_timeout: 4,
    idle_timeout: 4,
    onnotice: () => {},
  });
  return creerVerification(
    url,
    reserve,
    async (preuve) => {
      const { data, error } = await client.auth.getClaims(preuve);
      const c = data?.claims;
      if (
        error || !c || c.role !== "authenticated" || c.aal !== "aal2" ||
        c.is_anonymous === true ||
        c.iss !== url + "/auth/v1" || c.aud !== "authenticated" || !c.sub ||
        !c.session_id
      ) return null;
      return {
        sub: c.sub,
        session_id: c.session_id,
        exp: c.exp,
        iss: c.iss,
        aud: c.aud,
        aal: c.aal,
      };
    },
    async (texte, params) => await sql.unsafe(texte, params),
    exclusion,
  );
}
function demarrer() {
  try {
    return preparer();
  } catch {
    return ferme;
  }
}
Deno.serve(demarrer());
