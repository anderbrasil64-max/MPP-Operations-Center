import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const version = "0.15.0";
const libelle = "Alpha 0.15.0 - Interface MPP";
const [html, config, app, supabase, packageJson] = await Promise.all([
  readFile("index.html", "utf8"),
  readFile("js/config.js", "utf8"),
  readFile("app.js", "utf8"),
  readFile("supabase.js", "utf8"),
  readFile("package.json", "utf8")
]);

assert.ok(
  html.includes(libelle.replace("&", "&amp;")),
  "Le libelle de version HTML est incoherent."
);
assert.match(config, new RegExp(libelle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
assert.match(app, /Version Alpha 0\.15\.0 - Interface MPP/);
assert.match(supabase, /Version Alpha 0\.15\.0 - Interface MPP/);
assert.equal(JSON.parse(packageJson).version, "0.15.0");
assert.ok(app.includes(`./js/acces-wg.mjs?v=${version}`));
assert.ok((await readFile("js/demarrer.js", "utf8")).includes(`./acces-wg.mjs?v=${version}`));
for (const path of ["js/acces-wg.mjs","js/activites-wg.mjs","js/programmation.mjs","js/apparence.mjs","js/officier.mjs","js/administration.mjs","style.css","mpp.webmanifest"]) {
  const contenu = await readFile(path, "utf8");
  for (const [, v] of contenu.matchAll(/\?v=([\d.]+)/g)) assert.equal(v, version, path);
}
assert.ok((await readFile("js/acces-wg.mjs", "utf8")).includes(`./client-wargaming.mjs?v=${version}`));
assert.ok((await readFile("js/acces-wg.mjs", "utf8")).includes(`./activites-wg.mjs?v=${version}`));
assert.ok((await readFile("js/acces-wg.mjs", "utf8")).includes(`./administration.mjs?v=${version}`));
assert.ok((await readFile("js/administration.mjs", "utf8")).includes(`./admin-auth.mjs?v=${version}`));

const localReferences = [...html.matchAll(/(?:src|href)="(?!https?:|#)([^"?]+)\?v=([^"&]+)"/g)];
assert.ok(localReferences.length >= 13, "Les ressources locales doivent etre versionnees.");
for (const [, resource, cache] of localReferences) {
  assert.equal(cache, version, `Cache-busting incoherent: ${resource}`);
}

console.info(`Version et cache-busting coherents: ${libelle}.`);
