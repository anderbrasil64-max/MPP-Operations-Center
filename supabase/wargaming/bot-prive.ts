import type { Sortie } from "./distribution.ts";

const messages: Record<string, string> = {
  h12:
    "MPP · Ton premier créneau de jeu commence dans environ 12 h. Vérifie tes présences sur https://mpp-clan.fr/.",
  h2:
    "MPP · Ton premier créneau de jeu commence dans environ 2 h. Vérifie tes présences sur https://mpp-clan.fr/.",
  confirmation:
    "MPP · Après validation de ton dossier, reconfirme tes présences à venir dans « Mes présences » sur https://mpp-clan.fr/. Le délai de 24 h court depuis la validation. Le temps restant est indiqué sur le site.",
};
const numero = (s: unknown): s is string =>
  typeof s === "string" && /^[1-9][0-9]{16,19}$/.test(s);
export function botPrive(cle: string, transport: typeof fetch) {
  async function poster(chemin: string, donnees: unknown) {
    if (!cle) throw Error("Configuration absente");
    const r = await transport("https://discord.com/api/v10" + chemin, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bot " + cle,
      },
      body: JSON.stringify(donnees),
      redirect: "error",
      signal: AbortSignal.timeout(4500),
    });
    const limite = 65536;
    if (!r.ok || !r.body || Number(r.headers.get("content-length")) > limite) {
      await r.body?.cancel().catch(() => {});
      return { code: r.status, donnees: null };
    }
    const flux = r.body.getReader(), tampon = new Uint8Array(limite);
    let taille = 0;
    try {
      while (true) {
        const { done, value } = await flux.read();
        if (done) break;
        tampon.set(value, taille);
        taille += value.length;
      }
    } finally {
      await flux.cancel().catch(() => {});
    }
    return {
      code: r.status,
      donnees: JSON.parse(new TextDecoder().decode(tampon.subarray(0, taille))),
    };
  }
  return {
    canal: async (destinataire: string) => {
      if (!numero(destinataire)) return null;
      try {
        const { donnees: d } = await poster("/users/@me/channels", {
          recipient_id: destinataire,
        });
        return d?.type === 1 && numero(d.id) && Array.isArray(d.recipients) &&
            d.recipients.length === 1 && d.recipients[0].id === destinataire
          ? d.id
          : null;
      } catch {
        return null;
      }
    },
    transmettre: async (
      cible: string,
      genre: string,
      essai: string,
    ): Promise<Sortie> => {
      if (
        !numero(cible) || !Object.hasOwn(messages, genre) ||
        !/^[0-9a-f-]{36}$/.test(essai)
      ) return "refuse";
      const r = await poster("/channels/" + cible + "/messages", {
        content: messages[genre],
        allowed_mentions: { parse: [] },
        nonce: essai.replaceAll("-", "").slice(0, 25),
        enforce_nonce: true,
      });
      if (r.code === 429) return "reessai";
      if ([400, 401, 403, 404].includes(r.code)) return "refuse";
      return r.code === 200 && numero(r.donnees?.id) &&
          r.donnees?.channel_id === cible
        ? "envoye"
        : "incertain";
    },
  };
}
