// Le paquet du dépôt reste fermé. Seule la copie de qualification reçoit
// l'ouverture UTC, le numéro du clan et les noms fournis par OVHcloud.
import { creerPointEntree, type Preuve } from "./controle.ts";
import { liaisonOvh, transportOvh } from "./liaison.ts";
import { cleLiaison } from "./coffre.ts";
const ouverture = 0;
const clan = 0;
const serveur = "";
const site = "";
const etape: "connexion" | "reconnexion" = "connexion";

async function verifierMembre(numero: number, preuve: Preuve) {
  const canal = transportOvh(serveur, site);
  const relire = liaisonOvh(clan, await cleLiaison(), canal);
  return !!await relire(numero, etape, preuve);
}

Deno.serve(creerPointEntree({
  origine: Deno.env.get("SUPABASE_URL") ?? "",
  ouverture,
  verifierMembre,
}));
