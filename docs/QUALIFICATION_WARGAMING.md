# Essai isolé de connexion Wargaming EU

L’essai vérifie le retour HTTPS et l’identité publique du joueur. Il ne crée ni compte, ni session MPP, ni grade. Il ne modifie aucune table et n’appelle aucun service Discord. Les fichiers restent dans `tests/`, hors de l’artefact du site et des huit fonctions de l’application.

## Séparation des contrôles

1. Le navigateur commence par `depart`. Un cookie HTTPS HttpOnly valable cinq minutes lie ce navigateur au retour. Seule son empreinte figure dans l’adresse de retour.
2. Wargaming EU gère la connexion et le consentement. Le contrôle utilise [OpenID 2.0](https://openid.net/specs/openid-authentication-2_0.html#verification). Il ne demande ni clé d’application ni jeton de jeu. Ne pas substituer une redirection de l’API de jeu qui pourrait inscrire un jeton dans les journaux HTTP.
3. Le serveur impose l’adresse du fournisseur, la destination du retour, les champs signés, le délai et la concordance des identités. Il vérifie la signature directement auprès du fournisseur, puis la déclaration XRDS du profil EU. Toute réponse ambiguë, expirée ou inattendue est refusée.
4. Le serveur efface le cookie lors du retour puis redirige vers une adresse sans données du joueur. Un retour validé produit un HTTP 303 vers `fin`. Un refus produit un HTTP 302 vers `refus/` et une étape fixe. Visiter `fin` directement ne prouve rien.

Quand Wargaming indique une méthode de connexion via [l’extension PAPE](https://openid.net/specs/openid-provider-authentication-policy-extension-1_0.html), le contrôle accepte uniquement les quatre champs attendus ensemble et signés. Il les transmet à Wargaming pour validation. Le niveau annoncé ne dispense jamais du second facteur MPP. La présence d’OpenID 1.0 dans la déclaration du profil EU est admise uniquement avec la déclaration 2.0, l’adresse HTTPS attendue et l’identité locale exacte. Aucun repli sur 1.0 n’est possible.

## Contrôle du clan sur OVHcloud

Le pilote combiné utilise `essai.ts`. Le pilote `index.ts` reste réservé à l’identité seule. Les deux sont fermés par défaut. La vérification combinée exige un relevé récent pour le compte précis, y compris si le joueur a déjà réussi un essai d’identité.

1. Sur autorisation, le pilote local transfère la demande à OVHcloud par SFTP avec vérification de la clé de l’hôte. L’identifiant d’application reste dans le répertoire privé hors Web. Le script temporaire `ovh.php` exige un hôte fixe et une échéance brève. Son déclenchement web est un POST vide sans identifiant ni réponse métier. Ni les données de la requête web ni son statut ne font foi.
2. Le script lit puis supprime le fichier privé avant ses appels HTTPS au serveur européen. Il vérifie le tag et le nom du clan dans l’annuaire, exige une seule correspondance, puis compare le numéro obtenu avec celui de la fiche du compte. Il écrit un résultat réduit hors Web. Le pilote le récupère par SFTP, supprime les fichiers temporaires et vérifie leur absence avant de poursuivre.
3. Le serveur fixe un relevé pour cinq minutes dans `adhesion.ts`. Il contrôle le rôle parmi les onze grades connus et lie le numéro du compte, le numéro du clan, le rang et la date par une empreinte salée. Cette empreinte ne prouve rien seule. Sa provenance repose sur SFTP et le déploiement contrôlé. Aucun paramètre de formulaire ne charge un relevé.
4. Après vérification OpenID, le numéro signé doit reproduire l’empreinte du relevé. L’appartenance au clan est contrôlée à la date du relevé. Aucune inscription n’est autorisée si la fiche est absente, périmée ou incohérente. L’empreinte est une donnée pseudonymisée et ne doit pas être publiée dans le dépôt.

## Parcours d’inscription isolé

Le pilote `inscription.mjs` lie la vérification à un seul dossier du banc. Le registre contrôle la validité à l’ouverture et au dépôt. La base PostgreSQL jetable crée une demande unique au grade Réserviste. Un supérieur fictif prend une décision dans un canal distinct. Une nouvelle identification est nécessaire avant la session locale. La liaison Discord est simulée et demande une deuxième décision. Le retrait du banc contrôle les empreintes des treize tables de référence.

Les tests automatisés couvrent la chaîne avec des réponses fictives. Pour l’essai sur compte réel, le contrôle HTTPS ne délivre aucun droit. La répétition locale du même dossier se fait séparément, sans importer d’assertion, de cookie ni de session réelle. Les journaux de diagnostic ne doivent jamais servir de justificatif de connexion au site.

## Vérifications et fermeture

- Exécuter `npm test`, `npm run test:e2e`, `php -n tests/edge/ovh-qualification.php` et les vérifications Deno de `tests/preproduction/wargaming/`. Utiliser des données fictives en intégration continue.
- Le fichier `index.ts` versionné reste fermé avec `ouverture = 0`. Sur autorisation explicite, l’essai isolé utilise une copie avec une heure UTC fixe en millisecondes. Elle expire après 30 minutes même si une instance redémarre. Le point d’entrée public contrôle lui-même la réponse OpenID. Ne pas intégrer ce pilote à un déploiement du site.
- Contrôler `etat`, le départ vers Wargaming et le refus d’un retour sans cookie. Le titulaire valide lui-même chez Wargaming. Contrôler le statut de la requête de retour sans recopier l’URL. Les journaux de la passerelle peuvent conserver le pseudo, le numéro public et l’assertion signée. Ne jamais les joindre à un rapport.
- Dès la fin ou l’abandon de l’essai, remplacer uniquement la fonction temporaire par une réponse vide HTTP 410 avec vérification JWT activée. Contrôler que les requêtes anonymes ne peuvent plus commencer ni poursuivre le parcours. La fermeture ne supprime pas les journaux de la passerelle.

## Conditions avant ouverture du site

La protection en mémoire contre les doubles clics est locale à chaque instance. Le fournisseur doit refuser le rejeu en vérification directe. Avant tout accès réel, prévoir également une consommation atomique partagée des preuves et des défis, limiter le débit et vérifier le comportement entre instances. Le transfert SFTP ponctuel et le déclenchement vide ne conviennent pas à une inscription publique automatique. Il reste à qualifier une adresse HTTPS valide pour le service OVHcloud, à fixer durablement le numéro du clan côté serveur et à revérifier la fiche avant l’activation ou une reconnexion. Vérifier la conservation des journaux, les refus et les révocations avant un déploiement distinct.
