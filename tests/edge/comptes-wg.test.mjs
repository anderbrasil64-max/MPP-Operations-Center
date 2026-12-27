import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
  baseJetableVide,
  fichier,
  reconstruirePhaseSix,
} from "../preproduction/base.mjs";
import { creerComptes, droits } from "../../supabase/wargaming/comptes.ts";
import { siteMPP } from "../../supabase/wargaming/controle.ts";
import { fournisseursFictifs, origine, racine, migration, retourSigne } from "../preproduction/fournisseurs-wg.mjs";
import { preparerPremierCommandant } from "../preproduction/premier-commandant.mjs";
import { identiteJetable, simulationDirection } from "../preproduction/direction-jetable.mjs";
import { creerDecisions, passerellePrivee } from "../../supabase/direction/decisions.ts";
import { activitesJetables } from "../preproduction/activites-wg.mjs";
import { verifierActivites } from "./droits-clan.mjs";
import { fermeture, ouvertureSansTaches, verifierRetrait } from "../preproduction/fermeture-rpc.mjs";

const alea = () => randomBytes(32).toString("hex");
const h = (s) => createHash("sha256").update(s).digest("hex");
const { clan, joueur, consulter, envoyer } = fournisseursFictifs();
const commandant = joueur(1, 1),
  adjoint = joueur(2, 2),
  personnel = joueur(3, 3),
  combat = joueur(4, 4),
  veteran = joueur(5, 9),
  pair = joueur(6, 3),
  nouveau = joueur(7, 11),
  refuse = joueur(8, 10),
  sortant = joueur(9, 8);
test("Comptes MPP réels reconstitués, OpenID et OVH simulés", async (t) => {
  const db = await baseJetableVide(true);
  try {
    const erreurs = [];
    const lire = async (q, p = []) => {
      try {
        return (await db.query(q, p)).rows;
      } catch (e) {
        const info = [
          e.code,
          ...(e.where ?? "").split("\n").filter((l) => l.startsWith("PL/pgSQL"))
            .slice(-2),
        ].join(" ");
        erreurs.push(info);
        throw new Error(info);
      }
    };
    const une = async (...args) => (await lire(...args))[0];
    const banc = activitesJetables(db);
    const traiter = creerComptes({ origine, clan, lire, consulter, envoyer, ...banc.config });
    const preparer = (options = {}) =>
      preparerPremierCommandant({ db, clan, consulter, ...options });
    const confirmer = (apercu) =>
      apercu.confirmer({ accord: true, reference: apercu.reference });
    const post = async (route, body = {}, session, origin = siteMPP) => {
      const r = await traiter(
        new Request(racine + route, {
          method: "POST",
          headers: {
            origin,
            "content-type": "application/json",
            ...(session ? { "x-mpp-session": session } : {}),
          },
          body: JSON.stringify(body),
        }),
      );
      if (erreurs.length) throw new Error(erreurs.shift());
      return { ...await r.json(), status: r.status };
    };
    async function preuve(j, ok = true) {
      const verificateur = alea();
      const depart = await traiter(
        new Request(racine + "depart?onglet=" + h(verificateur)),
      );
      const rep = await retourSigne(traiter, j, depart);
      if (erreurs.length) throw new Error(erreurs.shift());
      const lieu = new URL(rep.headers.get("location"));
      assert.ok(
        lieu.origin === siteMPP && !lieu.search && lieu.pathname === "/",
      );
      const ticket = lieu.hash.slice("#mpp-wg=".length);
      assert.equal(/^[a-f0-9]{64}$/.test(ticket), ok);
      assert.ok(rep.headers.get("set-cookie").includes("Max-Age=0"));
      return { ticket, verificateur };
    }
    const connexion = async (j, ancienCode) =>
      post("ouvrir", { ...await preuve(j), ancienCode });
    const session = async (j) => {
      const r = await connexion(j);
      assert.equal(r.etat, "actif");
      assert.ok(r.session);
      return r.session;
    };
    const moi = (s) => post("moi", {}, s);
    const file = async (s) => (await post("file", {}, s)).dossiers;
    const demande = async (s, j) => {
      const d = (await file(s)).find((x) => x.pseudo === j.nom);
      assert.ok(d, "Dossier disponible pour un supérieur");
      return { dossier: d.dossier, revision: d.revision, accord: true };
    };
    const decider = (s, d) => post("decider", d, s);
    const profil = (j) =>
      une(
        "select j.id,j.roles,j.statut,l.etat,l.grade,l.revision,l.wot " +
          "from public.joueurs j left join mpp_wg.liens l on l.joueur=j.id where lower(j.pseudo)=lower($1)",
        [j.nom],
      );
    const verifier = await reconstruirePhaseSix(db);
    await fichier(
      db,
      "supabase/tests/maintenance/00_simuler_planificateur.sql",
    );
    await fichier(
      db,
      "supabase/maintenance/20261218170304_mpp_maintenance_write_guard.sql",
    );
    await lire("select mpp_maintenance.piloter('fermer')");
    await fichier(db, migration);
    await verifier();
    await t.test("Arrêt sans maintenance ou avec un droit de colonne résiduel, sans retrait partiel", async () => {
      const refuserLot = async () => {
        await assert.rejects(fichier(db, fermeture), /P0001/);
        await db.exec("rollback");
        const [droits] = await lire(`select count(*)::int as nombre from pg_proc
          where pronamespace='public'::regnamespace and prosecdef
          and has_function_privilege('anon',oid,'execute')
          and has_function_privilege('authenticated',oid,'execute')`);
        assert.equal(droits.nombre, 7);
      };
      await lire("select mpp_maintenance.piloter('ouvrir')");
      await refuserLot();
      await lire("select mpp_maintenance.piloter('fermer')");
      await lire("grant select(pseudo) on public.joueurs to anon");
      await refuserLot();
      await lire("revoke select(pseudo) on public.joueurs from anon");
    });
    await t.test("Ouverture sans tâches interdite avant la fermeture des anciennes RPC", async () => {
      await assert.rejects(fichier(db, ouvertureSansTaches), /P0001/);
      await db.exec("rollback");
      await lire("select mpp_maintenance.verifier_pause()");
      assert.equal((await une("select mpp_wg.disponible() as ouvert")).ouvert, false);
    });
    await t.test("Fermeture des sept RPC, rejeu, ouverture et retour en maintenance sans relancer les tâches", async () =>
      verifierRetrait(lire, chemin => fichier(db, chemin)));
    const scenario = async (n, f) => {
      let passe = false;
      await t.test(n, async () => {
        await f();
        passe = true;
      });
      if (!passe) throw new Error("Étape interrompue : " + n);
    };
    await scenario(
      "Installation sous verrou sans altérer les 13 tables, RLS et privilèges séparés",
      async () => {
        assert.equal(
          (await une("select cardinality(mpp_maintenance.cibles()) n")).n,
          16,
        );
        assert.equal(
          (await traiter(new Request(racine + "depart?onglet=" + alea())))
            .status,
          503,
        );
        assert.equal(
          (await une(
            "select count(*)::int n from pg_class where relnamespace='mpp_wg'::regnamespace and relrowsecurity",
          )).n,
          3,
        );
        for (const role of ["anon", "authenticated", "service_role"]) {
          const p = await une(
            "select has_schema_privilege($1,'mpp_wg','usage') or exists(" +
              "select from pg_class where relnamespace='mpp_wg'::regnamespace and relkind='r' and " +
              "has_table_privilege($1,oid,'select,insert,update,delete,truncate')) or exists(select from pg_proc " +
              "where pronamespace='mpp_wg'::regnamespace and has_function_privilege($1,oid,'execute')) as acces",
            [role],
          );
          assert.equal(p.acces, false);
        }
        await assert.rejects(
          db.query("delete from mpp_wg.liens"),
          (e) => e.code === "PT503",
        );
        await assert.rejects(preparer(), /Désignation impossible/);
        await assert.rejects(preparer({ db: {} }), /Désignation impossible/);
        await fichier(db, "supabase/postdeploy-migrations/20261224133134_alpha_0_13_0_notifications_privees.sql");
        await fichier(db, "supabase/postdeploy-migrations/20261224142759_alpha_0_13_0_wargaming_seul.sql");
        await fichier(db, "supabase/postdeploy-migrations/20261227180825_alpha_0_15_0_couleur_compte.sql");
        await lire("select mpp_maintenance.piloter('ouvrir')");
      },
    );
    let chef, second, officier, strateur, soldat;
    const ancien = alea();
    await scenario(
      "Un ticket périmé, un changement de clan au dépôt ou un mauvais onglet ne créent aucune fiche",
      async () => {
        const essai = joueur(15, 9);
        const p = await preuve(essai);
        await lire(
          "update mpp_wg.preuves set cree=clock_timestamp()-interval '2 minutes' where compte=$1",
          [essai.n],
        );
        assert.equal((await post("ouvrir", p)).status, 403);
        const suivant = await preuve(essai);
        assert.equal(
          (await post("ouvrir", { ...suivant, verificateur: alea() })).status,
          403,
        );
        essai.rang = 0;
        assert.equal((await post("ouvrir", suivant)).status, 403);
        assert.ok(!await profil(essai));
      },
    );
    await scenario(
      "Un adjoint ou un dossier sans preuve récente ne peuvent pas devenir le premier responsable",
      async () => {
        assert.equal((await connexion(adjoint)).etat, "attente");
        await assert.rejects(preparer(), /Désignation impossible/);
        assert.equal((await connexion(commandant)).etat, "attente");
        await lire(
          "update mpp_wg.preuves set cree=clock_timestamp()-interval '6 minutes' where compte=$1",
          [commandant.n],
        );
        await assert.rejects(preparer(), /Désignation impossible/);
        assert.equal((await connexion(commandant)).etat, "attente");
        await assert.rejects(preparer({ clan: clan + 1 }), /Désignation impossible/);
      },
    );
    await scenario(
      "Deux dossiers de commandant bloquent le choix au lieu de choisir le premier arrivé",
      async () => {
        await lire("begin");
        try {
          assert.equal((await connexion(joueur(19, 1))).etat, "attente");
          await assert.rejects(preparer(), /Désignation impossible/);
        } finally {
          await lire("rollback");
        }
      },
    );
    await scenario(
      "L’accord séparé est indispensable, nominatif, éphémère et utilisable une seule fois",
      async () => {
        const essai = await preparer();
        assert.equal(essai.pseudo, commandant.nom);
        assert.equal(essai.grade, "Commandant");
        await assert.rejects(essai.confirmer(), /Désignation impossible/);
        await assert.rejects(confirmer(essai), /Désignation impossible/);
        const refus = await preparer();
        await assert.rejects(refus.confirmer({ accord: false, reference: refus.reference }));
        const autre = await preparer();
        await assert.rejects(autre.confirmer({ accord: true, reference: essai.reference }));
        let avance = 0;
        const perime = await preparer({ maintenant: () => Date.now() + avance });
        avance = 120001;
        await assert.rejects(confirmer(perime), /Désignation impossible/);
        assert.equal((await profil(commandant)).grade, 11);
      },
    );
    await scenario(
      "Nouveau contrôle signé obligatoire après accord, sans promotion si panne, départ ou modification",
      async () => {
        for (const [cle, valeur] of [["invalide", true], ["panne", true], ["rang", 2], ["rang", 0]]) {
          const apercu = await preparer();
          const avant = commandant[cle];
          commandant[cle] = valeur;
          await assert.rejects(confirmer(apercu), /Désignation impossible/);
          commandant[cle] = avant;
        }
        await assert.rejects(preparer({ consulter: async () => ({
          clan, rang: 1, date: Date.now() - 31000,
        }) }));
        const ancienDossier = await preparer();
        await lire("update mpp_wg.liens set dossier=gen_random_uuid() where compte=$1", [commandant.n]);
        await assert.rejects(confirmer(ancienDossier), /Désignation impossible/);
        const gele = await preparer();
        await lire("select mpp_maintenance.piloter('fermer')");
        await assert.rejects(confirmer(gele), /Désignation impossible/);
        await lire("select mpp_maintenance.piloter('ouvrir')");
        assert.equal((await profil(commandant)).statut, "Inactif");
      },
    );
    await scenario(
      "Console séparée, exclusion personnelle, annulation et refus de réutiliser une décision",
      async () => {
        const personnel = Number((await profil(adjoint)).id);
        const parametres = { db, lire, banc, clan, consulter };
        const examiner = { action: "examinerPremier" };
        const soi = await simulationDirection({ ...parametres, exclure: Number((await profil(commandant)).id) });
        assert.notEqual((await soi.appeler(examiner)).etat, "apercuEssai");
        await soi.fermer();
        const { appeler, sansEssai, sansPreuve, fermer } = await simulationDirection({ ...parametres, exclure: personnel });
        try {
          assert.equal((await sansEssai(examiner)).etat, "refus");
          assert.equal((await sansPreuve(examiner)).etat, "refus");
          assert.equal((await appeler({ ...examiner, pseudo: adjoint.nom })).etat, "refus");
          assert.equal((await appeler({ action: "file" })).essaiPremier, true);
          const d = await appeler(examiner);
          assert.equal(d.etat, "apercuEssai");
          assert.equal(d.pseudo, commandant.nom);
          assert.deepEqual(Object.keys(d).sort(), ["etat","fin","pseudo","reference"]);
          const choix = { action: "confirmerPremier", reference: d.reference, accord: true };
          assert.equal((await sansPreuve(choix)).etat, "refus");
          assert.equal((await appeler({ ...choix, grade: 1 })).etat, "refus");
          assert.equal((await appeler({ ...choix, accord: false })).etat, "annule");
          assert.equal((await appeler(choix)).etat, "refus");
          const nouveau = await appeler(examiner);
          assert.equal((await appeler(choix)).etat, "refus");
          commandant.rang = 2;
          const change = { ...choix, reference: nouveau.reference };
          assert.notEqual((await appeler(change)).etat, "simulationValidée");
          commandant.rang = 1;
          assert.equal((await appeler(change)).etat, "refus");
          assert.equal((await profil(commandant)).grade, 11);
        } finally {
          commandant.rang = 1;
          await fermer();
        }
      },
    );
    await scenario(
      "Direction Windows · authentification, sélection nominative, accord à usage unique et annulation entre processus",
      async () => {
        const id = await identiteJetable(lire);
        const config = {
          origine, clan, consulter, transaction: banc.config.transaction,
          reserve:h(["mpp-direction-v1",id.titulaire,id.facteur,id.adresse].join(":")),
          verifier:async p=>p===id.ticket?id.claims:null
        };
        const requete = (b, options={})=>creerDecisions({...config,...options})(id.ticket,b);
        const dossiers=(await requete({action:"file"})).dossiers;
        const examiner = {action:"examinerMembre",dossier:dossiers.find(d=>d.pseudo===commandant.nom).dossier};
        try {
          assert.equal((await requete(examiner,{reserve:alea()})).etat,"refus");
          assert.equal((await requete({action:"examinerMembre",joueur:1})).etat,"refus");
          assert.equal((await requete({...examiner,grade:1})).etat,"refus");
          const route = passerellePrivee({...config,verifier:async()=>id.claims});
          const lireFile = async (entetes={}) => route(new Request(origine+"/functions/v1/mpp-direction-session/direction",{
            method:"POST",body:'{"action":"file"}',headers:{"content-type":"application/json","content-length":"17",
              authorization:"Bearer "+id.ticket+".a.b",...entetes}
          }));
          assert.equal((await lireFile({origin:siteMPP})).status,403);
          const web={origin:siteMPP,"x-mpp-direction":"web"};
          const acces=await lireFile(web);
          assert.equal(acces.status,200);
          assert.equal(acces.headers.get("access-control-allow-origin"),siteMPP);
          assert.equal(acces.headers.has("access-control-allow-credentials"),false);
          assert.equal((await lireFile({...web,cookie:"essai"})).status,403);
          assert.equal((await lireFile({...web,"x-mpp-session":id.ticket})).status,403);
          const autre=await lireFile({...web,origin:siteMPP+".invalid"});
          assert.equal(autre.status,403);
          assert.equal(autre.headers.has("access-control-allow-origin"),false);
          const prevol=(origineWeb,methode="POST",plus="")=>route(new Request(origine+"/functions/v1/mpp-direction-session/direction",{
            method:"OPTIONS",headers:{origin:origineWeb,"access-control-request-method":methode,
              "access-control-request-headers":"apikey,authorization,content-type,x-mpp-direction"+plus}
          }));
          assert.equal((await prevol(siteMPP)).status,204);
          assert.equal((await prevol(siteMPP,"PUT")).status,403);
          assert.equal((await prevol(siteMPP,"POST",",x-mpp-session")).status,403);
          assert.equal((await prevol("null")).status,403);
          assert.equal((await lireFile({"x-mpp-direction":"web"})).status,403);
          const tableau = await route(new Request(origine+"/functions/v1/mpp-direction-session/direction",{
            method:"POST",body:'{"action":"tableau"}',
            headers:{...web,"content-type":"application/json",authorization:"Bearer "+id.ticket+".a.b"}
          }));
          assert.equal(tableau.headers.get("access-control-allow-origin"),siteMPP);
          assert.equal((await tableau.json()).etat,"file");
          const stats=await requete({action:"tableau"});
          assert.equal(stats.etat,"file");
          const delai = stats.dossiers.find(j => j.pseudo === commandant.nom).finPreuve - stats.maintenant;
          assert.ok(delai > 0 && delai <= 300000);
          assert.deepEqual(stats.renouveler, []);
          assert.deepEqual(Object.keys(stats.bilan).sort(),["actifs","lies","ouvertes"]);
          assert.ok(Array.isArray(stats.dates)&&stats.dates.length<=5);
          assert.equal((await requete({action:"tableau",compte:1})).etat,"refus");
          assert.equal((await lireFile({cookie:"interdit"})).status,403);
          assert.equal((await lireFile({"content-length":"513"})).status,403);
          assert.equal((await (await lireFile()).json()).etat,"file");
          const d = await requete(examiner);
          assert.equal(d.etat,"apercu");
          assert.equal(d.pseudo,commandant.nom);
          const action={action:"confirmerMembre",reference:d.reference,accord:false};
          assert.equal((await requete(action)).etat,"annule");
          assert.equal((await requete({...action,accord:true})).etat,"refus");
          const suivant=await requete(examiner);
          const validation={...action,reference:suivant.reference,accord:true};
          assert.equal((await requete(validation,{consulter:async()=>null})).etat,"indisponible");
          assert.equal((await requete(validation)).etat,"refus");
          const perime=await requete(examiner);
          await lire("update app_private.admin_operations set expire_a=clock_timestamp()-interval '1 second' where operation_id=$1",[perime.reference]);
          assert.equal((await requete({...validation,reference:perime.reference})).etat,"refus");
          assert.equal((await profil(commandant)).grade,11);
          await lire("select mpp_maintenance.piloter('fermer')");
          assert.equal((await requete(examiner)).etat,"maintenance");
          await lire("select mpp_maintenance.piloter('ouvrir')");
        } finally { await id.fermer(); }
      }
    );
    await scenario(
      "Révocation du second facteur pendant la dernière vérification du commandant",
      async () => {
        let lectures = 0;
        const { appeler, fermer } = await simulationDirection({
          db, lire, banc, clan, exclure: Number((await profil(adjoint)).id),
          consulter: async (...args) => {
            if (++lectures === 2) await lire("update auth.mfa_factors set status='unverified'");
            return consulter(...args);
          }
        });
        try {
          const examen = await appeler({ action: "examinerPremier" });
          assert.equal(examen.etat, "apercuEssai");
          const rep = await appeler({ action: "confirmerPremier", reference: examen.reference, accord: true });
          assert.equal(lectures, 2);
          assert.equal(rep.etat, "refus");
          assert.equal((await profil(commandant)).statut, "Inactif");
          assert.equal((await une("select count(*)::int n from mpp_wg.decisions where motif='validation'")).n, 0);
        } finally {
          await fermer();
        }
      },
    );
    await scenario(
      "Une erreur d’audit annule toute la désignation, puis un seul accord concurrent aboutit sans session",
      async () => {
        await lire("alter table mpp_wg.decisions add constraint simuler_erreur check (motif <> 'validation')");
        await assert.rejects(confirmer(await preparer()), (e) => e.code === "23514");
        await lire("alter table mpp_wg.decisions drop constraint simuler_erreur");
        assert.equal((await profil(commandant)).grade, 11);
        assert.equal((await profil(commandant)).statut, "Inactif");
        const a = await preparer(), b = await preparer();
        const resultats = await Promise.allSettled([confirmer(a), confirmer(b)]);
        assert.equal(resultats.filter((r) => r.status === "fulfilled").length, 1);
        assert.equal((await profil(commandant)).roles, "Officier");
        assert.equal((await une("select count(*)::int n from mpp_wg.decisions " +
          "where motif='validation' and officier is null and apres=1")).n, 1);
        assert.equal(
          (await une("select count(*)::int n from app_private.sessions where revoque_a is null")).n, 0,
        );
        await assert.rejects(preparer(), /Désignation impossible/);
      },
    );
    await scenario(
      "Le départ du seul commandant et son retour ne rouvrent jamais la première désignation",
      async () => {
        await lire("begin");
        try {
          const unique = await session(commandant);
          commandant.rang = 0;
          assert.equal((await moi(unique)).status, 403);
          commandant.rang = 1;
          assert.equal((await connexion(commandant)).etat, "attente");
          assert.equal((await connexion(commandant)).etat, "attente");
          assert.equal((await une("select count(*)::int n from mpp_wg.liens where etat='actif'")).n, 0);
          await assert.rejects(preparer(), /Désignation impossible/);
        } finally {
          commandant.rang = 1;
          await lire("rollback");
        }
      },
    );
    await scenario(
      "Le commandant doit se reconnecter. Les trois grades supérieurs peuvent ensuite valider",
      async () => {
        chef = await session(commandant);
        assert.equal((await moi(chef)).grade, 1);
        for (
          const [j, s] of [[adjoint, chef], [personnel, null], [combat, null]]
        ) {
          const r = await connexion(j);
          assert.equal(r.etat, "attente");
          assert.ok(!r.session);
          assert.equal((await profil(j)).grade, 11);
          const acteur = s ?? (j === personnel ? second : officier);
          const d = await demande(acteur, j);
          assert.equal((await decider(acteur, d)).etat, "validation");
          assert.equal((await decider(acteur, d)).status, 403);
          if (j === adjoint) second = await session(j);
          if (j === personnel) officier = await session(j);
        }
        strateur = await session(combat);
        assert.equal((await moi(strateur)).droits.competitions, true);
        assert.equal((await post("file", {}, strateur)).status, 403);
      },
    );
    await scenario(
      "Wargaming seul, codes interdits et aucun héritage par pseudo",
      async () => {
        await assert.rejects(db.query(
          "insert into public.joueurs(pseudo,roles,statut,code_acces_hash) " +
            "values($1,'SuperAdmin','Actif',app_private.credential_hash($2))",
          [veteran.nom, ancien]), {code:"23514"});
        const p = await preuve(veteran);
        assert.equal((await post("ouvrir", { ...p, verificateur: alea() })).status,403);
        assert.equal((await post("ouvrir", { ...p, ancienCode: ancien })).status,403);
        assert.equal((await connexion(veteran, alea())).status,403);
        assert.ok(!await profil(veteran));
        assert.equal((await post("ouvrir", p)).etat,"attente");
        assert.equal((await post("ouvrir", p)).status,403);
        const initial = await profil(veteran);
        const j = await profil(veteran);
        assert.equal(j.roles, "Réserviste");
        assert.equal(j.statut, "Inactif");
        assert.equal((await connexion(veteran)).etat, "attente");
        const d = await demande(officier, veteran);
        assert.equal((await decider(strateur, d)).status, 403);
        assert.equal((await decider(officier, { ...d, grade: 1 })).status, 403);
        assert.equal((await decider(officier, d)).etat, "validation");
        soldat = await session(veteran);
        const m = await moi(soldat);
        assert.equal(m.grade, 9);
        assert.equal(m.droits.administration, false);
        assert.equal(m.droits.valider, false);
        const ancienAcces = await une(
          "select public.ouvrir_session_joueur_site($1,$2) as reponse",
          [veteran.nom, ancien],
        );
        assert.equal(ancienAcces.reponse.succes, false);
        assert.ok(!ancienAcces.reponse.sessionToken);
        await assert.rejects(
          db.query("select app_private.creer_session($1,'joueur')", [
            initial.id,
          ]),
          (e) => e.code === "42501",
        );
      },
    );
    await scenario(
      "Ni auto-validation, ni pair, ni décision obsolète, ni dossier refusé réactivé par reconnexion",
      async () => {
        assert.equal((await connexion(pair)).etat, "attente");
        assert.ok(!(await file(officier)).some((x) => x.pseudo === pair.nom));
        const d = await demande(second, pair);
        assert.equal((await decider(officier, d)).status, 403);
        const soi = await une(
          "select dossier,revision from mpp_wg.liens where compte=$1",
          [personnel.n],
        );
        assert.equal(
          (await decider(officier, { ...soi, accord: true })).status,
          403,
        );
        assert.equal(
          (await decider(second, { ...d, revision: d.revision + 1 })).status,
          403,
        );
        assert.equal((await connexion(refuse)).etat, "attente");
        assert.equal(
          (await decider(officier, {
            ...await demande(officier, refuse),
            accord: false,
          })).etat,
          "refus_dossier",
        );
        await preuve(refuse, false);
        assert.equal((await profil(refuse)).etat, "refuse");
      },
    );
    await scenario(
      "Les onze grades appliquent les plafonds de droits, Réserviste limité à Discord",
      async () => {
        for (let grade = 1; grade <= 11; grade++) {
          assert.deepEqual(droits(grade), {
            discord: true,
            presence: grade < 11,
            presencesGenerales: grade <= 4,
            competitions: grade <= 4,
            valider: grade <= 3,
            administration: false,
          });
        }
        for (const grade of [5, 6, 7, 8, 9, 10]) {
          const candidat = joueur(20 + grade, grade);
          assert.equal((await connexion(candidat)).etat, "attente");
          assert.equal(
            (await decider(officier, await demande(officier, candidat))).etat,
            "validation",
          );
          const valeur = await session(candidat);
          const vu = await moi(valeur);
          assert.equal(vu.grade, grade);
          assert.deepEqual(vu.droits, droits(grade));
          assert.equal((await post("file", {}, valeur)).status, 403);
        }
        assert.equal((await connexion(nouveau)).etat, "attente");
        assert.equal(
          (await decider(officier, await demande(officier, nouveau))).etat,
          "validation",
        );
        const s = await session(nouveau);
        assert.equal((await moi(s)).droits.presence, false);
        assert.equal((await post("fermer", {}, s)).status, 200);
        assert.equal((await moi(s)).status, 403);
        const expiree = await session(nouveau);
        await lire(
          "update app_private.sessions set inactivite_expire_a=clock_timestamp()-interval '1 second' " +
            "where joueur_id=(select joueur from mpp_wg.liens where compte=$1)",
          [nouveau.n],
        );
        assert.equal((await moi(expiree)).status, 403);
      },
    );
    const joueurs = [null, commandant, adjoint, personnel, combat];
    for (let grade = 5; grade <= 10; grade++) joueurs[grade] = joueur(20 + grade, grade);
    joueurs[11] = nouveau;
    const sessions = [null, chef, second, officier, strateur];
    for (let grade = 5; grade <= 11; grade++) sessions[grade] = await session(joueurs[grade]);
    await verifierActivites({ scenario, post, sessions, joueurs, lire, banc, clan, consulter });
    await scenario(
      "Promotion soumise à un supérieur, rejet sans élévation, rétrogradation immédiate et invalidation",
      async () => {
        veteran.rang = 4;
        assert.equal((await moi(soldat)).status, 403);
        soldat = await session(veteran);
        assert.equal((await moi(soldat)).grade, 9);
        assert.equal((await post("clan", { action: "competitions" }, soldat)).status, 403);
        assert.equal(
          (await decider(officier, {
            ...await demande(officier, veteran),
            accord: false,
          })).etat,
          "rejet_promotion",
        );
        assert.equal((await moi(soldat)).grade, 9);
        veteran.rang = 3;
        assert.equal((await moi(soldat)).status, 403);
        const d = await demande(second, veteran);
        assert.equal((await decider(officier, d)).status, 403);
        assert.equal((await decider(second, d)).etat, "promotion");
        soldat = await session(veteran);
        assert.equal((await moi(soldat)).droits.valider, true);
        assert.equal((await post("clan", { action: "competitions" }, soldat)).status, 200);
        veteran.rang = 10;
        assert.equal((await post("clan", { action: "competitions" }, soldat)).status, 403);
        assert.equal((await moi(soldat)).status, 403);
        assert.equal((await profil(veteran)).grade, 10);
        soldat = await session(veteran);
        assert.equal((await moi(soldat)).droits.valider, false);
        assert.equal((await post("clan", { action: "competitions" }, soldat)).status, 403);
        assert.equal((await post("clan", { action: "planning" }, soldat)).status, 200);
        const accueil = await post("clan", { action: "accueil" }, soldat);
        assert.equal(accueil.status, 200);
        assert.ok(Array.isArray(accueil.jours) && Array.isArray(accueil.historique));
        assert.equal((await post("clan", { action: "accueil", joueur: 1 }, soldat)).status, 422);
      },
    );
    await scenario(
      "Une indisponibilité, une signature invalide et un faux formulaire ne donnent aucun droit",
      async () => {
        veteran.panne = true;
        assert.equal((await post("clan", { action: "planning" }, soldat)).status, 503);
        assert.equal((await moi(soldat)).status, 503);
        veteran.panne = false;
        veteran.rang = 0;
        veteran.invalide = true;
        assert.equal((await moi(soldat)).status, 503);
        assert.equal((await profil(veteran)).etat, "actif");
        veteran.invalide = false;
        veteran.rang = 10;
        assert.equal((await moi(soldat)).grade, 10);
        assert.equal(
          (await post("moi", { compte: commandant.n }, soldat)).status,
          403,
        );
        assert.equal(
          (await post("moi", {}, soldat, "https://autre.invalid")).status,
          403,
        );
        assert.equal(
          (await post("ouvrir", { champ: "x".repeat(1025) })).status,
          403,
        );
      },
    );
    await scenario(
      "Départ pendant une validation, puis départ multi-onglets et retour soumis à nouvelle décision",
      async () => {
        assert.equal((await connexion(sortant)).etat, "attente");
        const d = await demande(officier, sortant);
        sortant.rang = 0;
        assert.equal((await decider(officier, d)).status, 403);
        assert.equal((await profil(sortant)).etat, "absent");
        const autre = await session(veteran);
        const p = await preuve(veteran);
        veteran.rang = 0;
        assert.equal((await moi(soldat)).status, 403);
        assert.equal((await moi(autre)).status, 403);
        const j = await profil(veteran);
        assert.equal(j.statut, "Inactif");
        assert.equal(j.grade, 11);
        assert.equal(j.etat, "absent");
        assert.equal(
          (await une(
            "select count(*)::int n from app_private.sessions where joueur_id=$1 and revoque_a is null",
            [j.id],
          )).n,
          0,
        );
        veteran.rang = 10;
        assert.equal((await post("ouvrir", p)).status, 403);
        assert.equal((await connexion(veteran)).etat, "attente");
        assert.equal((await moi(soldat)).status, 403);
        assert.equal(
          (await decider(officier, await demande(officier, veteran))).etat,
          "validation",
        );
        assert.equal((await moi(await session(veteran))).grade, 10);
        assert.equal((await moi(autre)).status, 403);
      },
    );
    await scenario(
      "L’officier qui quitte le clan perd son droit de décision. La maintenance bloque toutes les routes",
      async () => {
        const d = await demande(second, pair);
        adjoint.rang = 0;
        assert.equal((await decider(second, d)).status, 403);
        assert.equal((await profil(pair)).etat, "attente");
        await lire("select mpp_maintenance.piloter('fermer')");
        assert.equal((await moi(chef)).status, 503);
        assert.equal((await post("file", {}, chef)).status, 503);
        assert.equal((await post("clan", { action: "discord" }, chef)).status, 503);
        await lire("select mpp_maintenance.integrite()");
        await lire("select mpp_maintenance.verifier_pause()");
      },
    );
  } finally {
    await db.close();
  }
});

// Le compte Auth est distinct. Aucune ancienne fiche joueur ne sert de justificatif.
test("Direction privée · validation d'un soldat avant le commandant, sans fiche propriétaire obligatoire",async()=>{
  const db=await baseJetableVide(true);
  try{
    const lire=async(q,p=[]) => (await db.query(q,p)).rows;
    const verifier=await reconstruirePhaseSix(db);
    await fichier(db,"supabase/tests/maintenance/00_simuler_planificateur.sql");
    await fichier(db,"supabase/maintenance/20261218170304_mpp_maintenance_write_guard.sql");
    await lire("select mpp_maintenance.piloter('fermer')");
    await fichier(db,migration);
    await verifier();
    await fichier(db,fermeture);
    await fichier(db,"supabase/postdeploy-migrations/20261224133134_alpha_0_13_0_notifications_privees.sql");
    await fichier(db,"supabase/postdeploy-migrations/20261224142759_alpha_0_13_0_wargaming_seul.sql");
    await fichier(db, "supabase/postdeploy-migrations/20261227180825_alpha_0_15_0_couleur_compte.sql");
    await fichier(db,ouvertureSansTaches);
    const banc=activitesJetables(db);
    const id=await identiteJetable(lire);
    const f=fournisseursFictifs(),membre=f.joueur(31,9);
    const configuration={
      origine,clan:f.clan,consulter:f.consulter,transaction:banc.config.transaction,
      reserve:h(["mpp-direction-v1",id.titulaire,id.facteur,id.adresse].join(":")),
      verifier:async p=>p===id.ticket?id.claims:null
    };
    const agir=b=>creerDecisions(configuration)(id.ticket,b);
    assert.deepEqual((await agir({action:"file"})).dossiers,[]);
    const api=creerComptes({origine,clan:f.clan,lire,consulter:f.consulter,envoyer:f.envoyer,...banc.config});
    const verificateur=alea();
    const depart=await api(new Request(racine+"depart?onglet="+h(verificateur)));
    const retour=await retourSigne(api,membre,depart);
    const ticket=new URL(retour.headers.get("location")).hash.slice(8);
    const r=await api(new Request(racine+"ouvrir",{method:"POST",
      headers:{origin:siteMPP,"content-type":"application/json"},body:JSON.stringify({ticket,verificateur})}));
    assert.equal((await r.json()).etat,"attente");
    const [profil]=(await agir({action:"file"})).dossiers;
    assert.equal(profil.pseudo,membre.nom);
    const examiner={action:"examinerMembre",dossier:profil.dossier};
    const confirmer=d=>agir({action:"confirmerMembre",reference:d.reference,accord:true});
    const a=await agir(examiner);
    assert.equal(a.grade,9);
    membre.rang=3;
    assert.equal((await confirmer(a)).etat,"indisponible");
    membre.rang=9;
    assert.equal((await confirmer(a)).etat,"refus");
    const b=await agir(examiner);
    assert.equal((await confirmer(b)).etat,"valide");
    assert.equal((await confirmer(b)).etat,"refus");
    assert.equal((await lire("select grade from mpp_wg.liens where etat='actif'"))[0].grade,9);
    assert.equal((await lire("select count(*)::int as n from mpp_wg.decisions where motif='validation' and officier is null"))[0].n,1);
    assert.deepEqual((await agir({action:"file"})).dossiers,[]);
    await id.fermer();
  }finally{await db.close();}
});
