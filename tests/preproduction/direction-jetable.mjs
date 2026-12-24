import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { creerDirection } from "../../supabase/direction/console.ts";
import { fournisseurDirection } from "../../supabase/direction/identite.ts";
import { preparerPremierCommandant } from "./premier-commandant.mjs";
import { origine } from "./fournisseurs-wg.mjs";

export async function identiteJetable(lire) {
  const [base] = await lire("select current_database() ~ '^mpp_maintenance_[0-9]+_[a-f0-9]{10}$' " +
    "and to_regnamespace('supabase_migrations') is null and to_regnamespace('auth') is null as ok");
  assert.ok(base.ok);
  const titulaire=randomUUID(), facteur=randomUUID(), session=randomUUID();
  const ticket=randomBytes(48).toString("base64url");
  await lire("create schema auth");
  await lire("create table auth.users(id uuid, email_confirmed_at timestamptz, is_anonymous boolean, deleted_at timestamptz, banned_until timestamptz, email text)");
  await lire("create table auth.sessions(id uuid,user_id uuid,factor_id uuid,aal text,created_at timestamptz,not_after timestamptz)");
  await lire("create table auth.mfa_factors(id uuid,user_id uuid,factor_type text,status text,last_challenged_at timestamptz)");
  await lire("create table auth.mfa_amr_claims(session_id uuid,authentication_method text,updated_at timestamptz)");
  const adresse="direction@example.invalid";
  await lire("insert into auth.users values($1,now(),false,null,null,$2)",[titulaire,adresse]);
  await lire("insert into auth.sessions values($1,$2,$3,'aal2',now()-interval '1 minute',null)",[session,titulaire,facteur]);
  await lire("insert into auth.mfa_factors values($1,$2,'totp','verified',now())",[facteur,titulaire]);
  await lire("insert into auth.mfa_amr_claims values($1,'totp',now())",[session]);
  const claims={sub:titulaire,session_id:session,aal:"aal2",aud:"authenticated",iss:origine+"/auth/v1",exp:Math.floor(Date.now()/1000)+900};
  const fermer = async () => {
    await lire("drop table auth.mfa_amr_claims, auth.mfa_factors, auth.sessions, auth.users");
    await lire("drop schema auth");
  };
  return { titulaire, facteur, session, ticket, adresse, claims, fermer };
}

export async function simulationDirection({ db, lire, banc, clan, consulter, exclure }) {
  const { titulaire, facteur, ticket, claims, fermer } = await identiteJetable(lire);
  const config = {
    titulaire, facteur, clan, exclure, consulter,
    transaction: banc.config.transaction,
    authentifier: fournisseurDirection(origine, async p => p === ticket ? claims : null),
    essaiPremier: id => preparerPremierCommandant({ db, clan, consulter, exclure: id })
  };
  const traiter = creerDirection(config);
  const traiterFerme = creerDirection({ ...config, essaiPremier: undefined });
  return {
    fermer,
    appeler: objet => traiter(ticket, objet),
    sansEssai: objet => traiterFerme(ticket, objet),
    sansPreuve: objet => traiter(randomBytes(48).toString("base64url"), objet)
  };
}
