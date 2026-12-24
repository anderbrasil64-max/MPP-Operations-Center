// Le joueur demande un code. Seule l'interaction Discord signée peut
// attester un identifiant. Le navigateur ne fournit jamais cette identité.
import { createHash, createHmac } from "node:crypto";
import type { Lire } from "./comptes.ts";
import { exiger, journal, type Membre, type Objet } from "./contrats.ts";

type Cible = { joueur: number; revision: number };
export const attenteDiscord =
  ` from public.discord_link_requests r join mpp_wg.liens l on l.joueur=r.joueur_id
  join public.joueurs j on j.id=l.joueur
  where l.clan=$1 and l.etat='actif' and j.statut='Actif' and j.roles=mpp_wg.role_site(l.grade)
  and (nullif(btrim(j.discord_id),'') is null or j.discord_id=r.discord_id)
  and not exists(select from public.discord_link_requests old where old.joueur_id=j.id and old.discord_id=j.discord_id and old.statut='validee'
    and exists(select from mpp_wg.decisions v where v.joueur=j.id and v.motif='validation' and v.decide<=old.created_at))
  and r.statut='en_attente_validation' and r.expires_at>clock_timestamp() and r.used_at is not null
  and r.discord_id ~ '^[0-9]{17,20}$'
  and exists(select from mpp_wg.decisions dec where dec.joueur=l.joueur and dec.motif='validation' and dec.decide<=r.created_at)
  and not exists(select from mpp_wg.decisions dec where dec.joueur=l.joueur and dec.decide>r.created_at)
  and l.grade>$2 and l.wot>$2 and l.joueur<>$3`;

export async function cibleDiscord(
  q: Lire,
  clan: number,
  grade: number,
  session: string,
  b: Objet,
  revoir: (numero: number, revision: number) => Promise<unknown>,
): Promise<Cible> {
  const [acteur] = await q(
    "select joueur from mpp_wg.acteur(decode($1,'hex')) where clan=$2 and grade=$3",
    [session, clan, grade],
  );
  exiger(acteur, "refus");
  const [d] = await q(
    "select l.joueur,l.compte,l.revision" + attenteDiscord + " and r.id=$4",
    [clan, grade, Number(acteur.joueur), String(b.demande)],
  );
  exiger(d, "interdit");
  const etat = await revoir(Number(d.compte), Number(d.revision));
  exiger(
    etat === "actif",
    etat === "indisponible" ? "indisponible" : "conflit",
  );
  return { joueur: Number(d.joueur), revision: Number(d.revision) };
}

async function codeDiscord(
  q: Lire,
  m: Membre,
  operation: string,
  secret?: () => string,
) {
  const cle = secret?.() ?? "";
  exiger(new TextEncoder().encode(cle).byteLength >= 32, "indisponible");
  const octets = createHmac("sha256", cle).update(
    "mpp-wg-discord:v1:" + m.session + ":" + operation,
  ).digest();
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const code = Array.from(octets.subarray(0, 8), (n) => alphabet[n & 31]).join(
    "",
  );
  const empreinte = createHash("sha256").update(cle + ":" + code).digest("hex");
  await q(
    "select pg_advisory_xact_lock(hashtextextended('mpp-discord-link-code:'||$1::text,0))",
    [String(m.joueur)],
  );
  const [precedent] = await q(
    `select floor(extract(epoch from expires_at)*1000)::bigint as fin, statut,expires_at>clock_timestamp() as valide
    from public.discord_link_requests where joueur_id=$1 and code_hash=$2 for update`,
    [m.joueur, empreinte],
  );
  if (precedent) {
    exiger(precedent.valide && precedent.statut === "code_genere", "conflit");
    return { etat: "ok", code, fin: Number(precedent.fin) };
  }
  const [limite] = await q(
    `select 1 from public.discord_link_requests where joueur_id=$1
    and (created_at>clock_timestamp()-interval '60 seconds'
     or (statut='en_attente_validation' and expires_at>clock_timestamp())) for update`,
    [m.joueur],
  );
  exiger(!limite, "patience");
  await q(
    `update public.discord_link_requests set statut='expiree'
    where joueur_id=$1 and statut in ('code_genere','en_attente_validation')`,
    [m.joueur],
  );
  const [r] = await q(
    `insert into public.discord_link_requests(joueur_id,pseudo,code_hash,statut,expires_at,created_at)
    values($1,$2,$3,'code_genere',clock_timestamp()+interval '10 minutes',clock_timestamp())
    returning floor(extract(epoch from expires_at)*1000)::bigint as fin`,
    [m.joueur, m.pseudo, empreinte],
  );
  return { etat: "ok", code, fin: Number(r.fin) };
}

// Uniquement après contrôle du décideur et verrouillage du dossier par le serveur.
export async function appliquerDecision(
  q: Lire,
  joueur: number,
  d: Objet,
  b: Objet,
  auteur: string,
) {
  if (b.accord) {
    const [maj] = await q(
      `update public.joueurs set discord_id=$1,discord_username=$2,
        discord_lie_a=clock_timestamp(),derniere_modification=clock_timestamp()
        where id=$3 and statut='Actif' and (nullif(btrim(discord_id),'') is null or discord_id=$1) returning id`,
      [String(d.discord_id), String(d.discord_username ?? ""), joueur],
    );
    exiger(maj, "conflit");
  }
  const [decision] = await q(
    `update public.discord_link_requests set statut=case when $1::boolean then 'validee' else 'refusee' end,
      validated_by=case when $1 then $2::text end,validated_at=case when $1 then clock_timestamp() end,
      refused_by=case when not $1 then $2::text end,refused_at=case when not $1 then clock_timestamp() end
      where id=$3 and statut='en_attente_validation' and expires_at>clock_timestamp() returning id`,
    [Boolean(b.accord), auteur, String(b.demande)],
  );
  exiger(decision, "conflit");
}

export async function discord(
  q: Lire,
  m: Membre,
  b: Objet,
  cible?: Cible,
  secret?: () => string,
): Promise<Objet> {
  if (b.action === "deciderDiscord") {
    exiger(cible && m.grade <= 3, "interdit");
    const [d] = await q(
      "select r.discord_id,r.discord_username" + attenteDiscord +
        ` and r.id=$4 and l.joueur=$5 and l.revision=$6 and l.controle>clock_timestamp()-interval '30 seconds'
        for update of r,l,j`,
      [
        m.clan,
        m.grade,
        m.joueur,
        String(b.demande),
        cible.joueur,
        cible.revision,
      ],
    );
    exiger(d, "conflit");
    await appliquerDecision(q, cible.joueur, d, b, m.pseudo);
    await journal(
      q,
      m,
      b.accord ? "Liaison Discord validée" : "Liaison Discord refusée",
      "Demande traitée par un supérieur.",
    );
    return { etat: "ok" };
  }
  const [perso] = await q(
    `select exists(select from public.discord_link_requests ver
      where ver.joueur_id=j.id and ver.discord_id=j.discord_id and ver.statut='validee'
      and ver.validated_at is not null and ver.used_at is not null
      and exists(select from mpp_wg.decisions v where v.joueur=j.id and v.motif='validation' and v.decide<=ver.created_at)) as lie,
    (select r.statut from public.discord_link_requests r where r.joueur_id=j.id and r.expires_at>clock_timestamp()
      and r.statut in ('code_genere','en_attente_validation') order by r.created_at desc limit 1) as demande
    from public.joueurs j where j.id=$1`,
    [m.joueur],
  );
  if (b.action === "codeDiscord") {
    exiger(!perso.lie, "conflit");
    return await codeDiscord(q, m, String(b.operation), secret);
  }
  const demandes = m.grade <= 3
    ? await q(
      "select r.id as demande,j.pseudo,r.discord_username as nom" +
        attenteDiscord +
        " order by r.created_at,r.id",
      [m.clan, m.grade, m.joueur],
    )
    : [];
  return { etat: "ok", lie: perso.lie, demande: perso.demande, demandes };
}
