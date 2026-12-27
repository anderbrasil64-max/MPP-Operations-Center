// Un seul brouillon de compétition, éphémère, sans identifiant de session.
// La restauration vérifie à nouveau les droits, la version et le dossier côté serveur.
const cle = "mpp.competition.brouillon";
const duree = 30 * 60 * 1000;
const serieValide = serie => serie === undefined || (typeof serie?.fin === "string" &&
  serie.fin.length <= 10 && Array.isArray(serie.jours) && serie.jours.length <= 7 &&
  new Set(serie.jours).size === serie.jours.length &&
  serie.jours.every(j => Number.isInteger(j) && j >= 1 && j <= 7));
const autorise = p => p?.grade <= 4 && p.droits?.competitions === true &&
  typeof p.repere === "string" && /^[a-f0-9]{64}$/.test(p.repere);
export function effacerBrouillon() {
  try { sessionStorage.removeItem(cle); } catch { /* Stockage désactivé. */ }
}
export function retenir(p, contenu) {
  if (!autorise(p)) return false;
  try {
    sessionStorage.setItem(cle, JSON.stringify({ ...contenu, repere: p.repere, fin: Date.now() + duree }));
    return true;
  } catch { return false; }
}
export function retrouver(p) {
  try {
    const b = JSON.parse(sessionStorage.getItem(cle));
    if (b && autorise(p) && b.repere === p.repere && Number.isSafeInteger(b.fin) &&
        b.fin > Date.now() && b.fin <= Date.now() + duree && typeof b.operation === "string" &&
        /^[a-f0-9-]{36}$/.test(b.operation) && typeof b.champs?.nom === "string" &&
        typeof b.champs.description === "string" && typeof b.champs.horaires === "string" &&
        typeof b.champs.date === "string" && typeof b.champs.statut === "string" &&
        typeof b.champs.public === "string" && serieValide(b.serie)) return b;
  } catch { /* Une donnée locale illisible ne constitue jamais une demande. */ }
  effacerBrouillon();
  return null;
}
