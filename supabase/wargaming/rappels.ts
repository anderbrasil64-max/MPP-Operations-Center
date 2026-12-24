import type { Lire } from "./comptes.ts";
import { exiger, type Membre, type Objet } from "./contrats.ts";

// Une ancienne adresse Discord ne suffit jamais à autoriser des messages privés.
export const liaisonValidee = `select r.id from public.discord_link_requests r
 join public.joueurs j on j.id=r.joueur_id and j.discord_id=r.discord_id
 where r.joueur_id=$1 and r.statut='validee' and r.validated_at is not null
 and r.used_at is not null and r.discord_id ~ '^[0-9]{17,20}$'
 and exists(select from mpp_wg.decisions v where v.joueur=j.id and v.motif='validation' and v.decide<=r.created_at)
 order by r.validated_at desc,r.id limit 1`;

export async function mesRappels(q: Lire, m: Membre, b: Objet) {
  const [lien] = await q(liaisonValidee, [m.joueur]);
  const [pref] = await q(
    "select active,liaison,version from mpp_wg.preferences where joueur=$1 for update",
    [m.joueur],
  );
  if (b.action === "preferences") {
    return {
      etat: "ok",
      lie: !!lien,
      active: !!lien && pref?.liaison === lien.id && pref.active === true,
      revision: pref?.version ?? null,
    };
  }
  exiger(b.action === "modifierRappels" && typeof b.active === "boolean");
  exiger(lien && b.revision === (pref?.version ?? null), "conflit");
  await q(
    `insert into mpp_wg.preferences(joueur,liaison,active) values($1,$2,$3)
    on conflict(joueur) do update set liaison=excluded.liaison,active=excluded.active,
      version=gen_random_uuid(),modifie=clock_timestamp()`,
    [m.joueur, String(lien.id), b.active],
  );
  return { etat: "ok" };
}

export async function suivis(q: Lire, m: Membre) {
  await q("select mpp_wg.actualiser_suivis($1)", [m.joueur]);
  return await q(
    `select jour,dossier,ceil(extract(epoch from (fin-mpp_wg.heure_utile()))/60)::int as minutes
    from mpp_wg.suivis where joueur=$1 and fin>mpp_wg.heure_utile()`,
    [m.joueur],
  );
}

export async function reconfirmer(q: Lire, m: Membre, b: Objet) {
  const [suivi] = await q(
    `delete from mpp_wg.suivis s using public.presences p, public.dates_competition d
    where s.joueur=$1 and s.jour=$2 and s.dossier=$3 and s.fin>mpp_wg.heure_utile()
    and s.presence=p.id and p.joueur_id=s.joueur and p.date_competition_id=d.id and d.id=s.jour
    and p.statut in ('Présent','Remplaçant') and p.derniere_modification is not distinct from s.modification
    and mpp_wg.debut(d.date_competition,p.horaires_disponibles,d.horaires)>clock_timestamp()
    returning s.jour`,
    [m.joueur, Number(b.jour), String(b.dossier)],
  );
  exiger(suivi, "conflit");
  return { etat: "ok" };
}
