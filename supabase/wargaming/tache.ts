// Paquet réservé à la tâche rappel-presences-discord. Aucun repli vers une annonce collective.
import postgres from "postgres";
import { timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { distribuer } from "./distribution.ts";
import { botPrive } from "./bot-prive.ts";
import { consulterOvh, transportOvh } from "./liaison.ts";
import { cleLiaison } from "./coffre.ts";
const env = (k: string) => Deno.env.get(k) ?? "";
const reponse = (status: number) =>
  new Response(null, { status, headers: { "Cache-Control": "no-store" } });
function preparer() {
  const url = env("SUPABASE_DB_URL"),
    attendu = Buffer.from(env("CRON_SECRET_RAPPEL_PRESENCES"));
  const clan = Number(env("MPP_CLAN_EU")), cle = env("DISCORD_BOT_TOKEN");
  if (
    !url || !clan || !cle || attendu.length < 16 ||
    env("MPP_RAPPELS_PRIVES") !== "oui"
  ) return () => reponse(503);
  const ovh = transportOvh(env("MPP_SERVEUR_OVH"), env("MPP_SITE_OVH"));
  const sql = postgres(url, {
    ssl: true,
    prepare: false,
    max: 2,
    connect_timeout: 4,
    idle_timeout: 4,
    onnotice: () => {},
  });
  return async (req: Request) => {
    try {
      const recu = Buffer.from(req.headers.get("x-cron-secret") ?? "");
      if (
        !["GET", "POST"].includes(req.method) || req.headers.has("origin") ||
        new URL(req.url).search ||
        recu.length !== attendu.length || !timingSafeEqual(recu, attendu)
      ) return reponse(401);
      if (
        Number(req.headers.get("content-length") ?? 0) > 512 ||
        req.headers.has("transfer-encoding")
      ) return reponse(413);
      await req.body?.cancel();
      let verifier: ReturnType<typeof consulterOvh> | undefined;
      const resultat = await distribuer({
        q: async (s, p) => await sql.unsafe(s, p),
        clan,
        ...botPrive(cle, fetch),
        verifier: async (n, g) => {
          verifier ??= consulterOvh(clan, await cleLiaison(), ovh);
          const constat = await verifier(n, "validation");
          return !!constat && !("absent" in constat) && constat.rang <= g &&
            constat.clan === clan;
        },
      });
      return reponse(resultat.etat === "ok" ? 204 : 503);
    } catch {
      return reponse(503);
    }
  };
}
function demarrer() {
  try {
    return preparer();
  } catch {
    return () => reponse(503);
  }
}
Deno.serve(demarrer());
