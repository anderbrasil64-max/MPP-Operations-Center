// Accès exclusivement par mpp-comptes-wg. Les opérations utilisent la même
// connexion PostgreSQL du verrou de session jusqu'au dernier contrôle.
import { createHash } from "node:crypto";
import type { Lire } from "./comptes.ts";
import { mesRappels, reconfirmer, suivis } from "./rappels.ts";
import { cibleDiscord, discord } from "./discord.ts";
import { pilotage } from "./pilotage.ts";

import {
  exiger,
  journal,
  type Membre,
  type Objet,
  Rejet,
  type Transaction,
} from "./contrats.ts";
type Config = {
  transaction?: Transaction;
  secretDiscord?: () => string;
  session: string;
  clan: number;
  revision: number;
  grade: number;
  lire: Lire;
  revoir: (numero: number, revision: number) => Promise<unknown>;
};

const formats = new Map<string, [number, string]>([
  ["apparence", [11, "couleur ancienne"]],
  ["tableau", [4, ""]],
  ["aujourdhui", [4, ""]],
  ["effectif", [4, ""]],
  ["journal", [4, ""]],
  ["preferences", [10, ""]],
  ["modifierRappels", [10, "revision active"]],
  ["reconfirmer", [10, "jour version dossier"]],
  ["planning", [10, ""]],
  ["accueil", [10, ""]],
  ["presence", [10, "jour version statut horaires"]],
  ["generales", [4, "jour version"]],
  ["competitions", [4, ""]],
  ["creer", [4, "operation nom description statut date horaires public"]],
  ["creerSerie", [
    4,
    "operation nom description statut date fin jours horaires public",
  ]],
  ["modifier", [4, "competition version nom description statut"]],
  ["ajouterDate", [4, "competition version date horaires"]],
  ["retirerDate", [4, "competition version jour"]],
  ["discord", [11, ""]],
  ["codeDiscord", [11, "operation"]],
  ["deciderDiscord", [3, "demande accord"]],
]);
const publics = new Map([
  ["clan", "Officier,Strateur,Soldat,Recrue"],
  ["encadrement", "Officier,Strateur"],
  ["officiers", "Officier"],
]);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const version = (...champs: unknown[]) => sha(JSON.stringify(champs));
const identifiant = (v: unknown) => Number.isSafeInteger(v) && Number(v) > 0;
const uuid = (v: unknown) =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
    v,
  );

function creneaux(v: unknown, vide = false) {
  exiger(typeof v === "string" && v.length <= 240);
  if (!v && vide) return "";
  const parts = v.split(",").map((x) => x.trim());
  exiger(
    parts.length <= 32 &&
      parts.every((h) => /^([01]\d|2[0-3]):[0-5]\d$/.test(h)) &&
      new Set(parts).size === parts.length,
  );
  return parts.sort().join(",");
}
function jourCivil(valeur: unknown) {
  exiger(typeof valeur === "string" && /^20\d\d-\d\d-\d\d$/.test(valeur));
  const date = new Date(valeur + "T00:00:00Z");
  exiger(
    Number.isFinite(date.valueOf()) &&
      date.toISOString().slice(0, 10) === valeur,
  );
  return date;
}

// Le serveur recalcule la liste à partir des bornes inclusives et des jours ISO.
function datesSerie(b: Objet) {
  const debut = jourCivil(b.date), fin = jourCivil(b.fin), jours = b.jours;
  exiger(
    debut <= fin && Array.isArray(jours) && jours.length > 0 &&
      jours.length <= 7,
  );
  exiger(jours.every((j) => Number.isInteger(j) && j >= 1 && j <= 7));
  const semaine = new Set(jours);
  exiger(semaine.size === jours.length);
  const dates: string[] = [];
  for (const d = debut; d <= fin; d.setUTCDate(d.getUTCDate() + 1)) {
    if (!semaine.has(d.getUTCDay() || 7)) continue;
    exiger(dates.length < 366);
    dates.push(d.toISOString().slice(0, 10));
  }
  exiger(dates.length > 0);
  return dates;
}

function valider(b: Objet, grade: number) {
  exiger(typeof b.action === "string");
  const format = formats.get(b.action);
  exiger(format && grade >= 1 && grade <= format[0], "interdit");
  const cles = ["action", ...format[1].split(" ").filter(Boolean)].sort();
  exiger(
    Object.keys(b).length === cles.length &&
      cles.every((k) => Object.hasOwn(b, k)),
  );
  for (const k of ["jour", "competition"]) {
    if (k in b) exiger(identifiant(b[k]));
  }
  if ("version" in b) {
    exiger(typeof b.version === "string" && /^[a-f0-9]{64}$/.test(b.version));
  }
  if ("dossier" in b) exiger(uuid(b.dossier));
  if (b.action === "apparence") {
    const teinte = (v: unknown) =>
      typeof v === "string" && /^#[0-9a-f]{6}$/.test(v);
    exiger(teinte(b.couleur) && (b.ancienne === null || teinte(b.ancienne)));
  }
  if (b.action === "modifierRappels") {
    exiger(
      typeof b.active === "boolean" &&
        (b.revision === null || uuid(b.revision)),
    );
  }
  if ("operation" in b) exiger(uuid(b.operation));
  if ("demande" in b) exiger(uuid(b.demande) && typeof b.accord === "boolean");
  if ("nom" in b) {
    exiger(
      typeof b.nom === "string" && b.nom.trim() && b.nom.length <= 120 &&
        !/\p{Cc}/u.test(b.nom),
    );
    exiger(
      typeof b.description === "string" && b.description.length <= 2000 &&
        !b.description.includes("\0"),
    );
    exiger(
      typeof b.statut === "string" &&
        ["Brouillon", "Ouverte", "Fermée"].includes(b.statut),
    );
  }
  if ("public" in b) {
    exiger(typeof b.public === "string" && publics.has(b.public));
  }
  if ("date" in b) {
    jourCivil(b.date);
    creneaux(b.horaires);
  }
  if (b.action === "presence") {
    exiger(
      typeof b.statut === "string" &&
        ["Présent", "Absent", "Remplaçant", "Non renseigné"].includes(b.statut),
    );
    creneaux(b.horaires, true);
    if (b.statut === "Absent" || b.statut === "Non renseigné") {
      exiger(b.horaires === "");
    }
  }
}

async function acteur(q: Lire, c: Config, cible?: number): Promise<Membre> {
  const [a] = await q(
    "select joueur from mpp_wg.acteur(decode($1,'hex')) where clan=$2",
    [c.session, c.clan],
  );
  exiger(a, "refus");
  // Même ordre que la décision d'officier, y compris pour deux demandes simultanées.
  const ids = cible
    ? [Number(a.joueur), cible].sort((a, b) => a - b)
    : [Number(a.joueur)];
  for (const id of ids) {
    await q("select app_private.verrou_auth_joueur($1)", [id]);
  }
  const [m] = await q(
    `select l.joueur, l.grade, l.revision, j.pseudo, s.id as session
    from app_private.sessions s join public.joueurs j on j.id=s.joueur_id
    join mpp_wg.liens l on l.joueur=j.id where s.token_hash=decode($1,'hex')
    and s.niveau='joueur' and s.revoque_a is null and s.expire_a>clock_timestamp()
    and s.inactivite_expire_a>clock_timestamp() and j.auth_version=s.auth_version
    and l.clan=$2 and l.revision=$3 and l.etat='actif' and j.statut='Actif'
    and j.roles=mpp_wg.role_site(l.grade) and l.controle>clock_timestamp()-interval '30 seconds'
    and mpp_wg.disponible() for update of s,l,j`,
    [c.session, c.clan, c.revision],
  );
  exiger(
    m && Number(m.grade) === c.grade && Number(m.joueur) === Number(a.joueur),
    "refus",
  );
  return {
    joueur: Number(m.joueur),
    clan: c.clan,
    grade: c.grade,
    revision: c.revision,
    pseudo: String(m.pseudo),
    session: String(m.session),
  };
}

const jourVisible =
  `select c.nom,c.statut as ouverture,c.description,c.xmin::text as vc,
  d.id,d.competition_id,d.date_competition::text as date,d.horaires,d.xmin::text as vd,
  (d.date_competition >= (clock_timestamp() at time zone 'Europe/Paris')::date) as avenir,
  coalesce(p.statut,'Non renseigné') as statut,coalesce(p.horaires_disponibles,'') as dispos,p.xmin::text as vp
  from public.dates_competition d join public.competitions c on c.id=d.competition_id
  left join public.presences p on p.date_competition_id=d.id and p.joueur_id=$1
  where c.statut in ('Ouverte','Fermée')
  and app_private.competition_autorisee(mpp_wg.role_site($2::integer),c.roles_autorises)`;
const versionJour = (d: Objet) => version(d.id, d.vc, d.vd, d.vp);
async function planning(q: Lire, m: Membre, b: Objet): Promise<Objet> {
  if (b.action === "planning") {
    const [schema] = await q(
      "select to_regclass('mpp_wg.suivis') is not null as installe",
      [],
    );
    const attente = schema?.installe ? await suivis(q, m) : [];
    const jours = await q(
      jourVisible +
        ` and d.date_competition >= (clock_timestamp() at time zone 'Europe/Paris')::date
      order by d.date_competition,c.nom,d.id`,
      [m.joueur, m.grade],
    );
    return {
      etat: "ok",
      jours: jours.map((d) => ({
        ...(schema?.installe
          ? {
            suivi: attente.find((s) => Number(s.jour) === Number(d.id)) ?? null,
          }
          : {}),
        jour: Number(d.id),
        competition: Number(d.competition_id),
        nom: d.nom,
        ouverture: d.ouverture,
        description: d.description,
        date: d.date,
        horaires: d.horaires,
        statut: d.statut,
        dispos: d.dispos,
        version: versionJour(d),
      })),
    };
  }
  const [d] = await q(jourVisible + " and d.id=$3 for share of c,d", [
    m.joueur,
    m.grade,
    Number(b.jour),
  ]);
  if (b.action === "reconfirmer") {
    exiger(d && d.avenir && versionJour(d) === b.version, "conflit");
    return await reconfirmer(q, m, b);
  }
  exiger(
    d && d.avenir && d.ouverture === "Ouverte" && versionJour(d) === b.version,
    "conflit",
  );
  const heures = creneaux(b.horaires, true);
  const permis = String(d.horaires).split(",").map((h) => h.trim()).filter(
    Boolean,
  );
  if (permis.length && (b.statut === "Présent" || b.statut === "Remplaçant")) {
    exiger(heures);
  }
  exiger(!heures || heures.split(",").every((h) => permis.includes(h)));
  await q(
    `insert into public.presences(competition_id,joueur_id,pseudo,date_competition_id,date_competition,
    statut,horaires_disponibles,derniere_modification) values($1,$2,$3,$4,$5::date,$6,$7,clock_timestamp())
    on conflict(date_competition_id,joueur_id) do update set statut=excluded.statut,
    horaires_disponibles=excluded.horaires_disponibles,pseudo=excluded.pseudo,derniere_modification=clock_timestamp()`,
    [
      Number(d.competition_id),
      m.joueur,
      m.pseudo,
      Number(d.id),
      String(d.date),
      String(b.statut),
      heures,
    ],
  );
  await journal(q, m, "Présence mise à jour", String(d.nom) + " · " + d.date);
  return { etat: "ok" };
}

const editions =
  `select c.id,c.nom,c.statut,c.description,c.roles_autorises as public,c.xmin::text as vc
  from public.competitions c where c.statut in ('Brouillon','Ouverte','Fermée')
  and not app_private.role_present(c.roles_autorises,'SuperAdmin')`;
const dates =
  `select d.id,d.competition_id,d.date_competition::text as date,d.horaires,
   d.xmin::text as vd from public.dates_competition d`;
const versionCompetition = (c: Objet, jours: Objet[]) =>
  version(c.id, c.vc, jours.map((d) => [d.id, d.vd]));

async function gerer(q: Lire, m: Membre, b: Objet): Promise<Objet> {
  if (b.action === "competitions") {
    const liste = await q(editions + " order by c.id desc", []);
    const jours = await q(
      dates + ` join public.competitions c on c.id=d.competition_id
      where c.statut in ('Brouillon','Ouverte','Fermée') and not app_private.role_present(c.roles_autorises,'SuperAdmin')
      order by d.date_competition,d.id`,
      [],
    );
    return {
      etat: "ok",
      competitions: liste.map((c) => {
        const dates = jours.filter((d) => d.competition_id === c.id);
        return {
          competition: Number(c.id),
          nom: c.nom,
          description: c.description,
          statut: c.statut,
          public: c.public,
          version: versionCompetition(c, dates),
          jours: dates.map((d) => ({
            jour: Number(d.id),
            date: d.date,
            horaires: d.horaires,
          })),
        };
      }),
    };
  }
  if (b.action === "creer" || b.action === "creerSerie") {
    const serie = b.action === "creerSerie" ? datesSerie(b) : null;
    const op = String(b.operation);
    const digest = version(
      m.revision,
      b.nom,
      b.description,
      b.statut,
      b.date,
      b.horaires,
      b.public,
      ...(serie ? [b.fin, serie] : []),
    );
    const [nouvelle] = await q(
      `insert into app_private.admin_operations(operation_id,joueur_id,session_id,action,request_digest)
      values($1,$2,$3,'creer_competition',decode($4,'hex')) on conflict(operation_id) do nothing returning true as ok`,
      [op, m.joueur, m.session, digest],
    );
    if (!nouvelle) {
      const [ancienne] = await q(
        `select resultat from app_private.admin_operations where operation_id=$1
        and joueur_id=$2 and session_id=$3 and action='creer_competition' and request_digest=decode($4,'hex')
        and expire_a>clock_timestamp() and termine_a is not null`,
        [op, m.joueur, m.session, digest],
      );
      const original = ancienne?.resultat as Objet | undefined;
      exiger(
        original?.etat === "ok" && identifiant(original.competition),
        "conflit",
      );
      return { etat: "ok", competition: original.competition };
    }
    const [c] = await q(
      `insert into public.competitions(nom,description,statut,roles_autorises,cree_par,
      fermeture_auto_active,notification_presence_active,rappel_presence_active) values($1,$2,$3,$4,$5,false,false,false) returning id`,
      [
        String(b.nom).trim(),
        String(b.description).trim(),
        String(b.statut),
        publics.get(String(b.public))!,
        m.pseudo,
      ],
    );
    if (serie) {
      // Une seule insertion dans la transaction de création. Un écart annule toute la fiche.
      const inseres = await q(
        `insert into public.dates_competition(competition_id,date_competition,horaires)
         select $1,jour,$3 from unnest(string_to_array($2, ',')::date[]) as d(jour)
         where $4::date >= (clock_timestamp() at time zone 'Europe/Paris')::date
         returning id`,
        [Number(c.id), serie.join(","), creneaux(b.horaires), String(b.date)],
      );
      exiger(inseres.length === serie.length, "conflit");
    } else {
      await ajouter(q, Number(c.id), b);
    }
    const resultat = { etat: "ok", competition: Number(c.id) };
    await q(
      "update app_private.admin_operations set resultat=jsonb_build_object('etat','ok','competition',$2::bigint),termine_a=clock_timestamp() where operation_id=$1",
      [op, resultat.competition],
    );
    await journal(q, m, "Compétition créée", String(b.nom));
    return resultat;
  }
  const id = Number(b.competition);
  const [c] = await q(editions + " and c.id=$1 for update of c", [id]);
  exiger(c, "interdit");
  const jours = await q(
    dates +
      " where d.competition_id=$1 order by d.date_competition,d.id for update of d",
    [id],
  );
  exiger(versionCompetition(c, jours) === b.version, "conflit");
  if (b.action === "modifier") {
    await q(
      "update public.competitions set nom=$2,description=$3,statut=$4 where id=$1",
      [
        id,
        String(b.nom).trim(),
        String(b.description).trim(),
        String(b.statut),
      ],
    );
  } else if (b.action === "ajouterDate") {
    await ajouter(q, id, b);
  } else {
    exiger(b.action === "retirerDate");
    const supprime = await q(
      `delete from public.dates_competition d where d.id=$1 and d.competition_id=$2
      and d.date_competition >= (clock_timestamp() at time zone 'Europe/Paris')::date
      and not exists(select from public.presences p where p.date_competition_id=d.id)
      and not exists(select from public.rappels_presence_discord r where r.date_competition_id=d.id)
      returning d.id`,
      [Number(b.jour), id],
    );
    exiger(supprime.length === 1, "conflit");
  }
  await journal(
    q,
    m,
    b.action === "modifier"
      ? "Compétition modifiée"
      : b.action === "ajouterDate"
      ? "Date ajoutée"
      : "Date retirée",
    String(c.nom),
  );
  return { etat: "ok" };
}

async function ajouter(q: Lire, id: number, b: Objet) {
  const [jour] = await q(
    `insert into public.dates_competition(competition_id,date_competition,horaires)
    select $1,$2::date,$3 where $2::date >= (clock_timestamp() at time zone 'Europe/Paris')::date
    on conflict(competition_id,date_competition) do nothing returning id`,
    [id, String(b.date), creneaux(b.horaires)],
  );
  exiger(jour, "conflit");
}

async function feuille(q: Lire, m: Membre, b: Objet): Promise<Objet> {
  const [c] = await q(
    editions +
      " and c.id=(select competition_id from public.dates_competition where id=$1) for share of c",
    [Number(b.jour)],
  );
  exiger(c, "interdit");
  const jours = await q(
    dates +
      " where d.competition_id=$1 order by d.date_competition,d.id for share of d",
    [Number(c.id)],
  );
  exiger(
    versionCompetition(c, jours) === b.version &&
      jours.some((d) => Number(d.id) === b.jour),
    "conflit",
  );
  const membres = await q(
    `select j.pseudo,coalesce(p.statut,'Non renseigné') as statut,
    coalesce(p.horaires_disponibles,'') as horaires from mpp_wg.liens l
    join public.joueurs j on j.id=l.joueur
    left join public.presences p on p.joueur_id=l.joueur and p.date_competition_id=$1
    where l.clan=$2 and l.etat='actif' and l.grade<11 and j.statut='Actif' and j.roles=mpp_wg.role_site(l.grade)
      and app_private.competition_autorisee(j.roles,$3) order by lower(j.pseudo),j.id`,
    [Number(b.jour), m.clan, String(c.public)],
  );
  return { etat: "ok", membres };
}

export async function activite(b: Objet, c: Config): Promise<Objet> {
  try {
    valider(b, c.grade);
    exiger(c.transaction, "indisponible");
    // Pas d'attente réseau à l'intérieur d'une transaction SQL.
    const cible = b.action === "deciderDiscord"
      ? await cibleDiscord(c.lire, c.clan, c.grade, c.session, b, c.revoir)
      : undefined;
    return await c.transaction(async (q) => {
      await q("set local lock_timeout='3s'", []);
      await q("set local statement_timeout='5s'", []);
      const m = await acteur(q, c, cible?.joueur);
      valider(b, m.grade);
      let resultat: Objet;
      switch (b.action) {
        case "apparence": {
          // Une autre session peut avoir enregistré une couleur depuis l'ouverture.
          const [maj] = await q(
            `update mpp_wg.liens set couleur=$2 where joueur=$1
              and (couleur is not distinct from $3::text or couleur=$2) returning couleur`,
            [m.joueur, String(b.couleur), b.ancienne as string | null],
          );
          exiger(maj, "conflit");
          resultat = { etat: "ok", couleur: maj.couleur };
          break;
        }
        case "tableau":
        case "aujourdhui":
        case "effectif":
        case "journal":
          resultat = await pilotage(q, m, b.action);
          break;
        case "accueil": {
          const agenda = await planning(q, m, { action: "planning" });
          const prefs = await mesRappels(q, m, { action: "preferences" });
          // Uniquement les réponses du demandeur pour les publics encore autorisés.
          const historique = await q(
            `select c.nom,d.date_competition::text as date,p.statut
             from public.presences p join public.dates_competition d on d.id=p.date_competition_id
             join public.competitions c on c.id=d.competition_id
             where p.joueur_id=$1 and d.date_competition < (clock_timestamp() at time zone 'Europe/Paris')::date
             and p.statut in ('Présent','Remplaçant','Absent')
             and c.statut in ('Ouverte','Fermée','Archivée')
             and app_private.competition_autorisee(mpp_wg.role_site($2::integer),c.roles_autorises)
             order by d.date_competition desc,d.id desc limit 30`,
            [m.joueur, m.grade],
          );
          resultat = {
            ...agenda,
            historique,
            lie: prefs.lie,
            active: prefs.active,
          };
          break;
        }
        case "preferences":
        case "modifierRappels":
          resultat = await mesRappels(q, m, b);
          break;
        case "reconfirmer":
        case "planning":
        case "presence":
          resultat = await planning(q, m, b);
          break;
        case "generales":
          resultat = await feuille(q, m, b);
          break;
        case "discord":
        case "codeDiscord":
        case "deciderDiscord":
          resultat = await discord(q, m, b, cible, c.secretDiscord);
          break;
        default:
          resultat = await gerer(q, m, b);
      }
      const [valide] = await q(
        `select 1 from mpp_wg.acteur(decode($1,'hex')) where revision=$2
        and clan=$3 and controle>clock_timestamp()-interval '30 seconds' and mpp_wg.disponible()`,
        [c.session, c.revision, c.clan],
      );
      exiger(valide, "refus");
      return resultat;
    });
  } catch (e) {
    if (e instanceof Rejet) return { etat: e.etat };
    if ((e as { code?: string })?.code === "23505") return { etat: "conflit" };
    return { etat: "indisponible" };
  }
}
