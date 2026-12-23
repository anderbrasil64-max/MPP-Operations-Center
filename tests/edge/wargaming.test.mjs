import assert from "node:assert/strict";
import { randomBytes, randomInt } from "node:crypto";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { controleClan } from "../preproduction/wargaming/clan.ts";
import { preparerConstat } from "../preproduction/wargaming/adhesion.ts";
import { qualifierInscription } from "../preproduction/wargaming/qualification.mjs";
import {
  liaisonOvh,
  transportOvh,
} from "../preproduction/wargaming/liaison.ts";
import { createHmac } from "node:crypto";
import {
  creerControle,
  creerPointEntree,
  nomFonction,
} from "../preproduction/wargaming/controle.ts";

const origine = "https://" + "a".repeat(20) + ".supabase.co";
test("Clan simulé – seul le numéro de clan du compte signé est recevable", async () => {
  const clan = randomInt(1000, 9000);
  const membre = (n) => ({
    account_id: n,
    clan: { clan_id: clan, tag: "ESSAI" },
  });
  const ok = (data) => ({ status: "ok", data });
  const p = await parcours({
    verifierMembre: controleClan(clan, async (n) => ok({ [n]: membre(n) })),
  });
  assert.equal((await p.soumettre()).status, 303);
  for (
    const reponse of [
      (n) => ok({ [n]: null }),
      (n) => ok({ [n]: membre(n + 1) }),
      (n) => ok({ [n + 1]: membre(n) }),
      (n) => ok({ [n]: membre(n), [n + 1]: membre(n + 1) }),
      (n) => ok({ [n]: { account_id: n, clan: { tag: "ESSAI" } } }),
      (n) =>
        ok({
          [n]: { account_id: n, clan: { clan_id: clan + 1, tag: "ESSAI" } },
        }),
      (n) => ok({ [n]: { account_id: n, clan: { clan_id: String(clan) } } }),
      (n) => ({ status: "error", data: { [n]: membre(n) } }),
    ]
  ) {
    const essai = await parcours({
      verifierMembre: controleClan(clan, async (n) => reponse(n)),
    });
    await refuse(essai);
  }
  assert.equal(
    await controleClan(0, async () => assert.fail())(p.numero),
    false,
  );
});
const racine = origine + "/functions/v1/" + nomFonction + "/";
test("Passerelle – le retour reste sur l’origine configurée, jamais sur celle des en-têtes", async () => {
  const service = creerPointEntree({ origine, ouverture: Date.now() });
  const interne = "http://interne.invalid/" + nomFonction + "/";
  for (const prefixe of [interne, racine]) {
    const rep = await service(
      new Request(prefixe + "depart", {
        headers: {
          "X-Forwarded-Host": "autre.invalid",
          "X-Forwarded-Proto": "http",
        },
      }),
    );
    assert.equal(rep.status, 303);
    const url = new URL(rep.headers.get("location"));
    const retour = new URL(url.searchParams.get("openid.return_to"));
    assert.equal(retour.origin + retour.pathname, racine + "retour");
    const annulation = await service(
      new Request(prefixe + "retour" + retour.search + "&openid.mode=cancel", {
        headers: { cookie: rep.headers.get("set-cookie").split(";")[0] },
      }),
    );
    assert.equal(annulation.headers.get("location"), racine + "refus/reponse");
  }
  assert.equal(
    (await service(new Request(interne + "depart", { method: "POST" }))).status,
    400,
  );
  assert.equal(
    (await service(new Request("http://interne.invalid/autre/depart"))).status,
    400,
  );
  const eteint = creerPointEntree({ origine: "", ouverture: Date.now() });
  assert.equal((await eteint(new Request(interne + "depart"))).status, 410);
});
const ns = "http://specs.openid.net/auth/2.0";
const op = "https://eu.wargaming.net/id/openid/";
const type = "application/xrds+xml";
const choisir = () => randomBytes(18).toString("base64url");
const parametres = [
  "op_endpoint",
  "claimed_id",
  "identity",
  "return_to",
  "response_nonce",
  "assoc_handle",
];
const xml =
  '<xrds:XRDS xmlns:xrds="xri://$xrds" xmlns="xri://$xrd*($v*2.0)"><XRD>' +
  '<Service priority="0"><Type>' + ns + "/signon</Type><URI>" + op +
  "</URI></Service></XRD></xrds:XRDS>";
function fournisseur(message) {
  return new Response("ns:" + ns + "\nis_valid:" + message + "\n");
}

const extension = {
  "ns.pape": "http://specs.openid.net/extensions/pape/1.0",
  "pape.auth_policies": "http://schemas.openid.net/pape/policies/2007/06/none",
  "pape.auth_level.ns.nist":
    "http://csrc.nist.gov/publications/nistpubs/800-63/SP800-63V1_0_2.pdf",
  "pape.auth_level.nist": "1",
};
function signerExtension(p) {
  for (const [k, v] of Object.entries(extension)) p.set("openid." + k, v);
  p.set(
    "openid.signed",
    [...parametres, "mode", "ns", "signed", ...Object.keys(extension)].sort()
      .join(","),
  );
}
function profilEU(compte) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + xml
    .replace("<URI>", "<Type>http://openid.net/signon/1.0</Type>\n<URI>")
    .replace("</Service>", "<LocalID>" + compte + "</LocalID></Service>");
}
function documentEU(source) {
  return new Response(source, {
    headers: { "content-type": type + "; charset=utf-8" },
  });
}
test("OpenID EU – la réponse PAPE complète est transmise au fournisseur sans perte", async () => {
  const p = await parcours({
    decouverte: () => documentEU(profilEU(p.compte)),
  });
  signerExtension(p.retour.searchParams);
  assert.equal((await p.soumettre()).status, 303);
  const transmis = p.appels[0].options.body;
  for (const [k, v] of Object.entries(extension)) {
    assert.equal(transmis.get("openid." + k), v);
  }
  assert.equal(
    transmis.get("openid.signed"),
    p.retour.searchParams.get("openid.signed"),
  );
  assert.equal(p.appels[1].cible, p.compte);
});
test("OpenID EU – PAPE doit rester complet, signé et conforme au profil accepté", async () => {
  for (
    const alterer of [
      (a) => a.set("openid.signed", parametres.join(",")),
      (a) => a.set("openid.ns.pape", "https://autre.invalid/"),
      (a) => a.delete("openid.pape.auth_level.ns.nist"),
      (a) => a.set("openid.pape.auth_level.ns.nist", "https://autre.invalid/"),
      (a) => a.set("openid.pape.auth_level.nist", "5"),
      (a) => a.append("openid.ns.pape", extension["ns.pape"]),
      (a) => a.set("openid.pape.auth_policies", "inconnue"),
      (a) =>
        a.set(
          "openid.pape.auth_policies",
          extension["pape.auth_policies"] + " " +
            extension["pape.auth_policies"].replace("none", "multi-factor"),
        ),
      (a) => a.append("openid.pape.role", "admin"),
    ]
  ) {
    const p = await parcours();
    signerExtension(p.retour.searchParams);
    alterer(p.retour.searchParams);
    await refuse(p);
    assert.equal(p.appels.length, 0);
  }
});
test("OpenID EU – le niveau PAPE ne remplace jamais la vérification de signature", async () => {
  const p = await parcours({ verification: () => fournisseur("false") });
  signerExtension(p.retour.searchParams);
  p.retour.searchParams.set("openid.pape.auth_level.nist", "4");
  await refuse(p);
  assert.equal(p.appels.length, 1);
});
test("OpenID EU – pas de repli sur 1.0, de délégation ni de changement de fournisseur", async () => {
  for (
    const modifier of [
      (x) => x.replace("<Type>" + ns + "/signon</Type>", ""),
      (x) => x.replace("JoueurEssai", "AutreCompte"),
      (x) => x.replace(op, "https://autre.invalid/"),
      (x) =>
        x.replace("http://openid.net/signon/1.0", "https://autre.invalid/"),
      (x) => x.replace("<XRD>", "<XRD><Service>"),
    ]
  ) {
    const p = await parcours({
      decouverte: () => documentEU(modifier(profilEU(p.compte))),
    });
    signerExtension(p.retour.searchParams);
    await refuse(p);
    assert.equal(p.appels.length, 2);
  }
});

async function parcours(
  { verifierMembre, verification, decouverte, age = 0, joueur } = {},
) {
  const ouverture = Date.now() - age;
  let instant = ouverture + age;
  const numero = joueur ?? randomInt(10000000, 20000000);
  const compte = "https://eu.wargaming.net/id/" + numero + "-JoueurEssai/";
  const appels = [];
  const envoyer = async (cible, options) => {
    appels.push({ cible, options });
    if (cible === op) {
      return verification ? verification(options) : fournisseur("true");
    }
    if (cible === compte) {
      return decouverte
        ? decouverte()
        : new Response(xml, { headers: { "content-type": type } });
    }
    throw new Error("Destination interdite");
  };
  const executer = creerControle({
    origine,
    ouverture,
    maintenant: () => instant,
    envoyer,
    verifierMembre,
  });
  const debut = await executer(new Request(racine + "depart"));
  assert.equal(debut.status, 303);
  const cookie = debut.headers.get("set-cookie").split(";")[0];
  const demande = new URL(debut.headers.get("location"));
  const retour = new URL(demande.searchParams.get("openid.return_to"));
  const identifiant = new Date(instant).toISOString().slice(0, 19) + "Z" +
    choisir();
  const champs = {
    ns,
    mode: "id_res",
    op_endpoint: op,
    return_to: retour.href,
    claimed_id: compte,
    identity: compte,
    assoc_handle: choisir(),
    sig: choisir(),
    signed: parametres.join(","),
    response_nonce: identifiant,
  };
  for (const [k, v] of Object.entries(champs)) {
    retour.searchParams.set("openid." + k, v);
  }
  const soumettre = (c = cookie) =>
    executer(new Request(retour, { headers: { cookie: c } }));
  return {
    debut,
    cookie,
    numero,
    compte,
    demande,
    retour,
    soumettre,
    executer,
    appels,
    avancer: (n) => {
      instant += n;
    },
  };
}
async function refuse(p, c) {
  const r = await p.soumettre(c);
  assert.equal(r.status, 302);
  const cible = r.headers.get("location");
  assert.ok(cible.startsWith(racine + "refus/"));
  assert.match(
    cible.slice((racine + "refus/").length),
    /^(navigateur|defi|reponse|doublon|signature|profil|delai|clan)$/,
  );
  assert.equal((await p.executer(new Request(cible))).status, 403);
  assert.match(r.headers.get("set-cookie"), /Max-Age=0$/);
  assert.equal(await r.text(), "");
}
test(
  "OpenID EU – retour signé, relevé OVH, demande, décision et nouvelle connexion",
  { timeout: 120000 },
  async () => {
    const joueur = randomInt(10000000, 20000000);
    const clan = randomInt(10000, 50000);
    const constat = await preparerConstat(joueur, clan, Date.now(), {
      status: "ok",
      data: {
        [joueur]: {
          account_id: joueur,
          role: "personnel_officer",
          clan: { tag: "-MPP1", clan_id: clan },
        },
      },
    });
    const phases = [];
    const resultat = await qualifierInscription(
      constat,
      async (verifierMembre, usage) => {
        phases.push(usage);
        const autre = await parcours({ verifierMembre, joueur: joueur + 1 });
        await refuse(autre);
        const p = await parcours({
          verifierMembre,
          joueur,
          decouverte: () => documentEU(profilEU(p.compte)),
        });
        signerExtension(p.retour.searchParams);
        const retour = await p.soumettre();
        assert.equal(retour.status, 303);
        assert.equal(retour.headers.get("location"), racine + "fin");
        await refuse(p);
      },
    );
    assert.equal(resultat, "valide");
    assert.deepEqual(phases, ["compte", "reconnexion"]);
  },
);
test("OpenID EU – départ sans clé ni jeton, cookie éphémère et retour fixe", async () => {
  const p = await parcours();
  assert.equal(p.demande.origin + p.demande.pathname, op);
  assert.equal(p.demande.searchParams.get("openid.realm"), racine);
  assert.equal(p.demande.searchParams.get("openid.mode"), "checkid_setup");
  assert.equal(
    p.demande.searchParams.get("openid.claimed_id"),
    ns + "/identifier_select",
  );
  assert.ok(!p.demande.href.includes(p.cookie.split("=")[1]));
  assert.ok(!/application_id|access_token/.test(p.demande.href));
  assert.match(
    p.debut.headers.get("set-cookie"),
    /^__Host-mpp-wg=.+; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=300$/,
  );
  assert.match(p.debut.headers.get("cache-control"), /no-store/);
  assert.equal(p.debut.headers.get("referrer-policy"), "no-referrer");
  assert.equal(p.appels.length, 0);
});
test("OpenID EU – vérification serveur, découverte et retour sans identifiants", async () => {
  const vus = [];
  const p = await parcours({
    verifierMembre: async (n) => {
      vus.push(n);
      return true;
    },
  });
  const r = await p.soumettre();
  assert.equal(r.status, 303);
  assert.equal(r.headers.get("location"), racine + "fin");
  assert.match(r.headers.get("set-cookie"), /Max-Age=0$/);
  assert.equal(await r.text(), "");
  assert.deepEqual(vus, [p.numero]);
  assert.equal(p.appels.length, 2);
  const [signature, profil] = p.appels;
  assert.equal(signature.cible, op);
  assert.equal(signature.options.method, "POST");
  assert.equal(
    signature.options.body.get("openid.mode"),
    "check_authentication",
  );
  assert.equal(signature.options.body.has("defi"), false);
  assert.ok(
    signature.options.body.get("openid.sig") ===
      p.retour.searchParams.get("openid.sig"),
  );
  assert.equal(profil.cible, p.compte);
  for (const { options } of p.appels) {
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
  }
  await refuse(p);
  assert.equal(p.appels.length, 2);
});
for (
  const [libelle, modifier] of [
    ["paramètre en double", (a) => a.append("openid.mode", "id_res")],
    [
      "identité d'une autre région",
      (a) => a.set("openid.identity", "https://na.wargaming.net/id/1-Joueur/"),
    ],
    [
      "retour vers une autre application",
      (a) => a.set("openid.return_to", racine + "autre"),
    ],
    [
      "fournisseur différent",
      (a) => a.set("openid.op_endpoint", "https://autre.invalid/"),
    ],
    [
      "champ non signé",
      (a) => a.set("openid.signed", parametres.slice(1).join(",")),
    ],
    ["date périmée", (a) =>
      a.set(
        "openid.response_nonce",
        new Date(Date.now() - 600000).toISOString().slice(0, 19) + "Z" +
          choisir(),
      )],
    ["date future", (a) =>
      a.set(
        "openid.response_nonce",
        new Date(Date.now() + 120000).toISOString().slice(0, 19) + "Z" +
          choisir(),
      )],
    ["annulation", (a) => a.set("openid.mode", "cancel")],
    ["jeton non sollicité", (a) => a.set("access_token", choisir())],
    ["grade choisi par le navigateur", (a) => a.set("role", "admin")],
    ["identité ambiguë", (a) => {
      for (const n of ["identity", "claimed_id"]) {
        a.set("openid." + n, "https://eu.wargaming.net.invalid/id/12-Nom/");
      }
    }],
    ["signature vide", (a) => a.set("openid.sig", "")],
    ["paramètre trop long", (a) => a.set("openid.sig", "x".repeat(1025))],
  ]
) {
  test("OpenID EU – refus avant tout appel pour " + libelle, async () => {
    const p = await parcours();
    modifier(p.retour.searchParams);
    await refuse(p);
    assert.equal(p.appels.length, 0);
  });
}
test("OpenID EU – pas de mélange entre deux navigateurs ni de double cookie", async () => {
  const a = await parcours(), b = await parcours();
  await refuse(a, "");
  await refuse(a, b.cookie);
  await refuse(a, a.cookie + "; " + b.cookie);
  a.avancer(300000);
  await refuse(a);
  assert.equal(a.appels.length, 0);
});
test("OpenID EU – un double clic simultané ne lance qu'une vérification", async () => {
  const p = await parcours();
  const retours = await Promise.all([p.soumettre(), p.soumettre()]);
  assert.deepEqual(retours.map((r) => r.status).sort(), [302, 303]);
  assert.equal(p.appels.length, 2);
});
test("OpenID EU – aucun appel de clan sans signature et découverte valides", async () => {
  for (
    const param of [
      { verification: () => fournisseur("false") },
      { verification: () => fournisseur("true ") },
      { verification: () => fournisseur("true\nis_valid:true") },
      { verification: () => new Response("is_valid:true\n") },
      { verification: () => new Response("x".repeat(2000)) },
      {
        verification: () => {
          throw new Error("indisponible");
        },
      },
      {
        decouverte: () =>
          new Response(xml.replace("/signon", "/server"), {
            headers: { "content-type": type },
          }),
      },
      {
        decouverte: () =>
          new Response(xml.replace(op, "https://autre.invalid/"), {
            headers: { "content-type": type },
          }),
      },
      {
        decouverte: () =>
          new Response(xml, { headers: { "content-type": "text/html" } }),
      },
    ]
  ) {
    let membres = 0;
    const p = await parcours({
      ...param,
      verifierMembre: async () => {
        membres++;
        return true;
      },
    });
    await refuse(p);
    assert.equal(membres, 0);
  }
});
test("OpenID EU – un joueur hors clan, ou une indisponibilité, ne valide pas l'inscription", async () => {
  for (
    const verifierMembre of [async () => false, async () => {
      throw new Error("indisponible");
    }]
  ) {
    const p = await parcours({ verifierMembre });
    await refuse(p);
    assert.equal(p.appels.length, 2);
  }
});
test("OpenID EU – fermeture automatique et absence de prolongation par une requête tardive", async () => {
  const p = await parcours({ age: 1799000 });
  p.avancer(1000);
  assert.equal((await p.soumettre()).status, 410);
  const fermer = creerControle({ origine, ouverture: 0 });
  assert.equal((await fermer(new Request(racine + "depart"))).status, 410);
  const tardif = await parcours({
    verification: () => {
      tardif.avancer(301000);
      return fournisseur("true");
    },
  });
  await refuse(tardif);
});
test("OpenID EU – aucune route d'administration, aucun accès métier ni collecte de secrets", async () => {
  const p = await parcours();
  assert.equal((await p.executer(new Request(racine + "admin"))).status, 404);
  assert.equal(
    (await p.executer(new Request(racine + "depart", { method: "POST" })))
      .status,
    400,
  );
  assert.equal(
    (await p.executer(
      new Request(racine.replace("https:", "http:") + "depart"),
    )).status,
    400,
  );
  const source = await Promise.all(
    ["controle.ts", "index.ts"].map((f) =>
      readFile(
        (f === "controle.ts"
          ? "supabase/wargaming/"
          : "tests/preproduction/wargaming/") + f,
        "utf8",
      )
    ),
  );
  assert.match(source[1], /const ouverture = 0;/);
  assert.doesNotMatch(
    source.join("\n"),
    /console\.|service_role|createClient|access_token|application_id|\.rpc\(|\.from\(["']/i,
  );
});

function liaisonSimulee(modifier, maintenant = Date.now) {
  const enregistrer = [];
  const secret = randomBytes(32);
  const mac = (sens, s) =>
    createHmac("sha256", secret)
      .update("mpp/v1/" + sens + "\n" + s).digest("hex");
  const clan = randomInt(10000, 50000);
  const relire = liaisonOvh(clan, secret.toString("hex"), async (s, preuve) => {
    assert.equal(preuve, mac("demande", s));
    const [etape, date, id, numero, attendu, defi, trace] = JSON.parse(s);
    assert.equal(attendu, clan);
    enregistrer.push({ etape, id, defi, trace });
    const message = [id, date, numero, clan, "-MPP1", "personnel_officer"];
    const signer = (r) => {
      const texte = JSON.stringify(r);
      return { texte, signature: mac("reponse", texte) };
    };
    return modifier ? modifier(message, signer) : signer(message);
  }, maintenant);
  return { relire, enregistrer };
}

test(
  "Liaison automatisée – OpenID, dépôt, décision puis nouvelle preuve sur base jetable",
  { timeout: 120000 },
  async () => {
    const joueur = randomInt(10000000, 20000000);
    const { relire, enregistrer } = liaisonSimulee();
    const resultat = await qualifierInscription(
      { rang: 3 },
      async (verifierMembre) => {
        const p = await parcours({ verifierMembre, joueur });
        const retour = await p.soumettre();
        assert.equal(retour.status, 303);
        await refuse(p);
      },
      { relire },
    );
    assert.equal(resultat, "valide");
    assert.deepEqual(enregistrer.map((r) => r.etape), [
      "connexion",
      "depot",
      "validation",
      "reconnexion",
    ]);
    assert.equal(new Set(enregistrer.map((r) => r.id)).size, 4);
    const identites = [enregistrer[0], enregistrer[3]];
    assert.equal(new Set(identites.flatMap((r) => [r.defi, r.trace])).size, 4);
    assert.equal(enregistrer[1].defi + enregistrer[2].trace, "");
  },
);

test("Liaison OVH – aucun hôte arbitraire, aucun contrôle d'identité sans les deux preuves", async () => {
  for (
    const [h, s] of [["invalide", "site"], [
      "cluster2.hosting.ovh.net",
      "site.exemple",
    ], ["cluster1.hosting.ovh.net/autre", "site"]]
  ) {
    assert.throws(() => transportOvh(h, s));
  }
  const { relire, enregistrer } = liaisonSimulee();
  assert.equal(await relire(1, "connexion"), null);
  const d = randomBytes(32).toString("hex");
  assert.equal(await relire(1, "reconnexion", { defi: d, trace: d }), null);
  assert.equal(await relire(1, "activation"), null);
  assert.equal(await relire(-1, "depot"), null);
  assert.equal(enregistrer.length, 0);
});

test("Liaison OVH – erreur, signature modifiée, retard, compte, rôle, clan ou requête distincts", async () => {
  for (
    const modifier of [
      () => {
        throw new Error("Hors ligne");
      },
      (r, signer) => ({
        ...signer(r),
        signature: randomBytes(32).toString("hex"),
      }),
      (r, signer) => ({ ...signer(r), texte: JSON.stringify([...r, "a"]) }),
      ...[crypto.randomUUID(), 1, 0, 0, "AUTRE", "admin"].map(
        (x, i) => (r, signer) => signer(r.with(i, x)),
      ),
      (r, signer) => signer([...r, 1]),
    ]
  ) {
    const { relire } = liaisonSimulee(modifier);
    assert.equal(await relire(2, "depot"), null);
  }
  let instant = Date.now();
  const { relire } = liaisonSimulee((r, signer) => {
    instant += 20000;
    return signer(r);
  }, () => instant);
  assert.equal(await relire(2, "validation"), null);
});
