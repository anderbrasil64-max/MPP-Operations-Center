import type { Lire } from "./comptes.ts";
import { exiger, type Membre, type Objet } from "./contrats.ts";

// Aucun compte de direction, candidat, ancien joueur ou identifiant externe.
const effectif = `from mpp_wg.liens l join public.joueurs j on j.id=l.joueur
 where l.clan=$1 and l.etat='actif' and j.roles=mpp_wg.role_site(l.grade)`;
const jouables = `not app_private.role_present(c.roles_autorises,'SuperAdmin')`;

export async function pilotage(
  q: Lire,
  m: Membre,
  action: string,
): Promise<Objet> {
  exiger(m.grade >= 1 && m.grade <= 4, "interdit");
  if (action === "tableau") {
    const [joueurs] = await q(
      `select count(*)::int as total,
        count(*) filter(where j.statut='Actif')::int as actifs,
        count(*) filter(where j.statut='Inactif')::int as inactifs,
        count(*) filter(where j.statut='Suspendu')::int as suspendus,
        count(*) filter(where j.derniere_connexion >= now()-interval '7 days')::int as semaine,
        count(*) filter(where j.derniere_connexion >= now()-interval '30 days')::int as mois,
        count(*) filter(where j.derniere_connexion < now()-interval '30 days')::int as anciens,
        count(*) filter(where j.derniere_connexion is null)::int as jamais ${effectif}`,
      [m.clan],
    );
    const [competitions] = await q(
      `select count(*) filter(where statut='Ouverte')::int as ouvertes,
        count(*) filter(where statut='Brouillon')::int as brouillons,
        count(*) filter(where statut='Fermée')::int as fermees,
        count(*) filter(where statut='Archivée')::int as archivees
        from public.competitions c where ${jouables}`,
      [],
    );
    return { etat: "ok", joueurs, competitions };
  }
  if (action === "effectif") {
    const membres = await q(
      `select j.pseudo,l.grade,j.statut,j.derniere_connexion as connexion
         ${effectif} order by lower(j.pseudo),j.id`,
      [m.clan],
    );
    return { etat: "ok", membres };
  }
  if (action === "journal") {
    // Seules les actions de jeu des membres du clan sont affichées.
    // Les détails sont reconstruits à partir d'une compétition encore visible.
    const lignes = await q(
      `select a.date_heure as date, j.pseudo, a.action, left(a.details,160) as details
        from public.journal_activite a join public.joueurs j on j.pseudo=a.utilisateur
        join mpp_wg.liens l on l.joueur=j.id
        where l.clan=$1 and l.etat='actif' and j.roles=mpp_wg.role_site(l.grade)
          and a.action in ('Compétition créée','Compétition modifiée','Date ajoutée',
                           'Date retirée','Présence mise à jour')
          and exists(select from public.competitions c where ${jouables}
            and (a.details=c.nom or (a.action='Présence mise à jour'
              and left(a.details,length(c.nom)+3)=c.nom||' · '
              and substring(a.details from length(c.nom)+4) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')))
        order by a.date_heure desc,a.id desc limit 200`,
      [m.clan],
    );
    return { etat: "ok", lignes };
  }
  exiger(action === "aujourdhui", "interdit");
  // Les feuilles sont lues en une requête, même en cas de compétitions simultanées.
  const lignes = await q(
    `with eligibles as (select j.id,j.pseudo,j.roles ${effectif}
      and l.grade<11 and j.statut='Actif')
     select d.id as jour,c.nom,d.date_competition::text as date,d.horaires,
       j.pseudo,coalesce(p.statut,'Non renseigné') as statut,coalesce(p.horaires_disponibles,'') as dispos
     from public.dates_competition d join public.competitions c on c.id=d.competition_id
     left join eligibles j on app_private.competition_autorisee(j.roles,c.roles_autorises)
     left join public.presences p on p.date_competition_id=d.id and p.joueur_id=j.id
     where d.date_competition=(clock_timestamp() at time zone 'Europe/Paris')::date
       and c.statut in ('Ouverte','Fermée') and ${jouables}
     order by d.horaires,c.nom,d.id,lower(j.pseudo),j.id`,
    [m.clan],
  );
  const jours = new Map<number, { membres: Objet[] } & Objet>();
  for (const l of lignes) {
    const jour = Number(l.jour);
    if (!jours.has(jour)) {
      jours.set(jour, {
        jour,
        nom: l.nom,
        date: l.date,
        horaires: l.horaires,
        membres: [],
      });
    }
    if (l.pseudo) {
      jours.get(jour)!.membres.push({
        pseudo: l.pseudo,
        statut: l.statut,
        horaires: l.dispos,
      });
    }
  }
  return { etat: "ok", jours: [...jours.values()] };
}
