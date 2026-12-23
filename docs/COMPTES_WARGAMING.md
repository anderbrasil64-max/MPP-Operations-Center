# Liaison privée des comptes MPP à Wargaming EU

Cette étape prépare la reprise des fiches de `public.joueurs` en phase 06. Le paquet serveur est séparé du site et de l’essai de 30 minutes. Le site en maintenance ne charge aucun nouveau fichier. La fonction est fermée par défaut, même si le serveur Web est accessible.

## Ce que vérifie le serveur

1. Le client de l’onglet génère un secret aléatoire et envoie uniquement son empreinte au départ. Le serveur lie celle-ci au défi OpenID et à un cookie sécurisé. Il vérifie la réponse et la découverte du profil auprès du fournisseur européen.
2. OVHcloud reçoit le numéro de compte signé et interroge le service de clan. Le numéro de clan et son sigle doivent correspondre à la configuration serveur. Le retour au site contient un ticket à usage unique de 90 secondes dans le fragment. Le client efface le fragment avant tout échange. Le ticket exige le secret du même onglet et une deuxième lecture du grade.
3. Le pseudo signé sert à retrouver une ancienne fiche. La reprise exige une fiche active unique et le bon code d’accès, avec la vérification et le verrouillage historiques. Le code est fourni à `echanger` uniquement lors de l’ouverture après retour. En cas de réponse `preuve_requise`, recommencer la connexion et demander la preuve au retour. Ne jamais conserver le code entre deux navigations. Les cas de changement de pseudo sans correspondance, d’homonymie, de fiche inactive ou de code perdu exigent une instruction séparée pour récupérer l'ancienne fiche. Aucun rapprochement manuel n'est automatisé.
4. La reprise garde l’identifiant MPP. La fiche est inactive au rang Réserviste en attendant un supérieur. L’ancien rôle et les sessions précédentes ne donnent aucun accès. La première inscription suit la même attente. Après validation, une nouvelle connexion Wargaming est requise. Dès que la liaison existe, le numéro Wargaming unique prime sur le pseudo.
5. Le serveur vérifie de nouveau le clan à chaque action protégée, pour l’officier et pour sa cible lors d’une décision. Le navigateur n’envoie que le dossier, sa révision et la décision. Les plafonds de droits viennent du rang validé. La colonne historique de rôle reste une projection de compatibilité. Les anciennes ouvertures de session sont bloquées par le déclencheur sur les sessions. Les nouvelles empreintes ne sont pas utilisables par les RPC historiques.
6. Une promotion exige une validation. Une rétrogradation s’applique au contrôle suivant. Un changement de rang invalide les sessions antérieures. Le serveur accepte un départ uniquement si les données du même compte, vérifiées par une autre méthode de l’API, confirment l’absence ou un clan différent. Une réponse signée de départ suspend la fiche et révoque toutes ses sessions. Il ne s’agit pas d’une surveillance en tâche de fond. Sans activité, le contrôle attend la prochaine action. Aucun Cron ajouté.
7. Une panne, un désaccord entre les deux méthodes, une réponse périmée ou une signature invalide bloquent l’action. Aucun départ n'est alors enregistré. Au retour dans le clan après suspension, une nouvelle décision est obligatoire. Un refus de dossier ne peut pas être effacé par une simple reconnexion.

## Grades et limites

| Rang WoT | Capacités prévues |
| --- | --- |
| 1 à 3, commandant, commandant en second, officier du personnel | Valider uniquement un subordonné, selon le plus élevé de ses deux grades. Aucune auto-validation |
| 4, officier de combat | Gérer les compétitions et voir les présences générales, sans valider de joueur |
| 5 à 10, du renseignement à la recrue | Renseigner ses présences et demander une liaison Discord |
| 11, réserviste validé | Demander une liaison Discord |

Un rang supérieur comprend les capacités des rangs inférieurs. Aucun grade ne donne l’administration technique. Les capacités annoncées par `moi` ne remplacent jamais le contrôle serveur de chaque action métier. Ce lot expose les routes de session et de décision. Les modules métier du site restent à raccorder avant ouverture. Aucun commandant n’est initialisé automatiquement. Le premier décideur exige une procédure distincte avec vérification humaine et autorisation explicite. Seule la base jetable initialise un commandant fictif.

## Interface de la branche de test

La version Alpha 0.13.0.5 charge `js/acces-wg.mjs` et le client commun `js/client-wargaming.mjs`. Le drapeau de livraison `accesWargamingOuvert` reste désactivé. L’artefact affiche la maintenance et ne sollicite aucune route de compte. Aucune valeur d’URL ou de stockage ne l’active. La maintenance SQL et la fermeture de la fonction restent les contrôles d’accès effectifs.

Le parcours d’essai comprend la connexion européenne, la reprise par code, l’attente sans session, les grades MPP et WoT, la liste des subordonnés et la confirmation de chaque décision. Le code est saisi après le retour et effacé à la soumission ou à l’abandon. Le ticket reste en mémoire et ne peut être échangé qu’une fois. L’horloge du serveur gouverne son expiration. Une panne masque les données et permet de recommencer la vérification. La déconnexion retire la session de l’onglet immédiatement.

Le scénario intégré dans `tests/e2e/acces-wg.spec.mjs` intercepte toutes les requêtes. Il exécute le gestionnaire HTTP des comptes et la migration existante sur une base en mémoire. Les fournisseurs Wargaming et OVHcloud sont simulés. Le banc de régression de l’ancienne interface fonctionne seulement sur la boucle locale HTTP, avec un attribut injecté par Playwright. Il n’existe aucun repli sur la connexion historique en cas d’erreur. Les présences, les compétitions et Discord n’acceptent pas encore cette nouvelle session.

## Première désignation sous accord séparé

Le commandant du clan vérifié par Wargaming est le seul candidat possible. Le propriétaire doit donner un accord distinct pour ce dossier. Le rôle d’administrateur technique ne permet ni de contourner cette vérification ni de devenir commandant. Cette répétition ne constitue aucun accord réel.

1. Vérifier la liaison avec le clan configuré et le grade de commandant. La fiche doit être inactive et Réserviste, avec une preuve consommée depuis moins de cinq minutes. Un dossier ambigu, une validation antérieure ou un membre déjà actif bloque la procédure.
2. Présenter le pseudo et le grade au propriétaire. Dans la répétition, un accord fictif est lié à une seule référence en mémoire pour deux minutes au maximum. Une annulation, un refus ou un échec impose une nouvelle préparation.
3. Reconsulter le canal signé après cet accord. Sous verrou, relire la fiche, le dossier et sa révision. Invalider les sessions, appliquer le grade de commandant et la projection historique Officier, puis journaliser la décision dans une transaction unique. Aucun privilège technique et aucune session ne sont créés. Le commandant doit se reconnecter.
4. Si le commandant quitte le clan, la désignation initiale demeure fermée. Une succession exigera une décision distincte. Les officiers ordinaires restent limités aux subordonnés.

Le code de répétition `tests/preproduction/premier-commandant.mjs` accepte seulement une base PGlite jetable. Il est exclu du site et de la fonction. Il ne contient aucun moyen de recueillir ou de vérifier un accord humain en production. Une mise en service exigera un canal privé authentifié, une revue de la procédure et un accord explicite sur le candidat réel.

Aucune migration nouvelle. Pour annuler cette version d’interface, retirer le changement sur la branche de test et conserver la page publique de maintenance. Laisser fermés la fonction, la base et les tâches. La compensation SQL du lot précédent n’est pas nécessaire pour revenir sur le seul changement de client.

## Historique de la mise en place privée du 23 décembre 2026

L’opérateur a autorisé une exception à la simulation par CLI pour cette seule transaction et la fonction fermée. Le navigateur n’atteignait pas le terminal isolé. Les 15 versions et noms précédents concordaient. Une comparaison en lecture seule sur le projet et deux répétitions PostgreSQL 17 locales avec compensation ont précédé l’installation. Cette exception ne vaut pour aucune autre livraison.

La transaction préparée sous la version `20261223195004` a été enregistrée par Supabase sous la version `20261223203433`. Le fichier a été renommé sans toucher au SQL. Utiliser uniquement la version enregistrée pour reconstruire l’historique, sans rejouer la transaction ni réparer le registre distant.

Après installation, les 16 tables étaient verrouillées. Les trois nouvelles tables étaient vides. Les sept routes de `mpp-comptes-wg` ont répondu HTTP 401 sans authentification. Les huit fichiers déployés correspondaient aux sources vérifiées.

## Ordre de mise en place privée

- Vérifier le projet, les sauvegardes et la répétition de restauration, les 13 tables protégées, la phase 06, la maintenance manuelle, les quatre tâches suspendues et l’absence de session active. Comparer les versions de l’historique à la copie de travail. Ne rejouer ni la bascule 06 ni le nettoyage 07.
- Préparer hors du site un répertoire CLI isolé avec les migrations déjà enregistrées, dont le garde de maintenance, et le seul ajout `20261223203433_alpha_0_13_0_comptes_wargaming.sql` de `supabase/postdeploy-migrations`. Vérifier le contenu. Exécuter `npx.cmd supabase@latest db push --dry-run --linked` et exiger exactement ce seul ajout. Arrêt en cas d’écart. Aucune réparation de l’historique, aucune confirmation automatique.
- Après accord, installer la transaction et contrôler le total de 16 tables, les déclencheurs, la RLS, les privilèges, l’absence de dossiers et la conservation des 40 fiches si ce nombre est toujours celui du précontrôle. Les trois nouvelles tables ne sont pas exposées aux rôles de l’application.
- Préparer `mpp-comptes-wg` à partir de `supabase/wargaming/index.ts`, des dépendances TypeScript locales et de `deno.json`. Exclure le client et les tests. Conserver la vérification JWT et la fermeture du runtime. Vérifier le refus HTTP sans identité. Le secret d’échange reste dans le coffre et la clé Wargaming reste sur OVHcloud.
- La confirmation signée des départs exige les deux bibliothèques privées `fournisseur.php` et `service.php` de `tests/preproduction/wargaming` sur OVHcloud. L’ancienne version répond par un refus générique, ce qui bloque l’action sans enregistrer le départ. Préserver la configuration, les permissions et le fichier Web d’entrée. Ne remplacer qu’après contrôle et autorisation.
- Pour toute ouverture ultérieure, vérifier les paramètres serveur du clan et de l’hébergement, la restriction du compte de lecture du coffre, le canal de protection contre les abus, la conservation des traces, le premier décideur et l’intégration des autres routes métier. Le mécanisme de passerelle doit permettre la navigation OpenID après revue spécifique. La variable d’activation est indépendante de la fermeture manuelle. Ni cette activation, ni la reprise des tâches ou des inscriptions ne font partie de l’installation privée.

## Vérification et compensation

Les scénarios de `tests/edge/comptes-wg.test.mjs` utilisent le schéma reconstruit avec PostgreSQL en mémoire et des réponses Wargaming fictives. Les deux tests PHP s’exécutent en ligne de commande. Les tests de navigateur interceptent les échanges. `npm run test:database` exige une instance PostgreSQL 17 jetable en boucle locale. Il vérifie notamment la décision concurrente sur deux connexions et le maintien de la fermeture après compensation.

En cas d’échec avant validation de la transaction, arrêter et vérifier l’absence de changement. Après installation, fermer la fonction, maintenir le verrou manuel puis, après accord, appliquer `supabase/rollback/fermer_comptes_wargaming.sql`. Cette compensation rend le service indisponible sans supprimer les preuves ni les décisions, y compris si la maintenance devait être levée. Elle ne réactive ni les anciens codes ni les tâches. Toute remise en service demande une migration contrôlée et une nouvelle décision.
