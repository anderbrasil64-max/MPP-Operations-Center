import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

const root = path.resolve("site-dist");
const expected = new Set([
  ".nojekyll",
  "CNAME",
  "images/logo_mpp_280.webp",
  "images/alpes-1200.webp",
  "images/alpes-1920.webp",
  "images/mpp-192.png",
  "images/mpp-512.png",
  "mpp.webmanifest",
  "index.html",
  "js/config.js",
  "js/demarrer.js",
  "js/brouillon.mjs",
  "js/calendrier.mjs",
  "js/programmation.mjs",
  "js/apparence.mjs",
  "js/officier.mjs",
  "js/acces-wg.mjs",
  "js/admin-auth.mjs",
  "js/administration.mjs",
  "js/activites-wg.mjs",
  "js/client-wargaming.mjs",
  "js/competitions.js",
  "js/dialog.js",
  "js/discord.js",
  "js/icons.js",
  "js/joueurs.js",
  "js/journal.js",
  "js/logger.js",
  "js/navigation.js",
  "js/presences.js",
  "js/session-store.js",
  "js/state.js",
  "js/ui.js",
  "style.css",
]);
const forbiddenPath = /(^|\/)(?:direction|supabase|migrations|functions|\.git|\.github|tests?|scripts?|docs?|node_modules)(?:\/|$)|\.(?:sql|ts|env|bak|backup|key|pem)$/i;

async function list(directory) {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await list(absolute));
    else result.push(path.relative(root, absolute).replaceAll("\\", "/"));
  }
  return result;
}

await stat(root);
const files = (await list(root)).sort();
const errors = [];
for (const file of files) {
  if (forbiddenPath.test(file)) errors.push(`Chemin interdit dans l'artefact: ${file}`);
  if (!expected.has(file)) errors.push(`Fichier non autorise dans l'artefact: ${file}`);
}
for (const file of expected) {
  if (!files.includes(file)) errors.push(`Fichier runtime manquant: ${file}`);
}

const html = await readFile(path.join(root, "index.html"), "utf8");
for (const match of html.matchAll(/(?:src|href)="(?!https?:|#)([^"?]+)(?:\?[^"#]*)?"/g)) {
  if (!files.includes(match[1])) errors.push(`Reference locale absente: ${match[1]}`);
}

console.info("Manifeste site-dist:");
files.forEach((file) => console.info(`- ${file}`));
if (errors.length) throw new Error(errors.join("\n"));
console.info(`Artefact valide: ${files.length} fichiers runtime.`);
