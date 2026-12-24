/* Point d’entrée public. Les tests de l’ancienne interface restent hors de l’artefact. */
window.MPPSession.toutEffacer();
import("./acces-wg.mjs?v=0.14.0")
  .then(({ demarrerAcces }) => demarrerAcces())
  .catch(() => {
    if (window.location.hash.startsWith("#mpp-wg=")) {
      window.history.replaceState(null, "", window.location.pathname);
    }
    document.getElementById("contenu").replaceChildren(
      window.MPPUI.element("p", { role: "alert" }, "Connexion indisponible. Recharge la page pour réessayer.")
    );
  });
