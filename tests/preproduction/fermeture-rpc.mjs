import assert from "node:assert/strict";

export const fermeture="supabase/postdeploy-migrations/20261223234624_alpha_0_13_0_fermer_rpc_historiques.sql";
export const ouvertureSansTaches="supabase/maintenance/ouvrir_sans_relancer.sql";

// Cette vérification n'est appelée que sur une base de scénario isolée.
export async function verifierRetrait(lire, appliquer) {
  const [etat] = await lire(`select current_database() ~ '^mpp_maintenance_[0-9]+_[a-f0-9]{10}$'
    and to_regnamespace('supabase_migrations') is null and not mpp_wg.disponible() as ok`);
  assert.equal(etat.ok,true);
  const permissions = () => lire(`select p.oid::text as id,
    has_function_privilege('anon',p.oid,'execute') as anonyme,
    has_function_privilege('authenticated',p.oid,'execute') as connecte,
    has_function_privilege('service_role',p.oid,'execute') as serveur
    from pg_proc p where p.pronamespace='public'::regnamespace and p.prosecdef order by p.oid`);
  const avant=await permissions();
  assert.equal(avant.filter(f=>f.anonyme && f.connecte).length,7);
  for(let i=0;i<2;i++){
    await appliquer(fermeture);
    const apres=await permissions();
    assert.deepEqual([...apres],avant.map(f=>({...f,anonyme:false,connecte:false})));
    const [cloture]=await lire(`select not mpp_wg.disponible() and
       not exists(select from cron.job where active) and cardinality(mpp_maintenance.cibles())=16 as ok`);
    assert.equal(cloture.ok,true);
  }
  // Ne jamais activer une tâche, même transitoirement. Les quatre entrées
  // du plan imitent le cas réel, y compris les quatre reprises demandées.
  await lire("update mpp_maintenance.planification set active_avant=true");
  await lire("alter table cron.job add constraint pas_de_reprise check (not active)");
  await appliquer(ouvertureSansTaches);
  const [sortie]=await lire(`select mpp_wg.disponible() and
    (select count(*)=4 and bool_and(not active) from cron.job) as ok`);
  assert.equal(sortie.ok,true);
  await lire("select mpp_maintenance.piloter('fermer')");
  await lire("select mpp_maintenance.verifier_pause()");
  const [retour]=await lire(`select not mpp_wg.disponible() and
    (select count(*)=4 and bool_and(not active_avant) from mpp_maintenance.planification) as ok`);
  assert.equal(retour.ok,true);
}
