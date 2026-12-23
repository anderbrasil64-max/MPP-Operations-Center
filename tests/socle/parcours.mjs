// Répétition après le retrait du rôle HTTP. Les deux moteurs exécutent les
// mêmes contrats. L'image physique supplémentaire reste en mémoire avec PGlite.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { identitesSimulees } from "../preproduction/identites.mjs";

const hacher = valeur => createHash("sha256").update(valeur).digest();
const refus = (action, code) => assert.rejects(action, e => e.code === code, "Refus attendu " + code);
const fermer = "select mpp_maintenance.piloter('fermer')";
const ouvrir = "select mpp_maintenance.piloter('ouvrir')";
const essaiEcriture = "update mpp_socle.accords set autorise=autorise where false";

async function ligne(db, sql, args = []) {
  const { rows } = await db.query(sql, args);
  assert.equal(rows.length, 1);
  return rows[0];
}

async function verifier(db, condition) {
  const { ok } = await ligne(db, "select (" + condition + ") as ok");
  assert.equal(ok, true, condition);
}

function intervention(db, travail) {
  return db.transaction(async tx => {
    await tx.query("select mpp_maintenance.autoriser_intervention(true)");
    return travail(tx);
  });
}

// L'empreinte porte sur les lignes, les séquences et la structure. Aucun
// contenu utilisateur ni élément de connexion ne sort de la base de test.
export async function empreinte(db) {
  const schemas = "('public','app_private','mpp_essai','mpp_continuite','mpp_socle','mpp_maintenance','cron','net')";
  const hash = createHash("sha256");
  async function ajouter(sql) {
    const { signature } = await ligne(db, `select sha256(convert_to(
      coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t))::text,'[]'),'UTF8')) as signature
      from (${sql}) t`);
    assert.equal(signature.length, 32);
    hash.update(signature);
  }
  const objets = `select c.oid, n.nspname||'.'||c.relname as nom,c.relkind, c.relpersistence,
    c.relowner,c.relacl,c.relrowsecurity,c.relforcerowsecurity from pg_class c
    join pg_namespace n on n.oid=c.relnamespace where n.nspname in ${schemas}`;
  const cibles = "select oid from (" + objets + ") objets";
  const { rows } = await db.query(objets + " and c.relkind in ('r','S') order by nom");
  assert.equal(rows.filter(r => r.relkind === "S").length, 10);
  assert.ok([36, 41].includes(rows.filter(r => r.relkind === "r").length));
  for (const { nom } of rows) {
    assert.match(nom, /^[a-z_]+\.[a-z][a-z0-9_]*$/);
    hash.update(nom);
    await ajouter("select * from " + nom);
  }
  await ajouter(objets);
  await ajouter(`select oid,nspowner,nspacl,nspname from pg_namespace where nspname in ${schemas}`);
  await ajouter(`select * from pg_attribute where attrelid in (${cibles}) and attnum>0`);
  await ajouter(`select * from pg_sequence where seqrelid in (${cibles})`);
  await ajouter(`select * from pg_constraint where conrelid in (${cibles})`);
  await ajouter(`select * from pg_trigger where tgrelid in (${cibles})`);
  await ajouter(`select * from pg_indexes where schemaname in ${schemas}`);
  await ajouter(`select * from pg_policies where schemaname in ${schemas}`);
  await ajouter(`select * from pg_views where schemaname in ${schemas}`);
  await ajouter(`select p.* from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ${schemas}`);
  return hash.digest("hex");
}

export async function verifierFermee(db) {
  await db.query("select mpp_maintenance.integrite()");
  await db.query("select mpp_maintenance.verifier_pause()");
  await verifier(db, "select manuelle and operation is null from mpp_maintenance.etat");
  await verifier(db, "select count(*)=5 and bool_and(not active) from cron.job");
  await refus(() => db.query(essaiEcriture), "PT503");
}

export async function verifierTaches(db) {
  await verifier(db, "select array_agg(active order by jobid)=array[true,true,false,true,false] from cron.job");
  await verifier(db, "not exists(select from mpp_maintenance.planification)");
  await verifier(db, "select not manuelle and operation is null from mpp_maintenance.etat");
  await db.query(essaiEcriture);
}

export async function installer(db, charger, sauvegarderAvantExtension = async () => {}) {
  await charger("tests/socle/00_cron_fictif.sql");
  await charger("supabase/maintenance/20261218170304_mpp_maintenance_write_guard.sql");
  await db.query(fermer);
  await sauvegarderAvantExtension();
  await charger("tests/socle/01_extension.sql");
  await verifierFermee(db);
  await charger("tests/socle/03_controles.sql");
  await intervention(db, async tx => {
    await tx.query(`insert into mpp_socle.identites_wot(jeu,region,sujet_externe)
      select sujet,'EU',row_number() over(order by sujet)::text from mpp_essai.jeux`);
    await tx.query("insert into mpp_socle.accords(profil,liaison) select profil,sujet from mpp_essai.liaisons");
    await verifier(tx, "select count(*)=6 and bool_and(not autorise) from mpp_socle.accords");
    await tx.query(`update mpp_socle.accords a set autorise=true,revision=revision+1
      where exists(select from mpp_essai.cycles c where c.profil=a.profil)`);
    await tx.query(`insert into mpp_socle.remises(cycle,phase,seuil,liaison,revision_accord,statut,echeance)
      select m.cycle,m.phase,m.seuil,a.liaison,a.revision,'confirmee',c.echeance
      from mpp_essai.mp_simules m join mpp_essai.cycles c on c.id=m.cycle
      join mpp_socle.accords a on a.profil=c.profil and a.autorise`);
  });
  await verifier(db, "select count(*)=12 from mpp_socle.remises");
  await refus(() => intervention(db, tx => tx.query("insert into mpp_socle.remises select * from mpp_socle.remises limit 1")), "23505");
  await refus(() => intervention(db, tx => tx.query("update mpp_socle.identites_wot set sujet_externe='1'")), "23505");
  await refus(() => db.query(ouvrir), "P6210");
  await verifierFermee(db);
}

async function annuler(db, action) {
  const interruption = new Error("Interruption simulée avant validation");
  await assert.rejects(intervention(db, async tx => {
    await action(tx);
    throw interruption;
  }), e => e === interruption);
}

export async function reinitialiser(db) {
  const sql = await readFile(new URL("./02_reinitialiser.sql", import.meta.url), "utf8");
  await refus(() => db.query(sql), "P6211");
  await refus(() => db.query("select mpp_maintenance.autoriser_intervention(false)"), "P6206");
  for (const statut of ["en_cours", "a_verifier"]) {
    await intervention(db, tx => tx.query("update mpp_socle.remises set statut=$1", [statut]));
    await refus(() => intervention(db, tx => tx.query(sql)), "P6207");
    await refus(() => db.query(ouvrir), "P6207");
    await verifierFermee(db);
  }
  await intervention(db, tx => tx.query("update mpp_socle.remises set statut='confirmee'"));
  const avant = await empreinte(db);
  const executer = async tx => {
    await tx.query(sql);
    await verifier(tx, "select membres=0 and presences=0 and lies=0 from mpp_essai.statistiques");
    await verifier(tx, "not exists(select from public.joueurs)");
    await verifier(tx, "not exists(select from mpp_continuite.banc)");
    await verifier(tx, "not exists(select from mpp_essai.sessions)");
    await verifier(tx, "select count(*)=11 from mpp_essai.grades");
    await verifier(tx, "select not active from mpp_essai.administration");
  };
  await annuler(db, executer);
  assert.ok(await empreinte(db) === avant, "La transaction interrompue a laissé une différence");
  await verifierFermee(db);
  await intervention(db, executer);
  await refus(() => intervention(db, tx => tx.query(sql)), "P6211");
  await refus(() => db.query(ouvrir), "P6210");
  await verifierFermee(db);
}

const reserver = (tx, paire) => tx.query("select mpp_socle.reserver_proprietaire($1,$2,$3,$4)", paire);
export async function creerDefi(db, expire = false) {
  const defi = hacher(randomBytes(32));
  await db.query(`insert into mpp_socle.defis(empreinte,revision,debut,fin)
    select $1,revision,statement_timestamp()-$2::interval,statement_timestamp()-$2::interval+interval '60 seconds'
    from mpp_essai.administration`, [defi, expire ? "2 minutes" : "0 seconds"]);
  return defi;
}

export async function authentifier(tx, defi, preuve) {
  const session = randomBytes(32);
  await tx.query("select mpp_socle.ouvrir_proprietaire($1,$2,$3,$4)", [defi, ...preuve(), hacher(session)]);
  return session;
}

export async function verifierDirection(db, session) {
  const { droits } = await ligne(db, "select mpp_essai.droits($1) as droits", [session]);
  assert.deepEqual(droits, {
    administrer: true, valider: true, competitions: true, presences_generales: true,
    presence_personnelle: false, demander_discord: false, secondaire: false, strateur: false
  });
  await verifier(db, "select count(*)=1 and bool_and(confirme_le is not null) from mpp_socle.proprietaire");
  await verifier(db, `select count(*)=1 and bool_and(profil is null and technique
    and expire_a<=clock_timestamp()+interval '15 minutes') from mpp_essai.sessions where not revoquee`);
}

export async function enroler(db, trousse) {
  const identites = identitesSimulees({ trousse });
  const paire = identites.installation();
  const confirmation = () => identites.preparerProprietaire();
  await refus(() => reserver(db, paire), "42501");
  await refus(() => intervention(db, tx => reserver(tx, [paire[0], paire[0], ...paire.slice(2)])), "23514");
  await intervention(db, tx => reserver(tx, paire));
  await refus(() => intervention(db, tx => reserver(tx, identitesSimulees().installation())), "23505");
  await refus(() => db.query(ouvrir), "P6210");
  const expire = await intervention(db, tx => creerDefi(tx, true));
  const defi = await intervention(db, tx => creerDefi(tx));
  const tentative = (id, preuve) => intervention(db, tx => authentifier(tx, id, preuve));
  await refus(() => tentative(expire, confirmation()), "42501");
  await refus(() => tentative(defi, identitesSimulees().preparerProprietaire()), "42501");
  await refus(() => tentative(defi, () => [paire[0], hacher(randomBytes(32))]), "42501");
  await annuler(db, async tx => verifierDirection(tx, await authentifier(tx, defi, confirmation())));
  await verifier(db, "select confirme_le is null from mpp_socle.proprietaire");
  await verifier(db, "not exists(select from mpp_essai.sessions)");
  await refus(() => db.query(ouvrir), "P6210");
  const session = await tentative(defi, confirmation());
  await refus(() => tentative(defi, confirmation()), "42501");
  await verifierDirection(db, session);
  await verifier(db, "select membres=0 and presences=0 and lies=0 from mpp_essai.statistiques");
  await verifier(db, "not exists(select from mpp_essai.profils)");
  await verifier(db, "not exists(select from mpp_essai.eligibles)");
  await verifierFermee(db);
  return { session, confirmation };
}

// Le redémarrage depuis une image ne doit ressusciter ni un accès privé
// ni une demande de connexion laissée en attente lors de la capture.
export async function reprendreFerme(db, { session, confirmation }, enAttente) {
  await verifierFermee(db);
  await intervention(db, async tx => {
    await tx.query("update mpp_essai.sessions set revoquee=true where not revoquee");
    await tx.query("delete from mpp_socle.defis where consomme_par is null");
  });
  await refus(() => db.query("select mpp_essai.droits($1)", [session]), "P7101");
  await refus(() => intervention(db, tx => authentifier(tx, enAttente, confirmation())), "42501");
  const nouveau = await intervention(db, async tx => authentifier(tx, await creerDefi(tx), confirmation()));
  await verifierDirection(db, nouveau);
  return { session: nouveau, confirmation };
}

export async function rouvrir(db, { session, confirmation }, { inscriptionHttp = false } = {}) {
  // La levée manuelle ne doit pas annuler une fermeture automatique en cours.
  const { reference } = await ligne(db, "select mpp_maintenance.piloter('debut_maj') as reference");
  await db.query(ouvrir);
  await refus(() => db.query(essaiEcriture), "PT503");
  await refus(() => db.query("select mpp_maintenance.piloter('fin_maj_validee',gen_random_uuid())"), "P6205");
  await db.query("select mpp_maintenance.verifier_pause()");
  await db.query("select mpp_maintenance.piloter('fin_maj_validee',$1)", [reference]);
  await verifierTaches(db);
  await refus(() => db.query(`insert into mpp_essai.sessions(empreinte,technique,revision,expire_a)
    select $1,true,revision,clock_timestamp()+interval '1 minute' from mpp_essai.administration`,
  [hacher(randomBytes(32))]), "42501");

  const nouveau = await authentifier(db, await creerDefi(db), confirmation());
  await refus(() => db.query("select mpp_essai.droits($1)", [session]), "P7101");
  await refus(() => db.query("update mpp_essai.sessions set revoquee=false where revoquee"), "42501");
  await verifierDirection(db, nouveau);
  // Variante avec inscription depuis l'onglet du joueur après redémarrage.
  if (inscriptionHttp) return;
  const { id } = await ligne(db, `insert into mpp_essai.preuves(nature,sujet,grade_wot)
    values('compte',gen_random_uuid(),3) returning id`);
  const { demande } = await ligne(db, "select mpp_essai.inscrire($1) as demande", [id]);
  await verifier(db, "select etat='attente' and grade=11 from mpp_essai.profils");
  await verifier(db, "not exists(select from mpp_essai.effectif)");
  await db.query("select mpp_essai.decider($1,$2,true,3,false,null)", [nouveau, demande]);
  await verifier(db, "select membres=1 and presences=1 and lies=0 from mpp_essai.statistiques");
  await verifier(db, "select grade=3 and not strateur from mpp_essai.eligibles");
  await verifier(db, "select par_admin and par_joueur is null from mpp_essai.demandes");
  await verifier(db, "not exists(select from mpp_essai.disponibilites)");
  await verifierDirection(db, nouveau);
}
