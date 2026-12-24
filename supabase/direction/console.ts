// Composant privé, hors du point d’entrée des joueurs et hors de Pages.
// La passerelle privée vérifie le fournisseur et remet une identité de confiance.
// Aucun rôle, numéro de joueur ou UUID Auth ne vient du formulaire.
import type { Lire } from "../wargaming/comptes.ts";
import { cibleAutorisee } from "./perimetre.ts";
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
type ApercuEssai = {
  reference: string;
  pseudo: string;
  grade: "Commandant";
  fin: number;
  confirmer: (
    choix: { accord: true; reference: string },
    verifier: (q: Lire) => Promise<void>,
  ) => Promise<string>;
};
type Configuration = {
  titulaire: string;
  facteur: string;
  clan: number;
  // Le banc historique peut exclure une fiche. La direction Auth est indépendante.
  exclure: number | null;
  transaction: Transaction;
  authentifier: (preuve: string, q: Lire) => Promise<Identite | null>;
  consulter: ReturnType<typeof consulterOvh>;
  // Fourni exclusivement par le banc PostgreSQL en mémoire. Absent de la
  // passerelle de session déployée et inaccessible aux paramètres du client.
  essaiPremier?: (exclure: number) => Promise<ApercuEssai>;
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
  exiger(exclure === null || positif(exclure));
  const parametres = [clan, 0, exclure ?? 0];
  let enCours: { dossier: ApercuEssai; auteur: Identite; fin: number } | null =
    null;
  let demandeEnCours = false;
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
      "select mpp_wg.disponible() and ($1::bigint is null or exists(select from public.joueurs where id=$1)) as ok",
      [exclure],
    );
    exiger(etat?.ok === true, "indisponible");
    return identite;
  }

  async function essai(preuve: string, b: Objet): Promise<Objet> {
    const preparer = config.essaiPremier;
    exiger(preparer && exclure !== null && !demandeEnCours, "refus");
    const lecture = b.action === "examinerPremier";
    exiger(
      lecture
        ? Object.keys(b).length === 1
        : Object.keys(b).sort().join() === "accord,action,reference" &&
          typeof b.accord === "boolean" && uuid(b.reference),
      "refus",
    );
    demandeEnCours = true;
    try {
      const { auteur } = await transaction(async (q) => ({
        auteur: await verifier(q, preuve),
      })) as { auteur: Identite };
      if (lecture) {
        enCours = null;
        const dossier = await preparer(exclure);
        const fin = Math.min(
          dossier.fin,
          auteur.fin,
          auteur.confirme + validite,
        );
        exiger(
          uuid(dossier.reference) && dossier.grade === "Commandant" &&
            /^[a-z0-9_]{3,24}$/i.test(dossier.pseudo) &&
            Number.isSafeInteger(fin) &&
            fin > Date.now() && fin <= Date.now() + 120000,
          "refus",
        );
        await transaction(async (q) => {
          await verifier(q, preuve, auteur);
          return {};
        });
        enCours = { dossier, auteur, fin };
        return {
          etat: "apercuEssai",
          pseudo: dossier.pseudo,
          reference: dossier.reference,
          fin,
        };
      }
      const vue = enCours;
      exiger(
        vue && vue.auteur.session === auteur.session &&
          vue.auteur.confirme === auteur.confirme &&
          vue.dossier.reference === b.reference,
        "refus",
      );
      enCours = null;
      if (!b.accord) return { etat: "annule" };
      exiger(Date.now() < vue.fin, "refus");
      const resultat = await vue.dossier.confirmer(
        { accord: true, reference: vue.dossier.reference },
        async (q) => {
          await verifier(q, preuve, vue.auteur);
          exiger(Date.now() < vue.fin, "refus");
        },
      );
      exiger(resultat === "simulation_validée", "conflit");
      return { etat: "simulationValidée" };
    } finally {
      demandeEnCours = false;
    }
  }

  return async function traiter(preuve: string, b: Objet): Promise<Objet> {
    try {
      exiger(
        typeof preuve === "string" && preuve.length >= 32 &&
          preuve.length <= 8192,
        "refus",
      );
      if (b.action === "examinerPremier" || b.action === "confirmerPremier") {
        return await essai(preuve, b);
      }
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
          const accessible = config.essaiPremier && (await q(
                "select not exists(select from mpp_wg.decisions where motif='validation')" +
                  " and not exists(select from mpp_wg.liens where etat='actif')" +
                  " and count(*)=1 and bool_and(joueur<>$2) as ok" +
                  " from mpp_wg.liens where clan=$1 and etat='attente' and wot=1",
                [clan, exclure],
              ))[0]?.ok === true;
          await verifier(q, preuve, origine);
          return {
            etat: "file",
            demandes,
            ...(accessible ? { essaiPremier: true } : {}),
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
            (exclure === null
              ? positif(Number(cible.joueur))
              : cibleAutorisee(exclure, Number(cible.joueur))),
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
        exiger(
          exclure === null ? positif(joueur) : cibleAutorisee(exclure, joueur),
          "refus",
        );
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
