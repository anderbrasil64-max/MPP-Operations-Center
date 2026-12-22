export const chemin = "/essai-mpp/";
const ressources = new Map([
  ["", ["tests/parcours/index.html", "text/html; charset=utf-8"]],
  ["interface.mjs", ["tests/parcours/interface.mjs", "text/javascript; charset=utf-8"]],
  ["administration.mjs", ["tests/parcours/administration.mjs", "text/javascript; charset=utf-8"]],
  ["parcours.css", ["tests/parcours/parcours.css", "text/css; charset=utf-8"]],
  ["embleme.webp", ["images/logo_mpp_280.webp", "image/webp"]],
  ["alpes.jpg", ["images/mpp-alpes.jpg", "image/jpeg"]]
]);

// Même liste fermée pour les tests du rendu et pour le serveur local.
export function ressource(nom) {
  return ressources.get(nom);
}

// Uniquement dans cet onglet de test. L'onglet n'obtient ni sélecteur d'acteur
// ni référence au simulateur. Toute requête extérieure à la maquette est bloquée.
export async function ouvrirOnglet(page, session) {
  await page.route("**/*", async route => {
    const requete = route.request();
    const url = new URL(requete.url());
    if (url.origin !== "http://127.0.0.1:4173" || !url.pathname.startsWith(chemin)) return route.abort();
    const nom = url.pathname.slice(chemin.length);
    if (nom === "action" && requete.method() === "POST") {
      if (requete.headers()["content-type"] !== "application/json" ||
          (requete.postDataBuffer()?.length ?? 0) > 2048) return route.fulfill({ status: 400 });
      let message;
      try { message = requete.postDataJSON(); } catch { return route.fulfill({ status: 400 }); }
      const rep = await session.traiter(message);
      return route.fulfill({ status: rep.status, json: rep.body });
    }
    const asset = ressource(nom);
    if (!asset || requete.method() !== "GET") return route.abort();
    return route.fulfill({
      path: asset[0], contentType: asset[1],
      headers: { "Content-Security-Policy": "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'" }
    });
  });
  await page.goto("http://127.0.0.1:4173" + chemin);
  await page.getByRole("heading", { level: 1 }).waitFor();
}
