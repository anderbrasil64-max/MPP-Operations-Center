// Références locales aux dossiers. La réservation est commune aux lectures
// simultanées, mais une référence n’est utilisable qu’après un premier COMMIT.
function catalogue() {
  const index = new Map();
  const publiees = new Map();
  let dernier = 0;
  const lire = id => publiees.get(id);

  function ouvrir() {
    const lot = new Set();
    function retenir(entree) {
      const cle = JSON.stringify([entree.nature, entree.id, entree.titulaire, entree.version, entree.tentative]);
      let ligne = index.get(cle);
      if (!ligne) {
        ligne = { numero: ++dernier, entree: Object.freeze(entree), usages: 0, cle };
        index.set(cle, ligne);
      }
      if (!lot.has(ligne)) {
        lot.add(ligne);
        ligne.usages++;
      }
      return ligne.numero;
    }
    function terminer(valide) {
      for (const ligne of lot) {
        if (valide) publiees.set(ligne.numero, ligne.entree);
        ligne.usages--;
        if (!ligne.usages && !publiees.has(ligne.numero)) index.delete(ligne.cle);
      }
      lot.clear();
    }
    return { retenir, lire, terminer };
  }
  return { lire, ouvrir };
}

// Un seul écrivain par session de joueur en mémoire. Les décisions sans
// changement de session restent concurrentes, y compris sur un même dossier.
// La résolution du conflit entre deux valideurs appartient à PostgreSQL.
export function transactions(db, etat) {
  const dossiers = catalogue();
  const files = new Map();
  const travaux = new Set();
  let ferme = false;

  function cibles(indice, message) {
    const joueurs = new Set();
    if (indice !== undefined) joueurs.add(indice);
    if (!message) return joueurs;
    const gestion = ["grade", "suspension"].includes(message.action);
    const ref = dossiers.lire(gestion ? message.cible : message.id);
    if (ref && ((gestion && ref.nature === "membre") ||
        (message.action === "valider" && ["retour", "principal"].includes(ref.nature)))) {
      const profil = gestion ? ref.id : ref.titulaire;
      const i = etat.joueurs.findIndex(j => j.profil && j.profil === profil);
      if (i >= 0) joueurs.add(i);
    }
    return joueurs;
  }

  function executer(operation, indice, message, role) {
    if (ferme) return Promise.reject(new Error("Registre fermé"));
    const reserves = cibles(indice, message);
    const filesUtiles = db.parallele ? [...reserves] : ["unique"];
    const travail = Promise.all(filesUtiles.map(i => files.get(i))).then(async () => {
      const references = dossiers.ouvrir();
      const joueurs = etat.joueurs.map((j, i) => {
        const copie = { ...j, noms: etat.noms, coupe: etat.coupe, references };
        return reserves.has(i) ? copie : Object.freeze(copie);
      });
      const copie = { ...etat, joueurs, references };
      let valide = false;
      try {
        const rep = await db.transaction(tx => operation(tx, copie), role);
        // Une réponse tardive ne peut pas écraser la session d’un autre joueur.
        for (const i of reserves) {
          const { noms: _n, coupe: _c, references: _r, ...joueur } = joueurs[i];
          etat.joueurs[i] = joueur;
        }
        valide = true;
        return rep;
      } finally {
        references.terminer(valide);
      }
    });
    const fin = travail.then(() => {}, () => {});
    travaux.add(fin);
    for (const i of filesUtiles) files.set(i, fin);
    fin.then(() => {
      travaux.delete(fin);
      for (const i of filesUtiles) if (files.get(i) === fin) files.delete(i);
    });
    return travail;
  }

  async function attendre() {
    ferme = true;
    await Promise.all(travaux);
  }
  return { executer, attendre };
}
