import { test } from "node:test";
import assert from "node:assert/strict";
import { datesProgrammees } from "../../js/calendrier.mjs";

test("Une date seule programme une journée, y compris le 29 février", () => {
  assert.deepEqual(datesProgrammees("2028-02-29").dates, ["2028-02-29"]);
  assert.ok(datesProgrammees("2027-02-29").erreur);
});

test("La période inclut ses bornes uniquement pour les jours choisis, sans doublon", () => {
  const dates = ["2027-01-04", "2027-01-06", "2027-01-11", "2027-01-13"];
  for (const [debut, fin] of [["2027-01-04", "2027-01-13"], ["2027-01-02", "2027-01-14"]]) {
    assert.deepEqual(datesProgrammees(debut, { fin, jours: [3, 1] }).dates, dates);
  }
  assert.deepEqual(datesProgrammees("2027-01-04", { fin: "2027-01-04", jours: [1] }).dates, [dates[0]]);
});

test("Dimanches de changement d’heure et passage à l’année suivante", () => {
  for (const [debut, fin] of [["2027-03-28", "2027-03-29"], ["2027-10-31", "2027-11-01"],
    ["2028-12-31", "2029-01-01"]]) {
    assert.deepEqual(datesProgrammees(debut, { fin, jours: [1, 7] }).dates, [debut, fin]);
  }
});

test("Une saisie incomplète ou sans date correspondante produit un message et aucune date", () => {
  for (const [fin, jours] of [["", [1]], ["2026-12-31", [1]], ["2027-02-30", [1]],
    ["2027-01-10", []], ["2027-01-10", [0]], ["2027-01-06", [7]]]) {
    const bilan = datesProgrammees("2027-01-04", { fin, jours });
    assert.ok(bilan.erreur);
    assert.deepEqual(bilan.dates, []);
  }
});

test("La limite porte sur les dates de jeu, sans tronquer une saison", () => {
  const jours = [1, 2, 3, 4, 5, 6, 7];
  assert.equal(datesProgrammees("2028-01-01", { fin: "2028-12-31", jours }).dates.length, 366);
  assert.match(datesProgrammees("2028-01-01", { fin: "2029-01-01", jours }).erreur, /366/);
  assert.equal(datesProgrammees("2028-01-01", { fin: "2029-01-01", jours: [1] }).dates.length, 53);
});
