// Pilote privé sur la copie jetable. Les six identités de jeu sont fournies
// par le simulateur, jamais déduites d'un pseudo saisi ou du propriétaire.
import { randomUUID } from "node:crypto";
import { authentifier, creerDefi } from "./parcours.mjs";

const refuser = status => Object.assign(new Error("Accès privé indisponible."), { status });
const ligne = async (tx, sql) => (await tx.query(sql)).rows[0];

async function assurerCible(tx) {
  const etat = await ligne(tx, `select current_database() ~ '^mpp_comptes_[0-9]+_[a-f0-9]{10}$'
    and to_regnamespace('supabase_migrations') is null
    and not exists(select from pg_extension where extname in ('pg_cron','pg_net'))
    and not exists(select from mpp_continuite.banc)
    and (select count(*)=5 and bool_and(command='select 1') from cron.job)
    and exists(select from mpp_maintenance.etat where not manuelle and operation is null) as ok`);
  if (!etat?.ok) throw refuser(409);
  await tx.query("select mpp_maintenance.integrite()");
  if (!await ligne(tx, "select singleton from mpp_socle.continuite for update")) throw refuser(403);
  await tx.query("delete from mpp_socle.defis where consomme_par is null");
}

export function pilotePrive() {
  const joueurs = Array.from({ length: 6 }, () => Object.freeze({
    jeu: randomUUID(), bis: randomUUID(), alias: randomUUID()
  }));
  return Object.freeze({
    async initialiser(tx) {
      await assurerCible(tx);
      if (await ligne(tx, "select 1 where exists(select from mpp_essai.profils) " +
          "or exists(select from mpp_essai.competitions) or exists(select from mpp_essai.jeux)")) {
        throw refuser(409);
      }
      // Le redémarrage ne reprend jamais la session de premier accès.
      await tx.query("update mpp_essai.sessions set revoquee=true where not revoquee");
      // Même heure de départ que la répétition de référence.
      await tx.query("update mpp_essai.horloge set instant=default,utile=default where not pause");
      await tx.query("select mpp_essai.avancer(instant+interval '2 hours') from mpp_essai.horloge");
      return joueurs;
    },

    async restaurer(tx) {
      await assurerCible(tx);
      const sujets = new Set(joueurs.flatMap(j => [j.jeu, j.bis]));
      const { rows } = await tx.query("select sujet from mpp_essai.jeux");
      if (rows.some(j => !sujets.has(j.sujet))) throw refuser(403);
      const { rows: coupes } = await tx.query("select id from mpp_essai.competitions");
      if (coupes.length > 1) throw refuser(409);
      return { repetition: true, guide: null, coupe: coupes[0]?.id ?? null, joueurs };
    },

    async connecter(tx, verifier) {
      const h = await ligne(tx, "select pause from mpp_essai.horloge for share");
      if (!h || h.pause) throw refuser(409);
      if (!await ligne(tx, "select singleton from mpp_socle.continuite where etat='actif' for update")) {
        throw refuser(403);
      }
      try {
        return await authentifier(tx, await creerDefi(tx), verifier);
      } catch (e) {
        if (e.code === "42501") throw refuser(403);
        if (e.code === "PT503") throw refuser(409);
        throw e;
      }
    }
  });
}
