// Seul ce pilote de qualification est destiné à un essai HTTPS temporaire.
// La copie du dépôt reste fermée. Le paquet d'essai fixe le début en UTC.
import { creerControle } from "./controle.ts";

const ouverture = 0;
const origine = Deno.env.get("SUPABASE_URL") ?? "";
Deno.serve(creerControle({ origine, ouverture }));
