import test from "node:test";
import { baseIntegree, fichier } from "../preproduction/base.mjs";
import { verifierRepetition } from "../preproduction/repetition.mjs";
import { installer, reinitialiser } from "../socle/parcours.mjs";
import { verifierIdentite } from "../socle/identite-privee.mjs";

test("Identité privée · adresse réservée, second facteur, expiration et révocation du fournisseur", {
  timeout: 180000
}, async () => {
  const { db, retirer } = await baseIntegree();
  const charger = chemin => fichier(db, chemin);
  try {
    await verifierRepetition(db);
    await retirer();
    await installer(db, charger);
    await reinitialiser(db);
    await verifierIdentite(db, charger);
  } catch (e) {
    const source = e.stack?.match(/(?:[a-z-]+\.mjs):\d+/g)?.slice(0, 4) ?? [];
    const code = /^[0-9A-Z]{5}$/.test(e.code) ? e.code : "contrat";
    throw new Error(["Identité privée", code, ...source].join(" · "));
  } finally {
    await db.close();
  }
});
