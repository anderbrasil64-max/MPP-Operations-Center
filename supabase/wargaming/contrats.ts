import type { Lire } from "./comptes.ts";

export type Objet = Record<string, unknown>;
export type Action = (lire: Lire) => Promise<Objet>;
export type Transaction = (action: Action) => Promise<Objet>;
export type Membre = {
  joueur: number;
  clan: number;
  grade: number;
  revision: number;
  pseudo: string;
  session: string;
};

export class Rejet extends Error {
  readonly etat: string;
  constructor(etat: string) {
    super("Action refusée");
    this.etat = etat;
  }
}
export function exiger(v: unknown, etat = "invalide"): asserts v {
  if (!v) throw new Rejet(etat);
}
export async function journal(
  q: Lire,
  m: Membre,
  action: string,
  details: string,
) {
  await q(
    "insert into public.journal_activite(utilisateur,action,details) values($1,$2,$3)",
    [m.pseudo, action, details],
  );
}
