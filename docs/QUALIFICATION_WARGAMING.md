# Essai isolé de connexion Wargaming EU

L’essai vérifie le retour HTTPS et l’identité publique du joueur. Il ne crée ni compte, ni session MPP, ni grade. Il ne modifie aucune table et n’appelle aucun service Discord. Les fichiers restent dans `tests/`, hors de l’artefact du site et des huit fonctions de l’application.

## Séparation des contrôles

1. Le navigateur commence par `depart`. Un cookie HTTPS HttpOnly valable cinq minutes lie ce navigateur au retour. Seule son empreinte figure dans l’adresse de retour.
2. Wargaming EU gère la connexion et le consentement. Le contrôle utilise [OpenID 2.0](https://openid.net/specs/openid-authentication-2_0.html#verification). Il ne demande ni clé d’application ni jeton de jeu. Ne pas substituer une redirection de l’API de jeu qui pourrait inscrire un jeton dans les journaux HTTP.
3. Le serveur impose l’adresse du fournisseur, la destination du retour, les champs signés, le délai et la concordance des identités. Il vérifie la signature directement auprès du fournisseur, puis la déclaration XRDS du profil EU. Toute réponse ambiguë, expirée ou inattendue est refusée.
4. Le serveur efface le cookie lors du retour puis redirige vers une adresse sans données du joueur. Un retour validé produit un HTTP 303 vers `fin`. Un refus produit un HTTP 302 vers `refus/` et une étape fixe. Visiter `fin` directement ne prouve rien.

Quand Wargaming indique une méthode de connexion via [l’extension PAPE](https://openid.net/specs/openid-provider-authentication-policy-extension-1_0.html), le contrôle accepte uniquement les quatre champs attendus ensemble et signés. Il les transmet à Wargaming pour validation. Le niveau annoncé ne dispense jamais du second facteur MPP. La présence d’OpenID 1.0 dans la déclaration du profil EU est admise uniquement avec la déclaration 2.0, l’adresse HTTPS attendue et l’identité locale exacte. Aucun repli sur 1.0 n’est possible.

Le contrôle du clan dans `clan.ts` est une simulation locale séparée. Il compare le numéro de compte vérifié et le numéro du clan attendu à la réponse simulée, sans faire confiance au tag ou au grade. Il reste exclu du paquet HTTPS. Le contrôle public via OVHcloud et la connexion OpenID restent à réunir avant toute inscription.

## Vérifications et fermeture

- Exécuter `npm test`, `npm run test:e2e` et les vérifications Deno de `tests/preproduction/wargaming/`. Utiliser des données fictives en intégration continue.
- Le fichier `index.ts` versionné reste fermé avec `ouverture = 0`. Sur autorisation explicite, l’essai isolé utilise une copie avec une heure UTC fixe en millisecondes. Elle expire après 30 minutes même si une instance redémarre. Le point d’entrée public contrôle lui-même la réponse OpenID. Ne pas intégrer ce pilote à un déploiement du site.
- Contrôler `etat`, le départ vers Wargaming et le refus d’un retour sans cookie. Le titulaire valide lui-même chez Wargaming. Contrôler le statut de la requête de retour sans recopier l’URL. Les journaux de la passerelle peuvent conserver le pseudo, le numéro public et l’assertion signée. Ne jamais les joindre à un rapport.
- Dès la fin ou l’abandon de l’essai, remplacer uniquement la fonction temporaire par une réponse vide HTTP 410 avec vérification JWT activée. Contrôler que les requêtes anonymes ne peuvent plus commencer ni poursuivre le parcours. La fermeture ne supprime pas les journaux de la passerelle.

## Conditions avant ouverture du site

La protection en mémoire contre les doubles clics est locale à chaque instance. Le fournisseur doit refuser le rejeu en vérification directe. Avant tout accès réel, prévoir également une consommation atomique partagée des preuves et des défis, limiter le débit et vérifier le comportement entre instances. Confirmer côté serveur le numéro du clan et la liaison au compte vérifié. Qualifier le transport HTTPS du service OVHcloud, la conservation des journaux, les refus et les révocations avant un éventuel déploiement distinct.
