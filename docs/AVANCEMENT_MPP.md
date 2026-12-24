# MPP · Progression vers l’ouverture

Chaque bilan MPP se termine par une jauge et son pourcentage. Le calcul suit dix étapes de même poids. Une étape partiellement testée ne rapporte aucun point. Le pourcentage indique la part des étapes franchies. Il ne mesure ni le temps restant ni le nombre de droits déjà ouverts au public.

| Étape | Critère vérifiable | État de la préparation |
| --- | --- | --- |
| 1 | Maintenance, suspension des tâches et répétition de restauration | Validée |
| 2 | Vérification de l’identité Wargaming et liaison privée avec OVHcloud | Validée |
| 3 | Création via Wargaming, validation hiérarchique et révocation sur des comptes de test | Validée |
| 4 | Présences personnelles et feuille collective vérifiées sur comptes fictifs | Validée |
| 5 | Gestion des compétitions, contrôle des dates et des modifications concurrentes | Validée |
| 6 | Demande Discord, réception d’une identité fictive et décision d’un supérieur | Validée |
| 7 | Droits des onze grades, vérifications PostgreSQL et interface sur trois formats | Validée |
| 8 | Qualification réelle du parcours intégré sous accès restreint, dont Discord et les notifications | Validée |
| 9 | Préparation de production, revue des secrets et sauvegardes, candidature du commandant sous réserve d’un accord nominatif séparé | Préparation validée |
| 10 | Mise en service autorisée, vérification du site, des accès, des tâches et du retour arrière | Contrôles de publication |

**Révision Alpha 0.13.0.15.** La première connexion crée une nouvelle fiche via Wargaming seul. Le propriétaire peut valider n’importe quel membre vérifié, y compris son profil joueur, depuis sa console privée. La nomination du commandant est indépendante de l’ouverture. Consulter la [procédure actuelle](PREPARATION_PRODUCTION.md) et la [liste de vérification](RELEASE_CHECKLIST.md).

## Historique des essais précédant l’ouverture

Le 23 décembre, l’étape 8 a confirmé l’identité Wargaming, le clan via OVHcloud, l’interaction Discord signée et la réception d’un seul MP privé. Les deux fonctions de test ont été restaurées. Le site et les tâches restent fermés. Le propriétaire a vérifié sa connexion privée avec son second facteur, puis la fermeture de sa session. Wargaming a confirmé le grade du candidat. L’accord sur son futur dossier reste à recueillir après sa connexion. Les décisions et les rappels programmés ont été testés sur des données fictives. Les conditions à lever avant l’ouverture figurent dans la [préparation de production](PREPARATION_PRODUCTION.md). Le suivi détaillé de livraison reste dans [la liste de vérification](RELEASE_CHECKLIST.md).

## Suivi de l’étape en cours

La fenêtre Windows de `scripts/suivi-mpp.ps1` lit un état JSON local toutes les 600 ms. La lancer avec PowerShell 7, en mode STA, avec le paramètre `-Fichier` suivi du chemin local. Le fichier et l’accusé de lecture restent hors du dépôt. Le suivi se ferme sans interrompre les essais. L’animation signale un contrôle en cours. Seuls les contrôles effectivement validés font avancer le pourcentage.

Le fichier donne le numéro de l’étape (`step`), le nombre d’étapes (`total`), le pourcentage global (`global`), les libellés (`items`), les numéros validés à partir de 1 (`completed`), le numéro courant (`active`), le statut, le détail et l’heure (`status`, `detail`, `stamp`). Le mode vaut `running`, `paused` ou `done`. Ne jamais y inscrire de code, d’adresse privée, d’identifiant ou de donnée de connexion. Lors d’une reprise, relire les résultats et le dernier état avant d’avancer.

Pour les étapes 9 et 10, la fenêtre affiche la partie entière du pourcentage. Chacun des huit contrôles compte pour un huitième de la jauge locale.

1. Vérifier la fermeture et la version du site.
2. Contrôler et restaurer la sauvegarde isolée.
3. Examiner les secrets et les accès à renouveler.
4. Préparer la passerelle privée du propriétaire.
5. Vérifier ton accès réel et le second facteur.
6. Préparer le dossier du premier commandant.
7. Répéter les rappels et la reconfirmation.
8. Contrôler les tests et la préparation finale.

L’accès administrateur ne permet que la vérification de session. Le contrôle temporaire du candidat est refermé. Aucun dossier réel ni droit joueur créé. La mise en service nécessite une décision distincte et la validation des points encore ouverts.

[Validation technique de l’étape 8](https://github.com/anderbrasil64-max/MPP-Operations-Center/actions/runs/51454122173) · [Contrôles de la branche de test](https://github.com/anderbrasil64-max/MPP-Operations-Center/actions/workflows/ci.yml?query=branch%3Acodex%2Ftest-refonte-mpp-20261219)

## Étape 10 · Installation privée du 24 décembre

Quatre contrôles sont terminés. La sauvegarde des 16 tables a été restaurée deux fois sur une copie isolée. La simulation officielle a précédé le retrait des droits d’exécution des clients sur sept fonctions. La nouvelle version du service privé refuse les huit appels anonymes. Le site reste en maintenance.

| Contrôle | Résultat |
| --- | --- |
| 1. Site, comptes et tâches | Maintenance confirmée, tâches suspendues |
| 2. Sauvegarde et reprise | Données et séquences vérifiées, récupération du second facteur déclarée disponible |
| 3. Anciens accès et secrets | Permissions retirées, inventaire contrôlé, preuves de rotation à compléter avant ouverture |
| 4. Services et rôles | Paquet privé comparé, rôles testés sur des données fictives |
| 5. Direction et premier commandant | Connexion personnelle, clan et grade vérifiés. Accord répété sur copie. Le canal de décision réel et l’accord nominatif restent à vérifier. |
| 6. Rappels et tâches | Répétition isolée, reprise individuelle à valider |
| 7. Livraison et retour arrière | Scénario de réouverture sans tâches répété en isolation, livraison finale à vérifier |
| 8. Ouverture | Aucun déploiement public |

L’administrateur reste distinct, invisible, au-dessus du commandant et sans dépendance à Wargaming. La connexion du candidat ne lui confère aucun droit. La nouvelle procédure d’ouverture décrite dans [les migrations](MIGRATIONS.md) n’a été exécutée que sur une copie.

Le 24 décembre, le candidat a effectué lui-même le contrôle d’identité. Le contrôle temporaire a été refermé et les trois accès de test refusent à nouveau les appels anonymes. Le parcours de la console privée a été répété sur des données fictives. L’inscription normale exigera une nouvelle connexion du candidat et son dossier restera inactif jusqu’à une décision distincte du propriétaire. La jauge ne compte le contrôle 5 qu’une fois celui-ci entièrement validé.

**Étape 10 · 4 contrôles sur 8**

🟦🟦🟦🟦⬜⬜⬜⬜ **50 %**

**Progression avant ouverture · 9 étapes sur 10**

🟩🟩🟩🟩🟩🟩🟩🟩🟩⬜ **90 %**
