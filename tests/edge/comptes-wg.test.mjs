import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomInt } from "node:crypto";
import {
  baseJetableVide,
  fichier,
  reconstruirePhaseSix,
} from "../preproduction/base.mjs";
import { creerComptes, droits } from "../../supabase/wargaming/comptes.ts";
import { nomComptes, siteMPP } from "../../supabase/wargaming/controle.ts";
import { consulterOvh } from "../../supabase/wargaming/liaison.ts";

const origine = "https://" + "a".repeat(20) + ".supabase.co";
const racine = origine + "/functions/v1/" + nomComptes + "/";
const ns = "http://specs.openid.net/auth/2.0",
  op = "https://eu.wargaming.net/id/openid/";
const alea = () => randomBytes(32).toString("hex");
const h = (s) => createHash("sha256").update(s).digest("hex");
const migration =
  "supabase/postdeploy-migrations/20261223195004_alpha_0_13_0_comptes_wargaming.sql";
const roles = [
  "",
  "commander",
  "executive_officer",
  "personnel_officer",
  "combat_officer",
  "intelligence_officer",
  "quartermaster",
  "recruitment_officer",
  "junior_officer",
  "private",
  "recruit",
  "reservist",
];
const clan = randomInt(1000000, 2000000);
const base = randomInt(10000000, 20000000);
const profils = new Map();
const joueur = (n, rang) => {
  const j = { n: base + n, rang, nom: "EssaiMPP_" + n };
  profils.set(j.n, j);
  return j;
};
const commandant = joueur(1, 1),
  adjoint = joueur(2, 2),
  personnel = joueur(3, 3),
  combat = joueur(4, 4),
  veteran = joueur(5, 9),
  pair = joueur(6, 3),
  nouveau = joueur(7, 11),
  refuse = joueur(8, 10),
  sortant = joueur(9, 8);
const secret = randomBytes(32);
const mac = (sens, texte) =>
  createHmac("sha256", secret).update("mpp/v1/" + sens + "\n" + texte).digest(
    "hex",
  );
const consulter = consulterOvh(clan, secret.toString("hex"), async (s, m) => {
  if (m !== mac("demande", s)) throw new Error("Canal");
  const [, date, id, n, c] = JSON.parse(s);
  const j = profils.get(n);
  if (!j || j.panne) throw new Error("Indisponible");
  const texte = JSON.stringify([
    id,
    date,
    n,
    c,
    j.rang ? "-MPP1" : "hors_clan",
    j.rang ? roles[j.rang] : null,
  ]);
  return { texte, signature: j.invalide ? alea() : mac("reponse", texte) };
});
const envoyer = async (url, options) => {
  if (
    url === op && options.body.get("openid.mode") === "check_authentication"
  ) {
    return new Response("ns:" + ns + "\nis_valid:true\n");
  }
  if (
    options.method !== "GET" || !url.startsWith("https://eu.wargaming.net/id/")
  ) throw new Error("Destination");
  return new Response(
    '<xrds:XRDS xmlns:xrds="xri://$xrds" xmlns="xri://$xrd*($v*2.0)"><XRD>' +
      "<Service><Type>" + ns + "/signon</Type><URI>" + op +
      "</URI></Service></XRD></xrds:XRDS>",
    { headers: { "content-type": "application/xrds+xml" } },
  );
};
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
    const traiter = creerComptes({ origine, clan, lire, consulter, envoyer });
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
      assert.equal(depart.status, 303);
      const cookie = depart.headers.get("set-cookie").split(";")[0];
      const retour = new URL(
        new URL(depart.headers.get("location")).searchParams.get(
          "openid.return_to",
        ),
      );
      const identite = "https://eu.wargaming.net/id/" + j.n + "-" + j.nom + "/";
      const assertion = {
        ns,
        mode: "id_res",
        op_endpoint: op,
        return_to: retour.href,
        claimed_id: identite,
        identity: identite,
        assoc_handle: alea(),
        sig: alea(),
        signed:
          "op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle",
        response_nonce: new Date().toISOString().slice(0, 19) + "Z" + alea(),
      };
      for (const [k, v] of Object.entries(assertion)) {
        retour.searchParams.set("openid." + k, v);
      }
      const rep = await traiter(new Request(retour, { headers: { cookie } }));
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
      "Seul le commandant fictif est initialisé hors parcours. Les trois grades supérieurs peuvent valider",
      async () => {
        assert.equal((await connexion(commandant)).etat, "attente");
        await lire(
          "update mpp_wg.liens set etat='actif',grade=1 where compte=$1",
          [commandant.n],
        );
        await lire(
          "update public.joueurs set statut='Actif',roles='Officier' where pseudo=$1",
          [commandant.nom],
        );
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
      "Reprise d’une ancienne fiche privilégiée, aucune reprise de droits ni session historique",
      async () => {
        const initial = await une(
          "insert into public.joueurs(pseudo,roles,statut,code_acces_hash) " +
            "values($1,'SuperAdmin','Actif',app_private.credential_hash($2)) returning id",
          [veteran.nom, ancien],
        );
        const p = await preuve(veteran);
        assert.equal(
          (await post("ouvrir", { ...p, verificateur: alea() })).status,
          403,
        );
        assert.equal((await post("ouvrir", p)).etat, "preuve_requise");
        assert.equal(
          (await post("ouvrir", { ...p, ancienCode: ancien })).status,
          403,
        );
        assert.equal((await connexion(veteran, alea())).status, 403);
        assert.equal((await profil(veteran)).roles, "SuperAdmin");
        assert.equal((await connexion(veteran, ancien)).etat, "attente");
        const j = await profil(veteran);
        assert.equal(j.id, initial.id);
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
    await scenario(
      "Promotion soumise à un supérieur, rejet sans élévation, rétrogradation immédiate et invalidation",
      async () => {
        veteran.rang = 4;
        assert.equal((await moi(soldat)).status, 403);
        soldat = await session(veteran);
        assert.equal((await moi(soldat)).grade, 9);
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
        veteran.rang = 10;
        assert.equal((await moi(soldat)).status, 403);
        assert.equal((await profil(veteran)).grade, 10);
        soldat = await session(veteran);
        assert.equal((await moi(soldat)).droits.valider, false);
      },
    );
    await scenario(
      "Une indisponibilité, une signature invalide et un faux formulaire ne donnent aucun droit",
      async () => {
        veteran.panne = true;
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
        await lire("select mpp_maintenance.integrite()");
        await lire("select mpp_maintenance.verifier_pause()");
      },
    );
  } finally {
    await db.close();
  }
});
