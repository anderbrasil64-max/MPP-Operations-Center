// Toutes les dates de compétition sont des jours civils de Paris.
export const joursSemaine = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"];

// Lundi = 1, dimanche = 7. Le calcul en UTC évite les décalages aux changements d’heure.
export function datesProgrammees(debut, serie) {
  const invalide = erreur => ({ dates: [], erreur });
  const valide = s => /^20\d{2}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s;
  if (!valide(debut)) return invalide("Choisis une date de début.");
  if (!serie) return { dates: [debut] };
  if (!valide(serie.fin)) return invalide("Choisis une date de fin.");
  if (serie.fin < debut) return invalide("La fin doit être le même jour que le début ou après.");
  const jours = new Set(serie.jours);
  if (!jours.size || [...jours].some(j => !Number.isInteger(j) || j < 1 || j > 7)) {
    return invalide("Sélectionne au moins un jour de la semaine.");
  }
  const dates = [], fin = Date.parse(serie.fin);
  for (const date = new Date(debut); date.getTime() <= fin; date.setUTCDate(date.getUTCDate() + 1)) {
    if (!jours.has(date.getUTCDay() || 7)) continue;
    dates.push(date.toISOString().slice(0, 10));
    if (dates.length > 366) return invalide("Limite de 366 dates dépassée. Réduis la période ou le nombre de jours cochés.");
  }
  return dates.length ? { dates } : invalide("Aucun jour coché ne tombe dans cette période. Modifie les dates ou les jours.");
}

export function synthese(heures, membres) {
  return heures.map(heure => {
    const disponibles = membres.filter(m => String(m.horaires || "").split(",").some(h => h.trim() === heure));
    return {
      heure, presents: disponibles.filter(m => m.statut === "Présent").length,
      remplacants: disponibles.filter(m => m.statut === "Remplaçant").length
    };
  });
}
export function aVenir(jours, maintenant = new Date()) {
  const champs = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Paris", year: "numeric",
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(maintenant);
  const part = nom => champs.find(x => x.type === nom).value;
  const date = [part("year"), part("month"), part("day")].join("-");
  const heure = part("hour") + ":" + part("minute");
  return jours.map(d => {
    const valides = d.statut === "Présent" || d.statut === "Remplaçant";
    const heures = window.MPPPresences.horaires(valides && d.dispos ? d.dispos : d.horaires).sort();
    const debut = heures.find(h => d.date > date || h >= heure);
    return { ...d, debut, termine: d.date < date || (heures.length > 0 && !debut) };
  }).filter(d => !d.termine).sort((a, b) => a.date.localeCompare(b.date) ||
    (a.debut || "99").localeCompare(b.debut || "99"));
}
export function calendrier(jours, voir, element, bouton) {
  const mois = new Intl.DateTimeFormat("fr-FR", { month: "long", year: "numeric", timeZone: "UTC" });
  const complet = new Intl.DateTimeFormat("fr-FR", { dateStyle: "full", timeZone: "UTC" });
  const liste = [...new Set(jours.map(j => j.date.slice(0, 7)))].sort();
  const zone = element("section", { className: "agenda-mpp", ariaLabel: "Calendrier mensuel" });
  const grille = element("div", { className: "mois-mpp" });
  const label = element("h3", { ariaLive: "polite" });
  let index = 0;
  const avant = bouton("Précédent", () => changer(-1), { ariaLabel: "Mois précédent avec compétition", className: "secondary-button", icon: false });
  const apres = bouton("Suivant", () => changer(1), { ariaLabel: "Mois suivant avec compétition", className: "secondary-button", icon: false });
  zone.append(element("div", { className: "mois-entete" }, [avant, label, apres]), grille,
    element("p", { className: "wg-texte" }, "Sélectionne une date pour afficher ses compétitions."));
  function changer(delta) {
    index = Math.max(0, Math.min(index + delta, liste.length - 1));
    const debut = new Date(liste[index] + "-01T00:00:00Z");
    label.textContent = mois.format(debut);
    avant.disabled = index === 0;
    apres.disabled = index === liste.length - 1;
    const cases = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"].map(n => element("strong", {}, n));
    for (let i = 0; i < (debut.getUTCDay()+6)%7; i++) cases.push(element("span"));
    for (let j = 1; debut.toISOString().startsWith(liste[index]); j++, debut.setUTCDate(j)) {
      const cle = debut.toISOString().slice(0, 10);
      const dates = jours.filter(v => v.date === cle);
      cases.push(dates.length ? bouton(String(j), () => voir(dates), { icon: false,
        ariaLabel: complet.format(debut) + " · " + dates.map(d => d.nom).join(", ") }) : element("span", {}, String(j)));
    }
    grille.replaceChildren(...cases);
  }
  changer(0);
  return zone;
}
