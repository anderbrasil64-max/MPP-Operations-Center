// Le seul identifiant exclu vient de la configuration vérifiée côté serveur.
// Un numéro absent ou hors limites ferme la décision.
export function cibleAutorisee(exclure: number, cible: number): boolean {
  return Number.isSafeInteger(exclure) && exclure > 0 &&
    Number.isSafeInteger(cible) && cible > 0 && cible !== exclure;
}
