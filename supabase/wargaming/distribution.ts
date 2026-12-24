import type { Lire } from "./comptes.ts";
import { liaisonValidee } from "./rappels.ts";

// Tout message est identifié par joueur et échéance. Un changement de consentement
// ne doit jamais provoquer un second envoi du même rappel.
const eligibles = `with candidats as (
 select l.joueur,l.compte,l.grade,l.revision,j.discord_id,p.version,e.evenement,e.genre
 from mpp_wg.liens l join public.joueurs j on j.id=l.joueur
 join mpp_wg.preferences p on p.joueur=l.joueur and p.active
 join lateral (${liaisonValidee.replace("$1", "l.joueur")}) v on v.id=p.liaison
 cross join lateral (
   select distinct 'confirmation-'||s.dossier::text evenement,'confirmation' genre
   from mpp_wg.suivis s where s.joueur=l.joueur and s.fin>mpp_wg.heure_utile()
   union all
   select 'jour-'||d.id||'-'||t.genre,t.genre
   from public.presences r join public.dates_competition d on d.id=r.date_competition_id
   join public.competitions c on c.id=d.competition_id
   cross join (values('h12',interval '12 hours'),('h2',interval '2 hours')) t(genre,delai)
   cross join lateral(select mpp_wg.debut(d.date_competition,r.horaires_disponibles,d.horaires) debut) k
   where r.joueur_id=l.joueur and r.statut in ('Présent','Remplaçant')
     and c.statut in ('Ouverte','Fermée') and app_private.competition_autorisee(j.roles,c.roles_autorises)
     and k.debut>statement_timestamp()+t.delai-interval '15 minutes' and k.debut<=statement_timestamp()+t.delai
     and not exists(select from mpp_wg.suivis s where s.joueur=l.joueur and s.jour=d.id)
 ) e
 where l.clan=$1 and l.etat='actif' and l.grade<11 and j.statut='Actif'
 and j.roles=mpp_wg.role_site(l.grade) and mpp_wg.disponible()
)`;

export type Sortie = "envoye" | "incertain" | "refuse" | "reessai";
type Config = {
  q: Lire;
  clan: number;
  verifier: (compte: number, grade: number) => Promise<boolean>;
  canal: (discord: string) => Promise<string | null>;
  transmettre: (canal: string, genre: string, essai: string) => Promise<Sortie>;
};
export async function distribuer(
  { q, clan, verifier, canal, transmettre }: Config,
) {
  const [dispo] = await q("select mpp_wg.disponible() as ouvert", []);
  if (!dispo?.ouvert) return { etat: "maintenance", envoyes: 0 };
  await q("select mpp_wg.actualiser_suivis()", []);
  // Une perte de réponse après réservation impose une revue humaine.
  await q(
    "update mpp_wg.remises set etat='incertain' where etat='reserve' and modifie<clock_timestamp()-interval '2 minutes'",
    [],
  );
  const offres = await q(
    eligibles +
      ` select c.* from candidats c left join mpp_wg.remises r using(joueur,evenement)
    where r.joueur is null or (r.etat='reessai' and r.tentatives<4 and r.version=c.version
      and r.modifie<=statement_timestamp()-interval '1 minute')
    order by c.evenement,c.joueur limit 12`,
    [clan],
  );
  let envoyes = 0;
  const depart = Date.now();
  for (const c of offres) {
    if (Date.now() - depart > 27000) break;
    const joueur = Number(c.joueur),
      evenement = String(c.evenement),
      version = String(c.version),
      revision = Number(c.revision);
    const date = Date.now();
    if (!await verifier(Number(c.compte), Number(c.grade))) continue;
    const destinataire = String(c.discord_id);
    const param = [clan, joueur, evenement, version, revision, destinataire];
    const condition =
      " where joueur=$2 and evenement=$3 and version=$4 and revision=$5 and discord_id=$6";
    if (
      !(await q(eligibles + " select 1 from candidats" + condition, param))
        .length
    ) continue;
    const cible = await canal(destinataire);
    if (!cible || Date.now() - date >= 25000) continue;
    const [lot] = await q(
      eligibles + ` insert into mpp_wg.remises(joueur,evenement,version,etat)
      select joueur,evenement,version,'reserve' from candidats` + condition + `
      on conflict(joueur,evenement) do update set etat='reserve',essai=gen_random_uuid(),
      modifie=clock_timestamp(),tentatives=mpp_wg.remises.tentatives+1
      where mpp_wg.remises.etat='reessai' and mpp_wg.remises.tentatives<4
      and mpp_wg.remises.modifie<=statement_timestamp()-interval '1 minute'
      and mpp_wg.remises.version=excluded.version returning essai`,
      param,
    );
    if (!lot) continue;
    const essai = String(lot.essai);
    let etat: Sortie | "annule" = "annule";
    if (
      (await q(eligibles + " select 1 from candidats" + condition, param))
        .length && Date.now() - date < 30000
    ) {
      try {
        etat = await transmettre(cible, String(c.genre), essai);
      } catch {
        etat = "incertain";
      }
    }
    const maj = await q(
      "update mpp_wg.remises set etat=$2,modifie=clock_timestamp() where essai=$1 and etat='reserve' returning etat",
      [essai, etat],
    );
    if (maj.length !== 1) throw Error("Vérifier la remise");
    if (etat === "envoye") envoyes++;
  }
  return { etat: "ok", envoyes };
}
