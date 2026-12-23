# Essai isolé de connexion Wargaming EU

L’essai vérifie le retour HTTPS et l’identité publique du joueur. Il ne crée ni compte, ni session MPP, ni grade dans l’application réelle. Il ne modifie aucune table métier et n’appelle aucun service Discord. L’installation du contrôle en direct nécessite un secret dédié dans le coffre Supabase. Les fichiers restent dans `tests/`, hors de l’artefact du site et des huit fonctions de l’application.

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

## Parcours d’inscription isolé sur relevé ponctuel

Le pilote `inscription.mjs` lie la vérification à un seul dossier du banc. Le registre contrôle la validité à l’ouverture et au dépôt. La base PostgreSQL jetable crée une demande unique au grade Réserviste. Un supérieur fictif prend une décision dans un canal distinct. Une nouvelle identification est nécessaire avant la session locale. La liaison Discord est simulée et demande une deuxième décision. Le retrait du banc contrôle les empreintes des treize tables de référence.

Les tests automatisés couvrent la chaîne avec des réponses fictives. Pour l’essai sur compte réel, le contrôle HTTPS ne délivre aucun droit. La répétition locale du même dossier se fait séparément, sans importer d’assertion, de cookie ni de session réelle. Les journaux de diagnostic ne doivent jamais servir de justificatif de connexion au site.

## Vérifications et fermeture

- Exécuter `npm test`, `npm run test:e2e`, `php -n tests/edge/ovh-qualification.php` et les vérifications Deno de `tests/preproduction/wargaming/`. Utiliser des données fictives en intégration continue.
- Le fichier `index.ts` versionné reste fermé avec `ouverture = 0`. Sur autorisation explicite, l’essai isolé utilise une copie avec une heure UTC fixe en millisecondes. Elle expire après 30 minutes même si une instance redémarre. Le point d’entrée public contrôle lui-même la réponse OpenID. Ne pas intégrer ce pilote à un déploiement du site.
- Contrôler `etat`, le départ vers Wargaming et le refus d’un retour sans cookie. Le titulaire valide lui-même chez Wargaming. Contrôler le statut de la requête de retour sans recopier l’URL. Les journaux de la passerelle peuvent conserver le pseudo, le numéro public et l’assertion signée. Ne jamais les joindre à un rapport.
- Dès la fin ou l’abandon de l’essai, remplacer uniquement la fonction temporaire par une réponse vide HTTP 410 avec vérification JWT activée. Contrôler que les requêtes anonymes ne peuvent plus commencer ni poursuivre le parcours. La fermeture ne supprime pas les journaux de la passerelle.

## Contrôle en direct

Le pilote `direct.ts` est indépendant du relevé ponctuel. La copie du dépôt est fermée. Lors d’un essai, l’opérateur fixe l’heure UTC, le numéro du clan obtenu dans l’annuaire officiel, l’hébergement et la phase. Une reconnexion n’étend jamais la fenêtre d’essai. L’activation de cette fonction exige un accord distinct. Elle ne sert ni de point d’entrée public pour le site ni de mécanisme d’octroi de droits.

- `liaison.ts` joint exclusivement le frontal HTTPS du cluster OVHcloud déclaré et vérifie son certificat. Le nom de l’hébergement virtuel doit appartenir à ce même cluster. Cette configuration ne rend pas le nom technique directement navigable en HTTPS. Les redirections, les réponses trop longues et les délais dépassés entraînent un refus.
- Chaque requête et chaque réponse ont un code d’authentification HMAC-SHA-256 distinct. Le serveur compare le numéro de requête, la date, le compte, le clan, le tag et le rôle. Il ne revient jamais à un relevé ancien. La clé Wargaming reste sur OVHcloud. Le secret réservé à la liaison est indépendant. `coffre.ts` utilise la connexion TLS du runtime et une lecture fixe dans le coffre Supabase. Seul le contrôle sur serveur doit l’utiliser.
- Installer `fournisseur.php` et `service.php` hors de la racine Web dans le dossier privé `mpp-clan-v1` (0700). La configuration privée (0600) contient uniquement l’identifiant d’application, le secret de liaison et le numéro du clan. Seul `entree.php` configuré pour le nom technique est installé comme `www/mpp-clan-v1/index.php`. Aucun credential dans ce fichier. Le pilote historique `ovh.php` requiert désormais `fournisseur.php` à côté de lui lorsqu’on reproduit l’ancien essai.
- Après contrôle de l’authenticité de la requête, le serveur partage un registre d’empreintes des requêtes, des défis et des identifiants de réponse OpenID. Le verrou protège la réservation avant les appels Wargaming. Les empreintes expirent après six minutes, avec retrait à la prochaine réservation réussie. Le registre ne conserve ni numéro de compte, ni pseudonyme, ni réponse du fournisseur. Limites globales de quatre contrôles par seconde et quarante par minute. Si le verrou est indisponible ou le registre invalide, l’accès est refusé.
- Le banc en mode direct relit le grade à la première connexion et au dépôt. Une relecture est imposée avant de confirmer la transaction de l’officier. Un échec entraîne son annulation. Une nouvelle preuve OpenID et une quatrième lecture sont nécessaires pour se reconnecter. Un changement de grade bloque ce dossier et exige une revue. La décision appartient toujours à un responsable distinct.
- Tester avec `php -n tests/edge/ovh-liaison.php`, le contrôle PHP historique, les tests Node et Playwright, puis Deno avec le fichier `tests/preproduction/wargaming/deno.json`. Le pilote ne doit pas intégrer l’artefact Pages. La qualification réelle repose sur deux identités signées distinctes du même compte, sans lire les journaux comme preuve.

### Liaison avec la base jetable lors de la qualification réelle

Pour l’essai sur compte réel, seul le serveur OVHcloud reçoit les empreintes des deux preuves après vérification par Supabase. Un témoin temporaire, limité au compte attendu, écrit hors Web un reçu authentifié par phase. Le reçu contient la phase, une référence aléatoire, l’heure et le rôle. Sa signature lie aussi le numéro du compte et celui du clan, sans les inscrire dans le reçu. Le pilote local le relève par SFTP, l’efface, puis vérifie sa signature et sa fraîcheur avant de faire avancer le dossier. Les relectures du dépôt et de la validation passent directement du pilote local à OVHcloud par HTTPS. La seconde connexion passe à nouveau par Wargaming et Supabase. Le témoin, les reçus et le code d’installation sont retirés après l’essai. Le service permanent ne produit aucun de ces reçus. La machine locale n’est jamais un fournisseur d’identité pour le site.

## Arrêt et remise en service

Fermer d’abord le pilote Supabase avec une réponse vide 410 et la vérification JWT obligatoire. Contrôler le refus des accès anonymes et les versions des autres fonctions. Pour désactiver le service permanent, retirer uniquement son entrée Web après vérification des chemins. Conserver le registre privé jusqu’à expiration de toutes les preuves. Révoquer les clés concernées en cas de fuite. Pour une rotation, arrêter les appels, provisionner un nouveau secret de liaison dans les deux environnements par un canal protégé, puis tester le refus de l’ancienne valeur et le fonctionnement de la nouvelle. Ne jamais copier les secrets dans une commande, un compte rendu ou un dépôt.

## Conditions avant ouverture du site

Le banc n’écrit pas dans les comptes réels. Avant de lever la maintenance, il reste à relier le contrôle aux transactions réelles, auditer les droits du compte de lecture du coffre, vérifier les quotas et la conservation des journaux, éprouver les refus sous charge et les révocations, puis suivre séparément le plan de migration et de déploiement. L’ouverture du site et la purge exigent une décision distincte.
