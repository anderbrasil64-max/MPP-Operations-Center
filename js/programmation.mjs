import { datesProgrammees, joursSemaine } from "./calendrier.mjs?v=0.14.1";

const jourParis = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Paris" });
const formatJour = new Intl.DateTimeFormat("fr-FR", {
  weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC"
});
const afficher = iso => formatJour.format(new Date(iso));

export function programmation(date, horaires, serie) {
  const { element, champ, caseACocher } = window.MPPUI;
  const choix = (valeur, libelle, coche) => {
    const controle = element("input", { type: "radio", name: "frequence", value: valeur, checked: coche });
    const groupe = element("label", {}, [controle, element("span", {}, libelle)]);
    return { controle, groupe };
  };
  const unique = choix("unique", "Une journée", !serie);
  const multiple = choix("serie", "Plusieurs jours", !!serie);
  const mode = element("fieldset", { className: "mode-dates" }, [
    element("legend", {}, "Programmation"), element("div", {}, [unique.groupe, multiple.groupe])
  ]);
  const fin = champ({ id: "fin-coupe", type: "date", label: "Date de fin incluse", value: serie?.fin });
  const cases = joursSemaine.map((libelle, i) => caseACocher("jour-coupe-" + (i + 1), libelle,
    serie?.jours.includes(i + 1)));
  const tous = element("button", { className: "choix-semaine", type: "button" });
  const semaine = element("fieldset", { className: "jours-coupe" }, [
    element("legend", {}, "Jours de la semaine"),
    element("div", { className: "aide-semaine" }, [
      element("p", { className: "field-help" }, "Coche un ou plusieurs jours. Les horaires seront les mêmes pour chaque date."),
      tous
    ]),
    element("div", { className: "grille-semaine" }, cases.map(c => c.groupe))
  ]);
  const bilan = element("strong", { role: "status", ariaAtomic: "true" });
  const liste = element("div");
  const apercu = element("section", { className: "apercu-dates", ariaLabel: "Aperçu de la programmation" }, [
    element("p", { className: "wg-rubrique" }, "Aperçu"), bilan, liste
  ]);
  const bornes = element("div", { className: "bornes-coupe" }, [date.groupe, fin.groupe]);
  const zone = element("div", { className: "calendrier-coupe" }, [mode, bornes, semaine, horaires.groupe, apercu]);
  const lire = () => multiple.controle.checked ? {
    fin: fin.controle.value,
    jours: cases.flatMap((c, i) => c.controle.checked ? [i + 1] : [])
  } : undefined;
  function calcul() {
    const debut = date.controle.value;
    if (debut && debut < jourParis.format(new Date())) {
      return { dates: [], erreur: "Choisis une date à partir d’aujourd’hui, heure de Paris." };
    }
    return datesProgrammees(debut, lire());
  }
  function actualiser() {
    const repetee = multiple.controle.checked;
    date.groupe.querySelector("label").textContent = repetee ? "Date de début" : "Date de jeu";
    date.controle.min = jourParis.format(new Date());
    fin.controle.min = date.controle.value || date.controle.min;
    fin.controle.required = repetee;
    fin.groupe.hidden = semaine.hidden = fin.controle.disabled = semaine.disabled = !repetee;
    tous.textContent = cases.every(c => c.controle.checked) ? "Tout décocher" : "Tout cocher";
    const { dates, erreur } = calcul();
    apercu.hidden = !repetee;
    const ouvert = liste.querySelector("details")?.open;
    liste.replaceChildren();
    if (!repetee || erreur) {
      bilan.textContent = repetee ? erreur : "";
      return;
    }
    const heures = window.MPPCompetitions.analyserHoraires(horaires.controle.value);
    const valides = heures.horaires.length && !heures.invalides.length && !heures.doublons.length && heures.horaires.length <= 32;
    bilan.textContent = (dates.length === 1 ? "1 journée" : dates.length + " journées") +
      (valides ? " · " + heures.horaires.sort().join(" · ") : "");
    const etiquettes = element("ul", { className: "liste-dates" }, dates.map(d =>
      element("li", {}, element("time", { dateTime: d }, afficher(d)))));
    if (dates.length > 6) {
      liste.append(element("details", { open: ouvert }, [
        element("summary", {}, "Voir les dates du " + afficher(dates[0]) + " au " + afficher(dates.at(-1))),
        etiquettes
      ]));
    } else liste.append(etiquettes);
  }
  tous.addEventListener("click", () => {
    const cocher = !cases.every(c => c.controle.checked);
    cases.forEach(c => { c.controle.checked = cocher; });
    semaine.dispatchEvent(new Event("change", { bubbles: true }));
  });
  zone.addEventListener("change", actualiser);
  zone.addEventListener("input", actualiser);
  actualiser();
  return { zone, lire, calcul };
}
