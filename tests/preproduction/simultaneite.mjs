import assert from "node:assert/strict";
import { setTimeout as patienter } from "node:timers/promises";

// Le pilote impose un rendez-vous entre les deux requêtes du scénario.
// Aucune commande HTTP ne peut l’activer. Un échec est toujours borné.
function rendezVous() {
  let liberer;
  const attente = new Promise(resolve => { liberer = resolve; });
  return { liberer, attente };
}

export function mesurerTransactions(bloquePar) {
  let essai;
  async function mesurer(fonction, mode, action, revoquer) {
    assert.ok(!essai);
    const depart = rendezVous();
    const fin = rendezVous();
    let delai;
    const limite = new Promise((_, rejeter) => {
      delai = setTimeout(() => rejeter(new Error("Rendez-vous incomplet")), 12000);
    });
    // Les deux promesses d’observation sont aussi libérées lors d’un échec.
    limite.catch(() => {});
    const courant = {
      fonction, mode, revoquer, depart, fin, limite,
      connexions: new Set(), succes: 0, blocage: false
    };
    essai = courant;
    try {
      const resultats = await action();
      assert.equal(courant.connexions.size, 2, "Deux connexions distinctes sont requises");
      assert.equal(courant.blocage, mode !== "independant");
      assert.equal(courant.succes, mode === "unique" ? 1 : 2);
      return resultats;
    } finally {
      clearTimeout(delai);
      essai = undefined;
      depart.liberer();
      fin.liberer();
    }
  }

  async function observer(requete, role, identifier, effectuer) {
    const test = essai;
    if (!test || !requete.startsWith("select mpp_essai." + test.fonction + "(")) return effectuer();
    const { pid, restreint } = await identifier();
    assert.ok(restreint && Number.isSafeInteger(pid) && pid > 0);
    assert.ok(!test.connexions.has(pid) && test.connexions.size < 2);
    test.connexions.add(pid);
    if (test.connexions.size === 2) test.depart.liberer();
    await Promise.race([test.depart.attente, test.limite]);

    // En cas de révocation, l’administration doit acquérir le verrou en premier.
    if (test.revoquer && role !== "direction") await Promise.race([test.fin.attente, test.limite]);
    const resultat = await effectuer();
    test.succes++;
    if (test.mode === "independant") {
      // Les deux écritures doivent arriver jusqu’ici avant le premier COMMIT.
      if (test.succes === 2) test.fin.liberer();
      await Promise.race([test.fin.attente, test.limite]);
    } else if (test.succes === 1) {
      test.fin.liberer();
      const autre = [...test.connexions].find(n => n !== pid);
      // Attendre la preuve du blocage réel dans PostgreSQL, sans supposer
      // qu’un délai arbitraire ou deux clics proches suffisent à le prouver.
      for (let i = 0; i < 160; i++) {
        if (await bloquePar(autre, pid)) {
          test.blocage = true;
          break;
        }
        await patienter(20);
      }
      assert.ok(test.blocage, "Aucune attente SQL observée");
      if (test.revoquer) {
        assert.equal(role, "direction");
        test.revoquer();
      }
    }
    return resultat;
  }

  return { observer, mesurer };
}
