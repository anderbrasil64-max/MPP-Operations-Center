// Injection de panne locale. Seules les transactions de l’appel désigné
// sont concernées, jamais les autres onglets ni les requêtes simultanées.
import { AsyncLocalStorage } from "node:async_hooks";

export function avecCoupure(creerBase) {
  const contexte = new AsyncLocalStorage();

  async function fabrique() {
    const { db, retirer } = await creerBase();
    return { retirer, db: {
      parallele: db.parallele,
      close: () => db.close(),
      async transaction(operation, role) {
        const panne = contexte.getStore();
        if (!panne || --panne.reste !== 0) return db.transaction(operation, role);
        await db.transaction(async tx => {
          await operation(tx);
          if (panne.avant) throw panne.erreur;
        }, role);
        // Le COMMIT a réussi. Le serveur ne reçoit jamais sa réponse.
        throw panne.erreur;
      }
    } };
  }

  async function couper(operation, { numero = 1, avant = false } = {}) {
    const panne = { reste: numero, avant, erreur: new Error("Coupure simulée") };
    try {
      await contexte.run(panne, operation);
    } catch (e) {
      if (e === panne.erreur) return;
      throw e;
    }
    throw new Error("Transaction à interrompre absente.");
  }

  return { fabrique, couper };
}
