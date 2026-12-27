# Publication de test Alpha 0.14.1

1. Partir de la 0.14.0 (210139b). Vérifier sur copie la création sur un jour et sur plusieurs jours, les week-ends, les limites de période, les changements d’heure, la reprise et les horaires communs. Vérifier les onze grades, les réponses indépendantes et le rejet complet en cas de saisie invalide. Les tests utilisent des comptes fictifs, sans envoi Discord.
2. Après les contrôles du dépôt et de GitHub, comparer le code déployé à la base de départ et mettre à jour uniquement activites.ts dans mpp-comptes-wg en préservant le point d’entrée privé et les paramètres d’authentification. Aucun changement de schéma, de tâche ou de secret. Ne pas rejouer les migrations.
3. Vérifier les refus hors session. Publier depuis main avec la phrase de la version et les six attestations vérifiées. Contrôler les ressources, les versions, les chemins techniques, les services et les journaux. Ne pas créer de compétition réelle pour le test.
4. Si nécessaire, inverser le changement dans un nouveau commit, contrôler puis republier la 0.14.0. Son interface gère déjà les compétitions à plusieurs dates. Rétablir ensuite le module serveur précédent si nécessaire, sans modifier les données ni les accès.

## Publication de test Alpha 0.14.0

Pour cette version, la base reste au niveau Wargaming seul. Ne rejouer ni migration, ni amorçage, ni tâche planifiée. Conserver les paramètres propres au projet des deux points d’entrée déployés et les protections JWT existantes. Vérifier le retour Wargaming, la preuve de cinq minutes, les trois profils, les refus et les expirations sur copie. Aucun envoi Discord réel pendant les essais.

Après validation des contrôles, déployer les seules extensions de mpp-comptes-wg et mpp-direction-session, vérifier leurs réponses puis lancer Pages depuis main avec la phrase de la version et les six attestations. Contrôler le contenu du site et la disponibilité des services.

Pour revenir à la version précédente, créer un commit inverse à partir du point de retour 9ebc7bb, vérifier les tests et republier l’interface 0.13.0.16. Les anciens clients restent compatibles avec les services 0.14.0. Rétablir les fichiers antérieurs des deux services si nécessaire, en conservant les configurations privées. Ne pas restaurer de données ni de codes de connexion.

## Liste historique Alpha 0.13.0

Consulter d’abord la [préparation de production](PREPARATION_PRODUCTION.md). Les contrôles historiques ci-dessous documentent aussi l’ancien parcours. Les opérations de bootstrap et de bascule déjà effectuées ne sont pas à rejouer. Aucun ancien rôle SuperAdmin ne donne accès à la direction privée. Une vérification préparée ne vaut pas exécution.

## Revue et environnement isole

- [ ] Inventaire redige revu; toutes les rotations requises confirmees.
- [ ] Aucun joueur actif sans hash d'acces, aucun privilegie actif sans hash admin.
- [ ] Après `01`, le propriétaire SQL a exécuté le bootstrap avec le seul identifiant
  numérique; le code généré et retourné une fois a été enregistré directement dans le
  gestionnaire de mots de passe, puis le terminal a été effacé et fermé. Aucun credential
  n'était présent dans la requête, un fichier, le SQL Editor, Git, un chat ou un journal.
- [ ] Backup/PITR confirme et restauration reellement testee en environnement isole.
- [ ] `01-07`, pretransition et compensations revues par ordre/timestamp.
- [ ] Gate PostgreSQL 17 jetable vert dans l'ordre: fixture, prerequis, bootstrap,
  `01-05`, seed synthétique, drift ACL/policies, `06`, concurrence à deux connexions,
  tests pré-nettoyage, `07`, contrat et tests post-nettoyage.
- [ ] SQL 01/02/03/04/05/06 et `security-definers.sql` verts avant `07`; SQL
  01/02/03/04/06 et contrat adapté verts après `07`.
- [ ] RPC/RLS/privilèges/concurrence et les sept compensations testés dans des bases
  fraîches distinctes, avec rejeu forward et rapport rédigé.
- [ ] Les noms Edge requis sont presents; aucune valeur dans Git/logs/chat.
- [ ] CI, Deno, Playwright, accessibilite, artefact et scans verts.
- [ ] Toutes les actions GitHub sont epinglees par SHA; aucun workflow ne reference un
  secret, une URI PostgreSQL ou un service libpq.
- [ ] `deploy-pages.yml` n'a aucun trigger `push`; seul un dispatch manuel cible
  `main`, avec phrase exacte, six attestations et protection `github-pages`.
- [ ] Tous les credentials exposes/privilegies de l'inventaire redige sont rotates;
  le scan complet des refs/objets Git est revu sans secret actif non rotate.
- [ ] Les jobs `build` et `postgresql-17` dependent du gate `readiness` avant
  `deploy`; le test SQL utilise uniquement son service local jetable.

## Deploiement approuve

- [ ] `migration list --linked` aligne.
- [ ] `db push --dry-run --linked` contient seulement le lot approuve.
- [ ] Accord explicite enregistre avant chaque phase distante.
- [ ] Aucun workflow n'execute de migration distante; les phases reelles restent
  manuelles, revues et approuvees.
- [ ] Pretransition puis migrations `01-05` appliquees dans l'ordre.
- [ ] Bootstrap initial généré côté SQL, session SuperAdmin ouverte, puis codes manquants
  provisionnés; précontrôles `06` à zéro.
- [ ] Le cutover a supprimé tout drift de grants/policies sur les sept tables, y compris
  les droits hérités de `PUBLIC`; aucun OID de RPC browser requis n'est `NULL`.
- [ ] **Huit** Edge Functions deployees et authentification negative/nominale verifiee.
- [ ] Smoke tests backend/Edge termines avant Pages; logs rediges et versions confirmees.
- [ ] Dispatch Pages lance manuellement depuis `main` avec la confirmation exacte
  `DEPLOY ALPHA 0.13.0 - Security & Reliability`, les six attestations et l'accord
  de l'environnement si configure.
- [ ] Pages publie uniquement les 26 fichiers autorisés de `site-dist/` pour cette version, sans la direction privée.
- [ ] Cutover `06` applique seulement apres smoke tests frontend/Edge.
- [ ] Cron reactives un par un; maintenance quotidienne configuree et observee.
- [ ] Nettoyage `07` laisse pour une fenetre ulterieure et une approbation distincte.

## Validation production

- [ ] Joueur: connexion, presence, refresh, expiration, deconnexion, inactif/suspendu,
  usurpation refusee et Discord lie/non lie.
- [ ] Officier: session/expiration, dashboard, joueurs, competitions, journal, aujourd'hui,
  sans-reponse et actions SuperAdmin refusees.
- [ ] Propriétaire distinct, second facteur, exclusion de sa fiche de joueur et révocation. Les anciens privilèges SuperAdmin ne sont pas repris.
- [ ] Tables/RPC historiques refusees; privileges et RLS conformes.
- [ ] Liaison Discord, anti-doublon, concurrence/echec partiel testes sans spam reel.
- [ ] HTTP 200, version/cache corrects et chemins techniques 404.
- [ ] Logs rediges observes pendant au moins deux intervalles Cron.

## Cloture

- [ ] Rapport final, risques residuels, plan rollback et point de restauration archives.
- [ ] Changelog et documentation correspondent au code deploye.
- [ ] Aucun secret ou credential dans le rapport de release.
