import assert from "node:assert/strict";

export const fermeture="supabase/postdeploy-migrations/20261224001500_alpha_0_13_0_fermer_rpc_historiques.sql";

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
}
