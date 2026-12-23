// Pilote HTTPS temporaire. Cette copie est fermée, sans donnée de joueur.
import { creerPointEntree } from "./controle.ts";
import { type Constat, verifierAdhesion } from "./adhesion.ts";

const ouverture = 0;
const constat: Constat | null = null;
const verifierMembre = verifierAdhesion(constat);
Deno.serve(creerPointEntree({
  origine: Deno.env.get("SUPABASE_URL") ?? "",
  ouverture,
  verifierMembre,
}));
