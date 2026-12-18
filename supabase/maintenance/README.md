# MPP · Essai isolé de la fermeture des écritures

Ces fichiers sont **hors du répertoire des migrations automatiques**. Le runner PostgreSQL 17 les charge uniquement dans une base jetable, après la bascule 06 du jeu d’essai. Le code de l’application et le déploiement Pages restent inchangés.

## Périmètre de l’essai

- Installation transactionnelle avec contrôle du schéma et des quatre tâches MPP. L’installation seule laisse l’application ouverte.
- Treize tables, dont les sessions et les files internes. Les déclencheurs vérifient les quatre événements INSERT, UPDATE, DELETE et TRUNCATE. Une instruction sans ligne concernée est également contrôlée.
- Une écriture autorisée garde son verrou partagé jusqu’à la fin de sa transaction. Une fermeture attend les transactions en cours avec un délai borné. Ne jamais supposer la fermeture effective avant le succès de son COMMIT.
- Deux causes de fermeture indépendantes. Une opération automatique se termine seulement sur validation explicite de sa propre référence. Une fermeture manuelle subsiste.
- La première fermeture mémorise les tâches actives. La dernière réouverture restaure uniquement celles-ci si la planification concorde. Un écart oblige à examiner la situation.
- Seule une intervention SQL du propriétaire, explicitement autorisée dans une transaction séparée après les contrôles, peut écrire pendant la fermeture. Son autorisation expire avec cette transaction. Aucun bouton web de pilotage.
- Le retrait est volontaire, vérifié hors fermeture. Il retire les objets de ce lot sans restaurer de droits clients.

## Recette

Le script scripts/run-database-tests.mjs conserve les vérifications existantes de cible locale, de version et de création d’une base temporaire. Son scénario maintenance rejoue les migrations d’essai, installe une simulation de pg_cron et pg_net, exécute les contrats et utilise des processus psql distincts pour observer les blocages réels. Aucun service Discord n’est sollicité. Les lignes MPP-62 PASS identifient les étapes vérifiées dans le journal.

## Recette 6.5 avec les extensions réelles

Sur la branche d’essai, GitHub Actions lance également `bash scripts/test-maintenance-extensions.sh`. Le script utilise Docker, Go et Node.js. Il initialise deux conteneurs successifs sans route externe, avec PostgreSQL 17.6, pg_cron 1.6.4 et pg_net 0.20.3. Les données sont fictives. Les quatre tâches contactent uniquement le récepteur local, en mode connexion SQL puis en mode processus d’arrière-plan.

Une tâche peut être marquée annulée alors que sa connexion est encore active. L’autorisation technique et la dernière réouverture exigent donc un suivi Cron actif et l’absence de connexion résiduelle. En cas de refus P6207, rester fermé et contrôler les travaux en cours avant de réessayer. Une requête déjà transmise par pg_net peut être absente de sa file. Il faut toujours vérifier les envois externes séparément.

## Limites avant un éventuel déploiement

- Vérifier les droits du propriétaire et les vraies extensions sur une préproduction dédiée. Le double de test ne lance pas de tâche.
- Une requête déjà transmise à un service externe peut encore aboutir. Il faut suspendre les nouveaux envois, contrôler les réponses distantes, attendre les travaux en vol et vérifier l’absence de renvoi après interruption. Une tâche déjà en cours peut demander une réconciliation manuelle.
- Ce lot ne bloque ni les lectures ni les changements de schéma par un propriétaire SQL. Il ne couvre pas automatiquement les futures tables. Vérifier de nouveau la liste avant toute évolution. Les séquences et les schémas gérés par la plateforme ne font pas partie des treize tables.
- Les anciennes procédures peuvent convertir l’erreur de maintenance en erreur générique. Il faudra encore traiter les messages côté client, les délais de 24 h et 48 h et le raccordement des mises à jour.
- Aucun déploiement à distance ni aucune remise à zéro dans le cadre de cet essai.
