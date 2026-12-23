// Composant privé, hors du point d’entrée des joueurs et hors de Pages.
// La passerelle privée vérifie le fournisseur et remet une identité de confiance.
// Aucun rôle, numéro de joueur ou UUID Auth ne vient du formulaire.
import type { Lire } from "../wargaming/comptes.ts";
import { appliquerDecision, attenteDiscord } from "../wargaming/discord.ts";
import {
  exiger,
  type Objet,
  Rejet,
  type Transaction,
} from "../wargaming/contrats.ts";
import type { consulterOvh } from "../wargaming/liaison.ts";

type Identite = {
  titulaire: string;
  session: string;
  facteur: string;
  niveau: string;
  methode: string;
  confirme: number;
  fin: number;
};
type Configuration = {
  titulaire: string;
  facteur: string;
  clan: number;
  // Fiche personnelle exclue des décisions. Aucun compte de jeu ne sert à se connecter.
  exclure: number;
  transaction: Transaction;
  authentifier: (preuve: string, q: Lire) => Promise<Identite | null>;
  consulter: ReturnType<typeof consulterOvh>;
};
const uuid = (v: unknown) =>
  typeof v === "string" &&
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
const positif = (n: unknown) => Number.isSafeInteger(n) && Number(n) > 0;
const validite = 15 * 60_000;

export function creerDirection(config: Configuration) {
  const {
    titulaire,
    facteur,
    clan,
    exclure,
    consulter,
    authentifier,
    transaction,
  } = config;
  exiger(
    uuid(titulaire) && uuid(facteur) && titulaire !== facteur && positif(clan),
  );
  exiger(positif(exclure));
  const parametres = [clan, 0, exclure];
  async function verifier(q: Lire, preuve: string, origine?: Identite) {
    const identite = await authentifier(preuve, q);
    const t = Date.now();
    exiger(
      identite && uuid(identite.session) && identite.titulaire === titulaire &&
        identite.facteur === facteur && identite.niveau === "aal2" &&
        identite.methode === "totp" &&
        positif(identite.fin) && identite.fin > t &&
        positif(identite.confirme) &&
        identite.confirme <= t && t - identite.confirme < validite &&
        (!origine ||
          (origine.session === identite.session &&
            origine.confirme === identite.confirme)),
      "refus",
    );
    const [etat] = await q(
      "select mpp_wg.disponible() and exists(select from public.joueurs where id=$1) as ok",
      [exclure],
    );
    exiger(etat?.ok === true, "indisponible");
    return identite;
  }

  return async function traiter(preuve: string, b: Objet): Promise<Objet> {
    try {
      exiger(
        typeof preuve === "string" && preuve.length >= 32 &&
          preuve.length <= 8192,
        "refus",
      );
      const lecture = b.action === "file";
      exiger(
        lecture ? Object.keys(b).length === 1 : b.action === "decider" &&
          Object.keys(b).sort().join() === "accord,action,demande" &&
          uuid(b.demande) && typeof b.accord === "boolean",
        "refus",
      );
      let origine: Identite;
      const debut = await transaction(async (q) => {
        origine = await verifier(q, preuve);
        if (lecture) {
          const demandes = await q(
            "select r.id as demande,j.pseudo,r.discord_username as nom,l.grade,l.wot" +
              attenteDiscord + " order by l.grade,r.created_at,r.id",
            parametres,
          );
          await verifier(q, preuve, origine);
          return {
            etat: "file",
            demandes,
            fin: Math.min(origine.fin, origine.confirme + validite),
          };
        }
        const [cible] = await q(
          "select l.compte,l.joueur,l.revision,l.grade,l.wot,r.discord_id" +
            attenteDiscord + " and r.id=$4",
          [...parametres, String(b.demande)],
        );
        exiger(
          cible && positif(Number(cible.compte)) &&
            positif(Number(cible.joueur)),
          "refus",
        );
        return cible;
      });
      if (lecture) return debut;
      // Seul le joueur visé est vérifié auprès d’OVHcloud. Pas de connexion WoT pour le propriétaire.
      const numero = Number(debut.compte);
      const constat = await consulter(numero, "validation");
      exiger(
        constat && ("absent" in constat || constat.clan === clan),
        "indisponible",
      );
      return await transaction(async (q) => {
        await q("set local lock_timeout='3s'", []);
        await verifier(q, preuve, origine);
        const joueur = Number(debut.joueur);
        await q("select app_private.verrou_auth_joueur($1)", [joueur]);
        const [d] = await q(
          "select r.discord_id,r.discord_username,l.compte,l.joueur,l.grade,l.wot,l.revision" +
            attenteDiscord + " and r.id=$4 and l.joueur=$5 for update of r,l,j",
          [...parametres, String(b.demande), joueur],
        );
        exiger(
          d &&
            ["joueur", "compte", "revision", "grade", "wot", "discord_id"]
              .every((k) => d[k] === debut[k]),
          "conflit",
        );
        const [controle] = await q(
          "select mpp_wg.observer($1,$2,$3,$4,$5) as etat",
          [
            numero,
            clan,
            "absent" in constat ? 0 : constat.rang,
            Number(d.revision),
            constat.date,
          ],
        );
        // Conserver une révocation confirmée, même si la décision est annulée.
        if (controle?.etat !== "actif") return { etat: "conflit" };
        await appliquerDecision(q, joueur, d, b, "Direction");
        await verifier(q, preuve, origine);
        return { etat: "ok" };
      });
    } catch (e) {
      return { etat: e instanceof Rejet ? e.etat : "indisponible" };
    }
  };
}
