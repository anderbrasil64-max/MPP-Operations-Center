import postgres from "postgres";

// Connexion du runtime, requête fixe, aucun paramètre issu du retour OpenID.
// Aucun affichage d'erreur SQL, aucune copie persistante hors du coffre.
export async function cleLiaison() {
  const cible = Deno.env.get("SUPABASE_DB_URL");
  if (!cible) throw new Error("Configuration absente");
  const sql = postgres(cible, {
    prepare: false,
    max: 1,
    connect_timeout: 5,
    idle_timeout: 5,
    ssl: true,
    onnotice: () => {},
  });
  try {
    const lignes = await sql`
      select decrypted_secret as valeur
      from vault.decrypted_secrets
      where name = 'MPP_OVH_LIAISON_V1' limit 2
    `;
    if (
      lignes.length !== 1 || typeof lignes[0].valeur !== "string" ||
      !/^[a-f0-9]{64}$/.test(lignes[0].valeur)
    ) throw new Error("Configuration invalide");
    return lignes[0].valeur as string;
  } finally {
    await sql.end({ timeout: 1 });
  }
}
