import { createHash, randomBytes } from "node:crypto";

// Les tests reproduisent le passage du code par l'interaction signée en
// appelant sa RPC de service sur la seule instance PostgreSQL jetable.
export function activitesJetables(db) {
  const cle = randomBytes(32).toString("hex");
  let incident;
  const config = {
    secretDiscord: () => cle,
    transaction: (action) => db.transaction(async (tx) => action(async (sql, params) => {
      try {
        return (await tx.query(sql, params)).rows;
      } catch (e) {
        if (e.code !== "23505") incident = e.code ?? "PostgreSQL";
        throw e;
      }
    }))
  };
  function verifier() {
    if (incident) throw new Error("Échec du contrat PostgreSQL " + incident);
  }
  async function lier(code, numero, nom = "PiloteTest") {
    const empreinte = createHash("sha256").update(cle + ":" + code).digest("hex");
    const { rows } = await db.query(
      "select public.edge_enregistrer_identite_discord_site($1,$2,$3) as retour",
      [empreinte, String(numero), nom]
    );
    return rows[0].retour.succes;
  }
  return { config, verifier, lier };
}
