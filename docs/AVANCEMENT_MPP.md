# MPP · Progression vers l’ouverture

Chaque bilan MPP se termine par une jauge et son pourcentage. Le calcul suit dix étapes de même poids. Une étape partiellement testée ne rapporte aucun point. Le pourcentage indique la part des étapes franchies. Il ne mesure ni le temps restant ni le nombre de droits déjà ouverts au public.

| Étape | Critère vérifiable | État au 23 décembre 2026 |
| --- | --- | --- |
| 1 | Maintenance, suspension des tâches et répétition de restauration | Validée |
| 2 | Vérification de l’identité Wargaming et liaison privée avec OVHcloud | Validée |
| 3 | Conservation des fiches, validation hiérarchique, révocation et première désignation en simulation | Validée |
| 4 | Présences personnelles et feuille collective vérifiées sur comptes fictifs | Validée |
| 5 | Gestion des compétitions, contrôle des dates et des modifications concurrentes | Validée |
| 6 | Demande Discord, réception d’une identité fictive et décision d’un supérieur | Validée |
| 7 | Droits des onze grades, vérifications PostgreSQL et interface sur trois formats | Validée |
| 8 | Qualification réelle du parcours intégré sous accès restreint, dont Discord et les notifications | Validée |
| 9 | Préparation de production, revue des secrets et sauvegardes, procédure du commandant et accord nominatif séparé | À faire |
| 10 | Mise en service autorisée, vérification du site, des accès, des tâches et du retour arrière | À faire |

Le 23 décembre, l’étape 8 a confirmé l’identité Wargaming, le clan via OVHcloud, l’interaction Discord signée et la réception d’un seul MP privé. Les deux fonctions de test ont été restaurées. Le site et les tâches restent fermés. La console de l’administrateur est validée en simulation. La configuration du propriétaire réel et la qualification des rappels planifiés restent à réaliser avant ouverture. Le suivi détaillé de livraison reste dans [la liste de vérification](RELEASE_CHECKLIST.md).

## Suivi de l’étape en cours

La fenêtre Windows de `scripts/suivi-mpp.ps1` lit un état JSON local toutes les 600 ms. La lancer avec PowerShell 7, en mode STA, avec le paramètre `-Fichier` suivi du chemin local. Le fichier et l’accusé de lecture restent hors du dépôt. Le suivi se ferme sans interrompre les essais. L’animation signale un contrôle en cours. Seuls les contrôles effectivement validés font avancer le pourcentage.

Le fichier donne le numéro de l’étape (`step`), le nombre d’étapes (`total`), le pourcentage global (`global`), les libellés (`items`), les numéros validés à partir de 1 (`completed`), le numéro courant (`active`), le statut, le détail et l’heure (`status`, `detail`, `stamp`). Le mode vaut `running`, `paused` ou `done`. Ne jamais y inscrire de code, d’adresse privée, d’identifiant ou de donnée de connexion. Lors d’une reprise, relire les résultats et le dernier état avant d’avancer.

Pour l’étape 8, chaque contrôle validé représente un huitième de la jauge locale. La fenêtre affiche la partie entière du pourcentage.

1. Vérifier la fermeture et l’état initial du projet réel.
2. Isoler la console privée et vérifier son interface sur trois formats.
3. Vérifier la décision au-dessus du commandant, les refus et la révocation.
4. Rejouer les tests locaux et les contrôles GitHub, dont PostgreSQL 17.
5. Obtenir la confirmation de Wargaming et d’OVHcloud pour le compte autorisé.
6. Confirmer l’interaction signée depuis le compte Discord autorisé.
7. Confirmer la réception de l’unique notification privée.
8. Fermer l’essai, comparer les fonctions, vérifier les comptes et les tâches.

Le test de notification est une exception individuelle autorisée. Aucun appel vers Discord ne fait partie des tests automatisés. Le passage à l’étape 9 ne donne aucun droit de production.

[Validation technique de l’étape 8](https://github.com/anderbrasil64-max/MPP-Operations-Center/actions/runs/51454122173)

**Étape 8 · 8 contrôles sur 8**

🟦🟦🟦🟦🟦🟦🟦🟦 **100 %**

**Progression avant ouverture · 8 étapes sur 10**

🟩🟩🟩🟩🟩🟩🟩🟩⬜⬜ **80 %**
