import { expect, test } from "@playwright/test";
import {
  creerControle,
  nomFonction,
} from "../preproduction/wargaming/controle.ts";

// Deux origines fictives isolent le trajet HTTPS. Les échanges ne quittent pas
// le navigateur et son contrôleur local, y compris en cas de réponse inattendue.
test("Wargaming simulé – le cookie suit le retour intersite et disparaît après annulation", async ({ page, context }) => {
  const origine = "https://" + "a".repeat(20) + ".supabase.co";
  const local = "https://mpp.test";
  const fournisseur = "https://identite.test";
  const chemin = "/functions/v1/" + nomFonction + "/";
  const executer = creerControle({
    origine,
    ouverture: Date.now(),
    envoyer: async () => {
      throw new Error("Appel externe interdit");
    },
  });
  const statuts = [];
  let retour;
  let destination;
  await context.route("**/*", async (route) => {
    const requete = route.request();
    const url = new URL(requete.url());
    if (url.origin === fournisseur) {
      return route.fulfill({
        contentType: "text/html",
        body:
          '<a href="https://mpp.test/functions/v1/mpp-qualification-wg/retour">Annuler</a>',
      });
    }
    if (url.origin !== local || !url.pathname.startsWith(chemin)) {
      return route.abort();
    }
    const headers = await requete.allHeaders();
    if (url.pathname === chemin + "retour") {
      url.search = retour.search;
      url.searchParams.set("openid.mode", "cancel");
    }
    const rep = await executer(
      new Request(origine + url.pathname + url.search, { headers }),
    );
    const sortie = Object.fromEntries(rep.headers);
    if (url.pathname === chemin + "depart") {
      const cible = new URL(sortie.location);
      retour = new URL(cible.searchParams.get("openid.return_to"));
      destination = fournisseur + "/";
    } else if (sortie.location) {
      destination = sortie.location.replace(origine, local);
    }
    statuts.push(rep.status);
    // Playwright ne réintercepte pas les redirections HTTP. On suit leurs
    // destinations explicitement pour garder les deux domaines hors réseau.
    const redirection = Boolean(sortie.location);
    delete sortie.location;
    return route.fulfill({
      status: redirection ? 200 : rep.status,
      headers: sortie,
      body: await rep.text(),
    });
  });
  await page.goto(local + chemin + "depart");
  await page.goto(destination);
  await expect(page).toHaveURL(fournisseur + "/");
  const cookies = await context.cookies(local);
  expect(cookies.length).toBe(1);
  const { secure, httpOnly, sameSite } = cookies[0];
  expect({ secure, httpOnly, sameSite }).toEqual({
    secure: true,
    httpOnly: true,
    sameSite: "Lax",
  });
  expect((await context.cookies(fournisseur)).length).toBe(0);
  await page.getByRole("link", { name: "Annuler" }).click();
  await page.waitForURL(local + chemin + "retour");
  await page.goto(destination);
  await expect(page).toHaveURL(local + chemin + "refus/reponse");
  await expect(page.locator("body")).toContainText("Connexion non confirmée");
  expect(statuts).toEqual([303, 302, 403]);
  expect((await context.cookies(local)).length).toBe(0);
});
