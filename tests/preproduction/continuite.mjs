// Pilotage local uniquement. Les opérations sensibles sont sérialisées sur
// la ligne privée du banc et n’acceptent aucun paramètre du navigateur.
const refus = status => Object.assign(new Error("Opération privée refusée."), { status });
const ligne = async (tx, sql, valeurs) => (await tx.query(sql, valeurs)).rows[0];

export async function inscrireBanc(tx, identites, etat) {
  const joueurs = etat.joueurs.map(({ jeu, bis, alias }) => ({ jeu, bis, alias }));
  await tx.query("insert into mpp_continuite.banc(proprietaire,facteur,secours,reserve_hors_ligne,guide,coupe,joueurs,repetition) " +
    "values($1,$2,$3,$4,$5,$6,$7::text::jsonb,$8)",
  [...identites.installation(), etat.guide, etat.coupe, JSON.stringify(joueurs), etat.repetition]);
}

// Seuls les pilotes Node choisissent entre ces deux sources privées.
const source = socle => socle ? "mpp_socle.continuite" : "mpp_continuite.banc";

async function verrouiller(tx, socle) {
  const h = await ligne(tx, "select pause from mpp_essai.horloge for share");
  if (h.pause) throw refus(409);
  if (!await ligne(tx, "select singleton from " + source(socle) + " for update")) throw refus(403);
}

export async function verifierConnexion(tx, verifier) {
  await verrouiller(tx);
  if (!await ligne(tx, "select singleton from mpp_continuite.banc " +
      "where etat='actif' and proprietaire=$1 and facteur=$2", verifier())) throw refus(403);
}

async function invalider(tx) {
  await tx.query("update mpp_essai.sessions set revoquee=true where technique and not revoquee");
  const actif = await ligne(tx, "update mpp_essai.administration set revision=revision+1 where active returning active");
  if (!actif) throw refus(403);
}

export function recuperation(executer, identites, socle = false) {
  async function perte(double) {
    const verifier = identites.preparerPerte(double);
    await executer(async tx => {
      await verrouiller(tx, socle);
      const decision = await ligne(tx, "update " + source(socle) + " " +
        "set etat=case when $3::boolean then 'double_perte' else 'perte' end " +
        "where proprietaire=$1 and facteur=$2 and (etat='actif' or (etat='perte' and $3)) " +
        "returning singleton", [...verifier(), double]);
      if (!decision) throw refus(403);
      await invalider(tx);
    });
  }

  async function terminer(confirmation) {
    await executer(async tx => {
      await verrouiller(tx, socle);
      const accord = await ligne(tx, "update " + source(socle) + " set etat='actif' " +
        "where etat='confirmation' and proprietaire=$1 and facteur=$2 and secours=$3 " +
        "and reserve_hors_ligne is not distinct from $4::bytea " +
        "and exists(select from mpp_essai.administration where active) returning singleton",
      confirmation.verifier());
      if (!accord) throw refus(403);
      // Si ce second COMMIT échoue, l’état SQL reste fermé. Les nouveaux
      // moyens chez le pilote permettent la même reprise avec preuves fraîches.
      confirmation.adopter();
    });
  }

  async function remplacer(double) {
    const tentative = identites.preparerRecuperation(double);
    await executer(async tx => {
      await verrouiller(tx, socle);
      // Consommer l’ancien secours et invalider les sessions dans une seule
      // transaction. Il n’existe aucun retour de confirmation vers perte.
      const decision = await ligne(tx, "update " + source(socle) + " set etat='confirmation'," +
        "facteur=$3,secours=$4,reserve_hors_ligne=$5 where proprietaire=$1 " +
        "and (reserve_hors_ligne is null)=($5::bytea is null) " +
        "and ((etat='perte' and not $6::boolean and secours=$2) " +
        "or (etat='double_perte' and $6 and reserve_hors_ligne=$2)) returning singleton",
      [...tentative.verifier(), double]);
      if (!decision) throw refus(403);
      await invalider(tx);
      tentative.deposer();
    });
    await terminer(tentative.confirmation);
  }

  return {
    signalerPerte: () => perte(false),
    signalerDoublePerte: () => perte(true),
    recupererProprietaire: () => remplacer(false),
    utiliserReserve: () => remplacer(true),
    reprendreRecuperation: () => terminer(identites.preparerReprise())
  };
}

// Une seule instance du serveur exploite cette base jetable. Au démarrage,
// écarter toutes les anciennes sessions, y compris si la liste des retraits
// en mémoire a disparu. Le serveur ne se met à écouter qu’après COMMIT.
export async function restaurerBanc(tx, leverPause, etat, candidat, identites, socle) {
  const h = await ligne(tx, "select pause from mpp_essai.horloge for update");
  if (h.pause && !leverPause) throw refus(409);
  const ancrage = socle
    ? await socle.restaurer(tx)
    : await ligne(tx, "select guide,coupe,joueurs,repetition from mpp_continuite.banc for update");
  if (!ancrage || ancrage.repetition !== etat.repetition) throw refus(403);
  if (h.pause) await tx.query("select mpp_essai.avancer(instant,false) from mpp_essai.horloge");
  await tx.query("update mpp_essai.sessions set revoquee=true where not revoquee");
  await tx.query("update mpp_essai.preuves set expire_a=clock_timestamp() " +
    "where utilisee_a is null and expire_a>clock_timestamp()");

  etat.guide = ancrage.guide;
  etat.coupe = ancrage.coupe;
  if (!etat.repetition) etat.noms.set(etat.guide, "Guide");
  etat.joueurs = candidat(ancrage.joueurs);
  for (const joueur of etat.joueurs) {
    // Seules les références fictives et le profil reviennent. Aucun droit
    // n’est restauré avant une nouvelle confirmation du principal courant.
    const { rows } = await tx.query("select sujet,profil,grade_wot from mpp_essai.jeux where sujet in ($1,$2)",
      [joueur.jeu, joueur.bis]);
    for (const jeu of rows) {
      if (joueur.profil && joueur.profil !== jeu.profil) throw refus(403);
      joueur.profil = jeu.profil;
      if (jeu.sujet === joueur.jeu) joueur.rang = jeu.grade_wot;
      else joueur.rangBis = jeu.grade_wot;
    }
  }
  // La répétition oblige aussi les officiers à se reconnecter personnellement.
  if (etat.repetition) return null;
  identites.joueur("reconnexion", etat.guide);
  const chef = await ligne(tx, "select j.profil from mpp_essai.jeux j join mpp_essai.effectif e " +
    "on e.id=j.profil where j.sujet=$1 and j.principal and j.dans_clan and e.grade=3", [etat.guide]);
  if (!chef) throw refus(403);
  return chef.profil;
}
