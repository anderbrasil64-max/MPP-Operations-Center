// Répétition exclusivement en mémoire. Aucun exécutable, RPC ou secret de production.
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";

function exiger(ok) {
  if (!ok) throw new Error("Désignation impossible");
}

async function contexte(base) {
  const { rows: [r] } = await base.query(
    "select current_database() ~ '^mpp_maintenance_[0-9]+_[0-9a-f]{10}$' " +
    "and current_user='postgres' and session_user=current_user as jetable"
  );
  exiger(r.jetable);
  const { rows: [etat] } = await base.query("select mpp_wg.disponible() as ouvert");
  exiger(etat.ouvert);
}

async function candidat(base, clan) {
  // Seul le parcours de liaison crée un dossier en attente. L'ancienne
  // fiche, si elle existe, a déjà dû présenter son propre code à ce stade.
  const { rows } = await base.query(`
    select l.joueur,l.compte,l.dossier,l.revision,j.pseudo,j.auth_version,
           p.cree::text as retour,encode(p.empreinte,'hex') as preuve,
           floor(extract(epoch from p.cree)*1000)::bigint as instant
      from mpp_wg.liens l join public.joueurs j on j.id=l.joueur
      join lateral (
        select * from mpp_wg.preuves where compte=l.compte order by cree desc limit 1
      ) p on true
     where l.clan=$1 and l.etat='attente' and l.wot=1 and l.grade=11
       and j.statut='Inactif' and j.roles='Réserviste'
       and p.clan=l.clan and p.rang=1 and p.utilise and lower(p.pseudo)=lower(btrim(j.pseudo))
       and (p.revision=l.revision or (p.revision=0 and l.revision=1))
       and p.cree between clock_timestamp()-interval '5 minutes' and clock_timestamp()
       and (select count(*) from mpp_wg.liens where clan=$1 and etat='attente' and wot=1)=1
       and not exists(select from mpp_wg.liens where etat='actif')
       and not exists(select from mpp_wg.decisions where motif='validation')
  `, [clan]);
  exiger(rows.length === 1);
  return rows[0];
}

export async function preparerPremierCommandant({ db, clan, consulter, exclure, maintenant = Date.now }) {
  // Refuser aussi une instance PGlite persistante ou un adaptateur réseau.
  exiger(db instanceof PGlite && !db.dataDir && Number.isSafeInteger(clan) && clan > 0);
  await contexte(db);
  const cible = await candidat(db, clan);
  if (exclure !== undefined) exiger(Number.isSafeInteger(exclure) && exclure > 0 && Number(cible.joueur) !== exclure);

  async function verifierGrade() {
    const r = await consulter(Number(cible.compte), "validation");
    const age = r && maintenant() - r.date;
    exiger(r && !("absent" in r) && r.clan === clan && r.rang === 1 &&
      Number.isSafeInteger(r.date) && age >= 0 && age < 30000);
    return r.date;
  }

  await verifierGrade();
  const reference = randomUUID();
  const debut = maintenant();
  const fin = Math.min(debut + 120000, Number(cible.instant) + 300000);
  const valable = () => maintenant() >= debut && maintenant() < fin;
  exiger(valable());
  let utilise = false;
  return Object.freeze({
    pseudo: cible.pseudo, grade: "Commandant", reference, fin,
    async confirmer(accordSepare, verifierTitulaire) {
      exiger(!utilise);
      utilise = true;
      exiger(accordSepare?.accord === true && accordSepare.reference === reference && valable());
      const date = await verifierGrade();
      return db.transaction(async (tx) => {
        await contexte(tx);
        const lire = async (texte, valeurs) => (await tx.query(texte, valeurs)).rows;
        if (verifierTitulaire) await verifierTitulaire(lire);
        await tx.query("select pg_advisory_xact_lock(hashtextextended('mpp-wg-premier',0))");
        await tx.query("select app_private.verrou_auth_joueur($1)", [cible.joueur]);
        await tx.query("select 1 from mpp_wg.liens l join public.joueurs j on j.id=l.joueur " +
          "where l.joueur=$1 for update of l,j", [cible.joueur]);
        const relu = await candidat(tx, clan);
        exiger(Object.keys(cible).every((k) => cible[k] === relu[k]) && valable());
        const { rows: [controle] } = await tx.query(
          "select mpp_wg.observer($1,$2,1,$3,$4) as etat", [cible.compte, clan, cible.revision, date]
        );
        exiger(controle.etat === "attente");
        await tx.query("select mpp_wg.invalider($1,'decision_officier')", [cible.joueur]);
        const fiche = await tx.query(
          "update public.joueurs set statut='Actif',roles=mpp_wg.role_site(1) " +
          "where id=$1 and statut='Inactif' and roles='Réserviste' returning id", [cible.joueur]
        );
        const lien = await tx.query(
          "update mpp_wg.liens set etat='actif',grade=1,dossier=gen_random_uuid(),revision=revision+1 " +
          "where joueur=$1 and dossier=$2 and revision=$3 and etat='attente' and wot=1 " +
          "and grade=11 and mpp_wg.disponible() returning joueur",
          [cible.joueur, cible.dossier, cible.revision]
        );
        exiger(fiche.rows.length === 1 && lien.rows.length === 1 && valable());
        await tx.query("insert into mpp_wg.decisions(dossier,joueur,officier,motif,avant,apres) " +
          "values($1,$2,null,'validation',11,1)", [cible.dossier, cible.joueur]);
        if (verifierTitulaire) await verifierTitulaire(lire);
        exiger(valable());
        return "simulation_validée";
      });
    }
  });
}
