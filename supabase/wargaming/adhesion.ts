// Un contrôle OVHcloud, limité à un compte et à une date. L'empreinte est
// provisionnée par l'opérateur depuis le canal SFTP, jamais par le formulaire.
import { controleClan } from "./clan.ts";

const grades = new Map<string, number>(
  [
    ["commander", 1],
    ["executive_officer", 2],
    ["personnel_officer", 3],
    ["combat_officer", 4],
    ["intelligence_officer", 5],
    ["quartermaster", 6],
    ["recruitment_officer", 7],
    ["junior_officer", 8],
    ["private", 9],
    ["recruit", 10],
    ["reservist", 11],
  ] as const,
);
export type Constat = Readonly<{
  clan: number;
  rang: number;
  date: number;
  sel: string;
  empreinte: string;
}>;
const duree = 300_000;
const valide = (n: number) =>
  Number.isSafeInteger(n) && n > 0 && n < 10_000_000_000;
function frais(date: number, maintenant: number) {
  return Number.isSafeInteger(date) && date > 0 && maintenant >= date &&
    maintenant - date < duree;
}
async function empreinte(numero: number, c: Omit<Constat, "empreinte">) {
  const texte = JSON.stringify([
    "mpp-wot-eu-v1",
    c.sel,
    c.date,
    c.clan,
    c.rang,
    numero,
  ]);
  const octets = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(texte),
  );
  return Array.from(
    new Uint8Array(octets),
    (x) => x.toString(16).padStart(2, "0"),
  ).join("");
}
function objet(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === "object" && !Array.isArray(x);
}
// Le transport ne renvoie que le profil de clan demandé. Aucun numéro de
// joueur ni pseudo ne passe dans le paramétrage du contrôle HTTPS.
export async function preparerConstat(
  numero: number,
  clan: number,
  date: number,
  rep: unknown,
  maintenant = Date.now(),
) {
  if (
    !valide(numero) || !valide(clan) || !frais(date, maintenant) ||
    !await controleClan(clan, () => Promise.resolve(rep))(numero) ||
    !objet(rep) ||
    !objet(rep.data)
  ) return null;
  const membre = rep.data[String(numero)];
  if (
    !objet(membre) || !objet(membre.clan) || membre.clan.tag !== "-MPP1" ||
    typeof membre.role !== "string"
  ) return null;
  const rang = grades.get(membre.role);
  if (!rang) return null;
  const constat = { clan, rang, date, sel: crypto.randomUUID() };
  return Object.freeze({
    ...constat,
    empreinte: await empreinte(numero, constat),
  });
}

// L'identité reçue ici provient exclusivement du retour OpenID vérifié.
// Une seconde vérification est imposée avant le dépôt de la demande.
export function verifierAdhesion(
  constat: Constat | null,
  maintenant: () => number = Date.now,
) {
  const c = constat && Object.freeze({ ...constat });
  return async (numero: number) => {
    if (
      !c || !valide(numero) || !valide(c.clan) || !Number.isInteger(c.rang) ||
      c.rang < 1 || c.rang > 11 ||
      typeof c.sel !== "string" || !/^[a-f0-9-]{36}$/.test(c.sel) ||
      !frais(c.date, maintenant())
    ) return false;
    return await empreinte(numero, c) === c.empreinte &&
      frais(c.date, maintenant());
  };
}
