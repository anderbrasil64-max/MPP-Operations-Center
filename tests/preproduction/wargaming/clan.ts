// Simulation locale de la seconde vérification, jamais incluse dans l'essai HTTPS.
// Les numéros viennent du profil signé et de la configuration du serveur.
function objet(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function numeroValide(v: number) {
  return Number.isSafeInteger(v) && v > 0;
}
export function controleClan(
  attendu: number,
  lire: (numero: number) => Promise<unknown>,
) {
  return async (numero: number) => {
    if (!numeroValide(attendu) || !numeroValide(numero)) return false;
    const rep = await lire(numero);
    if (!objet(rep) || rep.status !== "ok" || !objet(rep.data)) return false;
    const cle = String(numero);
    if (Object.keys(rep.data).length !== 1 || !Object.hasOwn(rep.data, cle)) {
      return false;
    }
    const membre = rep.data[cle];
    return objet(membre) && membre.account_id === numero &&
      objet(membre.clan) &&
      membre.clan.clan_id === attendu;
  };
}
