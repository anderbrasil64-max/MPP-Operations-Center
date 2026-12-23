import test from "node:test";
import { baseIntegree, fichier } from "../preproduction/base.mjs";
import { verifierRepetition } from "../preproduction/repetition.mjs";
import { trousseSimulee } from "../preproduction/identites.mjs";
import { installer, reinitialiser, enroler, rouvrir } from "../socle/parcours.mjs";
import { verifierDirectionHttp } from "../socle/direction.mjs";
import { piloteRemises } from "../socle/remises.mjs";

test("Direction privée · variante historique, remise à zéro, reprise, officier distinct et accord individuel", {
  timeout: 180000
}, async () => {
  const { db, retirer } = await baseIntegree();
  const charger = chemin => fichier(db, chemin);
  const trousse = trousseSimulee({ reserve: true });
  try {
    await verifierRepetition(db);
    await retirer();
    await charger("tests/socle/variante_phase6.sql");
    await installer(db, charger);
    await reinitialiser(db);
    const direction = await enroler(db, trousse);
    await rouvrir(db, direction, { inscriptionHttp: true });
    await verifierDirectionHttp(db, charger, trousse, { distribuer: piloteRemises(db) });
  } catch (e) {
    const source = e.stack?.match(/(?:[a-z-]+\.mjs):\d+/g)?.slice(0, 4) ?? [];
    const code = /^[0-9A-Z]{5}$/.test(e.code) ? e.code : "contrat";
    throw new Error(["Direction privée", code, ...source].join(" · "));
  } finally {
    await db.close();
  }
});
