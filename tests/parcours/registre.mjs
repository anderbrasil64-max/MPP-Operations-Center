// Démonstration Node uniquement. Acteurs fictifs, aucune connexion
// sortante. Toutes les décisions sont exécutées par les fonctions SQL du lot.
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { grades } from "./service.mjs";

export async function baseJetableVide() {
  const database = "mpp_comptes_1_" + randomBytes(5).toString("hex");
  // La première instance sert exclusivement à initialiser une base nommée.
  const source = await PGlite.create();
  let loadDataDir;
  try {
    await source.exec("create database " + database);
    loadDataDir = await source.dumpDataDir("none");
  } finally {
    await source.close();
  }
  return PGlite.create({ database, loadDataDir, extensions: { pgcrypto } });
}

export async function baseJetable() {
  const db = await baseJetableVide();
  try {
    const modeles = ["01_comptes", "04_principal", "06_reprise", "08_competitions", "10_reglages"];
    const fichiers = await Promise.all(modeles.map(nom =>
      readFile("supabase/tests/refonte/" + nom + ".sql", "utf8")));
    // Jeu de données minimal pour l'interface. Le runner natif vérifie
    // séparément les mêmes fichiers après la reconstruction de la phase 06.
    await db.exec("create role anon; create role authenticated; create role service_role;" +
      "create schema extensions; create extension pgcrypto schema extensions;" +
      "create schema app_private; create table app_private.release_state as " +
      "select 'alpha_0_13_0'::text release_name,6 as phase;" +
      "create table public.joueurs as select 'Fixture Player'::text pseudo;");
    for (const sql of fichiers) await db.exec(sql.replace(/^\\set ON_ERROR_STOP on\r?$/m, ""));
    return db;
  } catch {
    await db.close();
    throw new Error("Initialisation du modèle jetable impossible.");
  }
}

async function ligne(tx, requete, ...valeurs) {
  return (await tx.query(requete, valeurs)).rows[0];
}

// Simulation de l'émetteur de preuves, réservée au processus Node.
async function attester(tx, nature, sujet, rang, profil = null) {
  return (await ligne(tx, "insert into mpp_essai.preuves(nature,sujet,grade_wot,profil) " +
    "values($1,$2,$3,$4) returning id", nature, sujet, rang, profil)).id;
}

async function ouvrir(tx, profil) {
  const cle = randomBytes(32);
  const compte = await ligne(tx, "insert into mpp_essai.sessions(empreinte,profil,technique,revision,expire_a) " +
    "select sha256($1::bytea),$2::uuid,$2::uuid is null,revision,clock_timestamp()+interval '1 hour' from (" +
    "select revision from mpp_essai.profils where id=$2 and etat='actif' union all " +
    "select revision from mpp_essai.administration where $2 is null and active) s returning true as ok", cle, profil);
  if (!compte) throw rejet(403);
  return cle;
}

async function inscrire(tx, preuve) {
  const { demande } = await ligne(tx, "select mpp_essai.inscrire($1) demande", preuve);
  const { profil } = await ligne(tx, "select profil from mpp_essai.demandes where id=$1", demande);
  return { demande, profil };
}

const rejet = status => Object.assign(new Error("Action refusée"), { status });

function verifierChamps(message, champs = "") {
  const attendus = ["action", ...champs.split(" ").filter(Boolean)].sort();
  const noms = Object.keys(message).sort();
  if (noms.length !== attendus.length || noms.some((nom, i) => nom !== attendus[i])) throw rejet(400);
}

function erreur(e) {
  const code = e.code;
  const conseil = {
    P7203: "Un créneau est déjà occupé. Vérifie le planning du nouveau principal avant de continuer.",
    P7301: "Un seul compte est autorisé pour cette période. Modifie les autres créneaux avant de changer de compte.",
    P7302: "La compétition ou ton choix a changé. Actualise les inscriptions.",
    P7303: "Reconfirme tes présences avant de modifier ce créneau.",
    P7304: "Tu as déjà un autre engagement à cette heure."
  }[code];
  if (conseil) return { status: 409, body: { erreur: conseil } };
  const status = e.status || (code === "42501" ? 403 : code === "P7101" ? 401 :
    code === "22023" ? 400 : /^P7/.test(code) ? 409 : 500);
  const texte = new Map([
    [400, "Informations invalides."], [401, "Session terminée. Actualise pour te reconnecter."],
    [403, "Action interdite."], [409, "La demande a changé. Actualise la page."],
    [500, "Simulation indisponible. Actualise la page."]
  ]);
  return { status, body: { erreur: texte.get(status) } };
}

async function compte(tx, profil) {
  return ligne(tx, "select p.etat,p.grade,p.revision::integer as version,j.grade_wot as wot,j.dans_clan,j.sujet," +
    "e.grade as effectif,e.strateur,e.discord_lie from mpp_essai.profils p " +
    "join mpp_essai.jeux j on j.profil=p.id and j.principal " +
    "left join mpp_essai.effectif e on e.id=p.id where p.id=$1", profil);
}

async function cycle(tx, profil) {
  return ligne(tx, "select c.id,c.ancien,c.tentative,c.phase,c.candidat, " +
    "ceil(extract(epoch from coalesce(c.reste,c.echeance-h.utile))/60)::int as minutes,x.motif " +
    "from mpp_essai.cycles c cross join mpp_essai.horloge h " +
    "left join mpp_essai.examens x on x.cycle=c.id and x.tentative=c.tentative " +
    "where c.profil=$1 order by case when c.phase in ('remplacement','examen','recours') then 0 " +
    "when mpp_essai.cible_confirmation(c.id) is not null then 1 else 2 end, " +
    "case when mpp_essai.cible_confirmation(c.id) is not null then c.echeance end,c.ordre desc limit 1", profil);
}

const nomJeu = (etat, sujet) => sujet === etat.bis ? "Sommet" : "Alpin";
const autreJeu = (etat, p) => p.sujet === etat.bis ? etat.jeu : etat.bis;
const aliasJeu = (etat, id) => id === etat.guide ? "Guide" : nomJeu(etat, id);

// Les index sont propres au calendrier fixe de cette démonstration.
// Les identifiants SQL et la session restent du côté du simulateur.
async function calendrier(tx, etat) {
  return (await tx.query("select debut,debut>instant as futur from mpp_essai.creneaux " +
    "cross join mpp_essai.horloge where competition=$1 order by debut", [etat.coupe])).rows;
}

async function competition(tx, etat, cle) {
  const { profil } = await ligne(tx, "select profil from mpp_essai.identifier($1)", cle);
  const { droits } = await ligne(tx, "select mpp_essai.droits($1) droits", cle);
  if (!droits.competitions && !droits.presence_personnelle) return undefined;
  const evenement = await ligne(tx, "select nom,revision,ouverte,discord,portee from mpp_essai.competitions where id=$1", etat.coupe);
  const { rows: jeux } = await tx.query("select sujet,principal from mpp_essai.jeux " +
    "where profil=$1 and dans_clan order by principal desc", [profil]);
  const { rows: choix } = await tx.query("select d.jeu,d.debut from mpp_essai.disponibilites d " +
    "join mpp_essai.jeux j on j.sujet=d.jeu where d.competition=$1 and j.profil=$2 and d.etat<>'annulee'", [etat.coupe, profil]);
  const liste = droits.presences_generales ? (await tx.query("select * from mpp_essai.feuille($1,$2)", [cle, etat.coupe])).rows : [];
  const dates = await calendrier(tx, etat);
  const c = profil && await cycle(tx, profil);
  const places = dates.map(({ debut, futur }) => {
    const memeDate = d => d.debut.getTime() === debut.getTime();
    const id = choix.find(memeDate)?.jeu;
    const place = { debut, futur, choix: id ? aliasJeu(etat, id) : null };
    if (droits.presences_generales) place.presents = liste.filter(memeDate).map(p => ({
      nom: aliasJeu(etat, p.jeu), manque: p.discord_manquant, confirmer: p.a_confirmer
    }));
    return place;
  });
  return { ...evenement, gestion: droits.competitions, places, bloquee: c?.phase === "confirmation",
    comptes: jeux.map(j => ({ nom: aliasJeu(etat, j.sujet), principal: j.principal })) };
}

async function modifierCompetition(tx, etat, cle, m) {
  if (!cle) throw rejet(403);
  if (!Number.isSafeInteger(m.revision) || m.revision < 1 || m.revision > 2147483647) throw rejet(400);
  if (m.action === "regles") {
    verifierChamps(m, "revision ouverte discord portee");
    if (typeof m.ouverte !== "boolean" || typeof m.discord !== "boolean" ||
        !["competition", "journee", "creneau"].includes(m.portee)) throw rejet(400);
    await ligne(tx, "select mpp_essai.regler_competition($1,$2,$3,$4,$5,$6)",
      cle, etat.coupe, m.revision, m.ouverte, m.discord, m.portee);
    return;
  }
  verifierChamps(m, "revision index ancien choix");
  const slot = Number.isSafeInteger(m.index) && (await calendrier(tx, etat))[m.index];
  if (!slot) throw rejet(400);
  function sujet(nom) {
    if (nom === null) return null;
    if (nom === "Guide") return etat.guide;
    if (nom === "Alpin") return etat.jeu;
    if (nom === "Sommet") return etat.bis;
    throw rejet(400);
  }
  await ligne(tx, "select mpp_essai.repondre($1,$2,$3,$4,$5,$6)", cle, etat.coupe, m.revision,
    slot.debut, sujet(m.ancien), sujet(m.choix));
}
async function dernierRetour(tx, profil) {
  return ligne(tx, "select etat,motif from mpp_essai.retours where profil=$1 order by ordre desc limit 1", profil);
}

async function vueJoueur(tx, etat, pause) {
  const p = etat.profil ? await compte(tx, etat.profil) : null;
  if (p?.etat === "suspendu") {
    return { pause, suspension: true, retour: await dernierRetour(tx, etat.profil) };
  }
  if (p && !["actif", "attente", "refuse"].includes(p.etat)) throw rejet(403);
  const actif = p?.etat === "actif";
  const dernier = async nature => {
    const demande = await ligne(tx, "select etat,motif from mpp_essai.demandes " +
      "where profil=$1 and nature=$2 order by creee_a desc limit 1", etat.profil, nature);
    // Après suspension, exiger une nouvelle preuve sans réafficher un ancien refus.
    return demande?.etat === "annulee" ? undefined : demande;
  };
  if (!actif) {
    return { pause, grades, joueur: { pseudo: "Alpin", wot: etat.rang, grade: 11,
      compte: etat.preuve ? "preuve" : p?.etat === "refuse" ? "refus" : p?.etat || "nouveau",
      motif: (await dernier("compte"))?.motif } };
  }
  if (!etat.cle) return { pause, reconnexion: true };
  const { droits } = await ligne(tx, "select mpp_essai.droits($1) droits", etat.cle);
  const discord = await dernier("discord");
  const secondaire = await dernier("secondaire");
  const c = await cycle(tx, etat.profil);
  const secondaireValide = Boolean(await ligne(tx, "select 1 from mpp_essai.jeux where profil=$1 " +
    "and sujet=$2 and not principal and dans_clan", etat.profil, autreJeu(etat, p)));
  const joueur = { compte: "valide", pseudo: nomJeu(etat, p.sujet),
    wot: p.wot, grade: p.effectif, strateur: p.strateur,
    discord: p.discord_lie ? "valide" : etat.discord ? "preuve" :
      discord?.etat === "refusee" ? "refus" : discord?.etat || "nouveau", motif: discord?.motif };
  if (joueur.discord !== "nouveau") joueur.alias = "alpin.test";
  const vue = { pause, grades, joueur, competition: await competition(tx, etat, etat.cle) };
  if (!c) {
    if (droits.secondaire) vue.secondaire = { statut: secondaire?.etat || "nouveau", motif: secondaire?.motif };
    return vue;
  }
  const { rows } = await tx.query("select d.debut,d.etat,exists(select from mpp_essai.disponibilites b " +
    "where b.jeu=$2 and b.debut=d.debut and b.etat<>'annulee' and b.competition is not distinct from d.competition " +
    "and d.jeu<>b.jeu and d.etat<>'annulee') as doublon from mpp_essai.disponibilites d " +
    "where d.cycle=$1 and d.debut>(select instant from mpp_essai.horloge) order by d.debut", [c.id, p.sujet]);
  const { rows: messages } = await tx.query("select phase,seuil,texte,emission from mpp_essai.mp_simules " +
    "where cycle=$1 order by emission desc,phase", [c.id]);
  const retour = await dernierRetour(tx, etat.profil);
  const { restants } = await ligne(tx, "select count(*)::int as restants from mpp_essai.cycles " +
    "where profil=$1 and phase='confirmation'", etat.profil);
  // Référence locale liée à la révision du titulaire. Un double clic sur un
  // dossier ne doit jamais confirmer la demande suivante à sa place.
  let dossier = etat.references.findIndex(r => r.nature === "choix" && r.id === c.id && r.version === p.version);
  if (dossier < 0) dossier = etat.references.push({ nature: "choix", id: c.id, version: p.version }) - 1;
  vue.changement = { phase: c.phase, minutes: c.minutes, tentative: c.tentative,
    dossier: dossier + 1, restants,
    ancien: nomJeu(etat, c.ancien), cible: nomJeu(etat, autreJeu(etat, p)), retour,
    motif: c.motif, secondaireValide, autorise: droits.presence_personnelle, creneaux: rows, messages };
  return vue;
}

async function vueOfficier(tx, etat, pause, cle) {
  const { grade, profil, technique } = await ligne(tx, "select * from mpp_essai.identifier($1)", cle);
  if (!technique && (!profil || grade > 3 || profil === etat.profil)) throw rejet(403);
  const { membres, presences, lies } = await ligne(tx, "select * from mpp_essai.statistiques");
  const dossiers = [];
  const gestion = {};
  if (technique) {
    gestion.delais = await ligne(tx, "select version_regles,heures_confirmation,heures_remplacement,jours_conservation," +
      "geler,silence,rappels from mpp_essai.horloge");
  }
  if (etat.profil) {
    const p = await compte(tx, etat.profil);
    if (p.etat === "actif" && p.dans_clan && (technique ||
        (grade < p.wot && grade < p.effectif && p.wot < p.effectif))) {
      gestion.membre = { pseudo: nomJeu(etat, p.sujet), version: p.version, wot: p.wot, effectif: p.effectif };
    }
    if (technique && p.etat === "suspendu") {
      const suivi = await ligne(tx, "select reexaminer_le,a_revoir from mpp_essai.conservation($1) where profil=$2",
        cle, etat.profil);
      gestion.suivi = { ...suivi, pseudo: nomJeu(etat, p.sujet) };
    }
    const { rows } = await tx.query("select d.id,d.nature,pr.grade_wot from mpp_essai.demandes d " +
      "join mpp_essai.preuves pr on pr.id=d.preuve where d.profil=$1 and d.etat='attente'", [etat.profil]);
    const c = await cycle(tx, etat.profil);
    const demandeRetour = await ligne(tx, "select r.id,'retour' as nature,pr.sujet,pr.grade_wot " +
      "from mpp_essai.retours r join mpp_essai.preuves pr on pr.id=r.preuve " +
      "where r.profil=$1 and r.etat='attente'", etat.profil);
    if (demandeRetour) rows.push(demandeRetour);
    if (c?.phase === "examen") {
      const bis = await ligne(tx, "select grade_wot from mpp_essai.jeux where sujet=$1 and profil=$2", c.candidat, etat.profil);
      rows.push({ id: c.id, tentative: c.tentative, nature: "principal", grade_wot: bis.grade_wot });
    }
    for (const d of rows) {
      if (!technique && grade >= Math.min(p.grade, p.wot, p.effectif ?? 11, d.grade_wot ?? 11)) continue;
      // Référence locale de l'écran. Les clés SQL restent dans le banc de tests.
      const id = etat.references.findIndex(r => r.nature === d.nature && r.id === d.id && r.tentative === d.tentative);
      const index = id < 0 ? etat.references.push(d) - 1 : id;
      const fiche = { id: index + 1, type: d.nature, pseudo: nomJeu(etat, p.sujet), wot: p.wot, grade: p.grade };
      if (d.nature === "discord") fiche.alias = "alpin.test";
      if (["secondaire", "principal", "retour"].includes(d.nature)) {
        fiche.heures = (await ligne(tx, "select heures_confirmation from mpp_essai.horloge")).heures_confirmation;
        fiche.candidat = nomJeu(etat, d.sujet ?? autreJeu(etat, p));
        fiche.reactivation = d.nature === "retour" && d.sujet === p.sujet;
        fiche.rangCandidat = d.grade_wot;
      }
      dossiers.push(fiche);
    }
  }
  return { pause, grades, revue: true, demandes: dossiers, stats: [membres, presences, lies], ...gestion,
    ...(technique ? { technique: true } : {}), competition: await competition(tx, etat, cle) };
}

async function actionJoueur(tx, etat, m) {
  if (["valider", "refuser"].includes(m.action)) throw rejet(403);
  const changement = ["proposer", "reconfirmer", "conserver"].includes(m.action);
  const champs = m.action === "proposer" ? "tentative" : "";
  verifierChamps(m, changement && "dossier" in m ? champs + " dossier" : champs);
  const p = etat.profil ? await compte(tx, etat.profil) : null;
  if (m.action === "retour") {
    if (!p || (p.etat !== "suspendu" && (!etat.cle || p.dans_clan))) throw rejet(403);
    if (p.etat !== "suspendu") await ligne(tx, "select mpp_essai.identifier($1)", etat.cle);
    // Deux preuves émises par le simulateur, aucune identité saisie dans la page.
    const cible = p.dans_clan ? p.sujet : autreJeu(etat, p);
    const titulaire = await attester(tx, "titulaire", p.sujet, p.wot, etat.profil);
    const rang = cible === p.sujet ? p.wot : cible === etat.bis ? 9 : etat.rang;
    const preuve = await attester(tx, "retour", cible, rang, etat.profil);
    await ligne(tx, "select mpp_essai.demander_retour($1,$2)", titulaire, preuve);
  } else if (m.action === "wot") {
    if (etat.preuve || (p && p.etat !== "refuse")) throw rejet(409);
    etat.preuve = await attester(tx, "compte", etat.jeu, etat.rang);
  } else if (m.action === "inscrire") {
    if (!etat.preuve) throw rejet(409);
    etat.profil = (await inscrire(tx, etat.preuve)).profil;
    etat.preuve = null;
  } else if (m.action === "reconnexion") {
    // Réauthentification fictive liée à ce seul onglet, après changement de révision.
    if (!p || p.etat !== "actif" || etat.cle) throw rejet(403);
    etat.cle = await ouvrir(tx, etat.profil);
  } else {
    if (!etat.cle) throw rejet(403);
    const { droits } = await ligne(tx, "select mpp_essai.droits($1) droits", etat.cle);
    if (m.action === "verifier") {
      if (!droits.demander_discord || p.discord_lie || etat.discord) throw rejet(403);
      if (await ligne(tx, "select 1 from mpp_essai.demandes where profil=$1 and nature='discord' and etat='attente'",
        etat.profil)) throw rejet(409);
      etat.discord = await attester(tx, "discord", etat.alias, null, etat.profil);
    } else if (m.action === "lier") {
      if (!etat.discord) throw rejet(409);
      await ligne(tx, "select mpp_essai.demander($1,$2)", etat.cle, etat.discord);
      etat.discord = null;
    } else if (m.action === "secondaire") {
      if (!droits.secondaire) throw rejet(403);
      const preuve = await attester(tx, "secondaire", etat.bis, 9, etat.profil);
      await ligne(tx, "select mpp_essai.demander($1,$2)", etat.cle, preuve);
    } else if (changement) {
      const c = await cycle(tx, etat.profil);
      if (!c) throw rejet(409);
      if (m.action === "proposer" && !await ligne(tx, "select 1 from mpp_essai.jeux where sujet=$1 " +
        "and profil=$2 and not principal and dans_clan", autreJeu(etat, p), etat.profil)) throw rejet(403);
      const ref = Number.isSafeInteger(m.dossier) && etat.references[m.dossier - 1];
      if (!ref || ref.nature !== "choix" || ref.id !== c.id || ref.version !== p.version) throw rejet(409);
      if (m.action === "proposer") {
        if (!Number.isSafeInteger(m.tentative) || m.tentative !== c.tentative) throw rejet(409);
        await ligne(tx, "select mpp_essai.proposer($1,$2,$3,$4)", etat.cle, c.id, autreJeu(etat, p), m.tentative);
      } else {
        await ligne(tx, "select mpp_essai.reconfirmer($1,$2,$3)", etat.cle, c.id, m.action === "conserver");
      }
    } else throw rejet(403);
  }
}

async function actionOfficier(tx, etat, m, cle) {
  if (m.action === "delais") {
    verifierChamps(m, "version changement confirmation conservation geler silence rappels");
    if (![m.version, m.changement, m.confirmation, m.conservation].every(v => Number.isSafeInteger(v) && v > 0 && v <= 2147483647)
      || typeof m.geler !== "boolean" || typeof m.silence !== "boolean" || !Array.isArray(m.rappels)
      || m.rappels.length > 4 || m.rappels.some(v => ![24, 4, 12, 2].includes(v))) throw rejet(400);
    await ligne(tx, "select mpp_essai.regler_delais($1,$2,$3,$4,$5,$6,$7,$8)",
      cle, m.version, m.changement, m.confirmation, m.conservation, m.geler, m.silence, m.rappels);
    return;
  }
  if (m.action === "grade" || m.action === "suspension") {
    const { technique } = await ligne(tx, "select technique from mpp_essai.identifier($1)", cle);
    if (!technique && (m.action !== "grade" || m.nature !== "promotion")) throw rejet(403);
    if (!etat.profil) throw rejet(403);
    const p = await compte(tx, etat.profil);
    if (m.version !== p.version || m.wot !== p.wot || m.effectif !== p.effectif || !p.dans_clan) throw rejet(409);
    if (m.action === "suspension") {
      verifierChamps(m, "version wot effectif");
      await ligne(tx, "select mpp_essai.suspendre($1,$2)", cle, etat.profil);
    } else {
      verifierChamps(m, "version wot effectif nature grade motif jours strateur");
      if (!["promotion", "retrait", "temporaire", "permanente"].includes(m.nature) ||
        (m.nature === "retrait" ? m.grade !== null : !Number.isInteger(m.grade) || m.grade < 1 || m.grade > 11) ||
        (m.nature === "temporaire" ? !Number.isInteger(m.jours) || m.jours < 1 || m.jours > 3650 : m.jours !== null) ||
        typeof m.motif !== "string" || !m.motif.trim() || m.motif.length > 300 || typeof m.strateur !== "boolean") throw rejet(400);
      await ligne(tx, "select mpp_essai.statuer_grade($1,$2,$3,$4,$5,$6,$7," +
        "clock_timestamp()+make_interval(days=>$8),$9)", cle, etat.profil, m.version, m.wot, m.nature, m.grade,
        m.motif, m.jours, m.strateur);
    }
    etat.cle = null;
    etat.discord = null;
    return;
  }
  if (!["valider", "refuser"].includes(m.action)) throw rejet(403);
  const accepter = m.action === "valider";
  const vue = await vueOfficier(tx, etat, false, cle);
  if (!vue.demandes.some(d => d.id === m.id)) throw rejet(409);
  const d = etat.references[m.id - 1];
  const grade = accepter && d.nature === "compte";
  verifierChamps(m, !accepter ? "id motif" : grade ? "id grade strateur" : "id");
  if (!accepter && (typeof m.motif !== "string" || !m.motif.trim() || m.motif.length > 300)) throw rejet(400);
  if (grade && (!Number.isInteger(m.grade) || m.grade < 1 || m.grade > 11 ||
      typeof m.strateur !== "boolean")) throw rejet(400);
  if (d.nature === "retour") {
    await ligne(tx, "select mpp_essai.decider_retour($1,$2,$3,$4)", cle, d.id, accepter, m.motif ?? null);
    if (accepter) etat.cle = null;
  } else if (d.nature === "principal") {
    await ligne(tx, "select mpp_essai.trancher($1,$2,$3,$4,$5)",
      cle, d.id, d.tentative, accepter, m.motif ?? null);
    if (accepter) etat.cle = null;
  } else {
    await ligne(tx, "select mpp_essai.decider($1,$2,$3,$4,$5,$6)",
      cle, d.id, accepter, m.grade ?? null, m.strateur ?? false, m.motif ?? null);
  }
}

export async function creerRegistre({ avecAdministration = false } = {}) {
  const db = await baseJetable();
  let etat = { jeu: randomUUID(), bis: randomUUID(), alias: randomUUID(), references: [], rang: 4 };
  try {
    etat.chef = await db.transaction(async tx => {
      // 10 h à Paris. Les deux seuils de reconfirmation seront hors silence.
      await tx.query("select mpp_essai.avancer(instant+interval '2 hours') from mpp_essai.horloge");
      const admin = await ouvrir(tx, null);
      etat.guide = randomUUID();
      const preuve = await attester(tx, "compte", etat.guide, 3);
      const { demande, profil } = await inscrire(tx, preuve);
      await ligne(tx, "select mpp_essai.decider($1,$2,true)", admin, demande);
      await tx.query("update mpp_essai.sessions set revoquee=true where technique");
      if (avecAdministration) etat.direction = await ouvrir(tx, null);
      const chef = await ouvrir(tx, profil);
      const { id } = await ligne(tx, "select mpp_essai.creer_competition($1,'Coupe alpine'," +
        "array[instant+interval '106 hours',instant+interval '107 hours',instant+interval '130 hours']) id " +
        "from mpp_essai.horloge", chef);
      etat.coupe = id;
      await ligne(tx, "select mpp_essai.regler_competition($1,$2,1,true,true,'competition')", chef, id);
      return chef;
    });
  } catch {
    await db.close();
    throw new Error("Initialisation des acteurs impossible.");
  }

  // Sérialiser aussi la partie en mémoire. Un échec SQL ne doit ni consommer
  // une preuve locale ni publier un état intermédiaire dans un autre onglet.
  let attente = Promise.resolve();
  function executer(operation) {
    const travail = attente.then(async () => {
      const copie = { ...etat, references: [...etat.references] };
      const rep = await db.transaction(tx => operation(tx, copie));
      etat = copie;
      return rep;
    });
    attente = travail.catch(() => {});
    return travail;
  }

  function onglet(role) {
    const officier = role !== "cle";
    return { async traiter(m) {
      try {
        if (!m || typeof m !== "object" || Array.isArray(m)) throw rejet(400);
        return await executer(async (tx, copie) => {
          const cle = copie[role];
          const { pause } = await ligne(tx, "select pause from mpp_essai.horloge");
          if (m.action === "lire") verifierChamps(m);
          else if (pause) throw rejet(409);
          else if (m.action === "regles" || m.action === "presence") {
            await modifierCompetition(tx, copie, cle, m);
          }
          else if (officier) await actionOfficier(tx, copie, m, cle);
          else await actionJoueur(tx, copie, m);
          const vue = officier ? vueOfficier : vueJoueur;
          return { status: 200, body: await vue(tx, copie, pause, cle) };
        });
      } catch (e) {
        return erreur(e);
      }
    } };
  }

  return {
    joueur: onglet("cle"), officier: onglet("chef"),
    ...(avecAdministration ? { administration: onglet("direction") } : {}),
    // Commandes du banc uniquement. Aucun message navigateur ne pilote l'horloge.
    depart: (doublon = false) => executer(async (tx, copie) => {
      const p = await compte(tx, copie.profil);
      if (!p?.dans_clan || p.etat !== "actif") return;
      await tx.query("insert into mpp_essai.disponibilites(jeu,debut) " +
        "select $1, instant + make_interval(hours=>h) from mpp_essai.horloge cross join unnest(array[-1,72,96]) as t(h) " +
        "where not exists(select from mpp_essai.disponibilites d join mpp_essai.jeux j on j.sujet=d.jeu " +
        "where j.profil=$2 and d.debut=instant+make_interval(hours=>h) and d.etat<>'annulee') " +
        "on conflict do nothing", [p.sujet, copie.profil]);
      if (doublon) await tx.query("insert into mpp_essai.disponibilites(jeu,debut) " +
        "select sujet,instant+interval '72 hours' from mpp_essai.horloge cross join mpp_essai.jeux " +
        "where profil=$1 and not principal and dans_clan on conflict do nothing", [copie.profil]);
      await ligne(tx, "select mpp_essai.depart($1)", p.sujet);
      copie.cle = null;
    }),
    synchroniser: rang => executer(async (tx, copie) => {
      if (!Number.isInteger(rang) || rang < 1 || rang > 11 || copie.preuve) throw rejet(400);
      if ((await ligne(tx, "select pause from mpp_essai.horloge")).pause) throw rejet(409);
      if (!copie.profil) { copie.rang = rang; return; }
      const p = await compte(tx, copie.profil);
      if (!p?.dans_clan || p.etat !== "actif") throw rejet(409);
      await tx.query("update mpp_essai.jeux set grade_wot=$1 where profil=$2 and principal", [rang, copie.profil]);
      if ((await compte(tx, copie.profil)).version !== p.version) copie.cle = null;
    }),
    suspendre: () => executer(async (tx, copie) => {
      const admin = await ouvrir(tx, null);
      await ligne(tx, "select mpp_essai.suspendre($1,$2)", admin, copie.profil);
      await tx.query("update mpp_essai.sessions set revoquee=true where empreinte=sha256($1::bytea)", [admin]);
      copie.cle = null;
      copie.discord = null;
    }),
    avancer: (heures, pause = false) => executer(async tx => {
      if (!Number.isInteger(heures) || heures < 0 || heures > 720 || typeof pause !== "boolean") throw rejet(400);
      await ligne(tx, "select mpp_essai.avancer(instant+make_interval(hours=>$1),$2) from mpp_essai.horloge",
        heures, pause);
    }),
    async fermer() { await attente; await db.close(); }
  };
}
