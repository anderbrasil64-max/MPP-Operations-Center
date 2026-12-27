import test from "node:test";
import assert from "node:assert/strict";
import { tons } from "../../js/apparence.mjs";

function luminance(hex) {
  const valeurs = hex.slice(1).match(/../g).map(s => parseInt(s, 16) / 255)
    .map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4);
  return valeurs[0] * .2126 + valeurs[1] * .7152 + valeurs[2] * .0722;
}

test("Un choix absent ou invalide rétablit l’orange MPP", () => {
  for (const valeur of [null, undefined, {}, 0, "#ff0", "transparent", "#abcd00ff", "#000000 ", "var(--accent)"]) {
    assert.deepEqual(tons(valeur), tons("#ff893d"));
  }
});

test("4 096 couleurs gardent la teinte demandée et une encre lisible", () => {
  for (let n = 0; n < 4096; n++) {
    const hex = "#" + n.toString(16).padStart(3, "0").replace(/./g, "$&$&");
    const { couleur, encre, accent } = tons(hex);
    assert.equal(couleur, hex);
    const a = luminance(couleur) + .05, b = luminance(encre) + .05;
    assert.ok(Math.max(a, b) / Math.min(a, b) >= 4.5, hex);
    assert.ok(luminance(accent) >= .39, hex);
  }
});
