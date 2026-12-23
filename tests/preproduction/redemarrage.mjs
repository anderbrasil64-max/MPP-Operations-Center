// Processus de test éphémère. Le parent désigne la phase et la base
// jetable vérifiée par le même garde que le test HTTP natif.
if (process.send) {
  process.once("message", async message => {
    try {
      const { reprendreDansProcessus } = await import("./postgresql.mjs");
      await reprendreDansProcessus(message.database, message.phase);
      // Arrêt volontaire sans fermer le registre, pour perdre sa file mémoire.
      process.exit(0);
    } catch {
      process.exit(1);
    }
  });
}
