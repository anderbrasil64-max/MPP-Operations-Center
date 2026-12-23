// Le paquet privé reste fermé tant que la mise en service n'a pas été décidée.
// Même activé, chaque appel vérifie le verrou serveur de maintenance.
import postgres from "postgres";
import { creerComptes, type Lire } from "./comptes.ts";
import { cleLiaison } from "./coffre.ts";
import { consulterOvh, transportOvh } from "./liaison.ts";
const env = (nom: string) => Deno.env.get(nom) ?? "";
const ferme = () =>
  new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } });
function initialiser() {
  const url = env("SUPABASE_DB_URL");
  if (!url || env("MPP_COMPTES_ACTIFS") !== "oui") return ferme;
  const origine = env("SUPABASE_URL"), clan = Number(env("MPP_CLAN_EU"));
  const canal = transportOvh(env("MPP_SERVEUR_OVH"), env("MPP_SITE_OVH"));
  const sql = postgres(url, {
    ssl: true,
    prepare: false,
    max: 2,
    connect_timeout: 5,
    idle_timeout: 5,
    onnotice: () => {},
  });
  // Seules des requêtes définies dans le paquet serveur sont exécutées.
  // Les valeurs sont liées séparément, sans interpolation ni traces.
  const lire: Lire = async (texte, params) => await sql.unsafe(texte, params);
  return creerComptes({
    origine,
    clan,
    lire,
    transaction: async (action) =>
      await sql.begin(async (tx) =>
        await action(async (texte, params) => await tx.unsafe(texte, params))
      ),
    secretDiscord: () => env("DISCORD_LINK_CODE_PEPPER"),
    consulter: async (...args) =>
      await consulterOvh(clan, await cleLiaison(), canal)(...args),
  });
}
function demarrer() {
  try {
    return initialiser();
  } catch {
    return ferme;
  }
}
Deno.serve(demarrer());
