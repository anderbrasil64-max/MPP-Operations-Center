# MPP · Préparation de la mise en service

## Alpha 0.13.0.16 · Procédure actuelle

Le site accepte uniquement Wargaming EU pour les joueurs. Le contrôle OVHcloud vérifie le clan et le grade. Le propriétaire utilise son compte Auth réservé et son second facteur. Aucune authentification de joueur ne donne les droits techniques.

### Accéder à la direction

1. Utiliser la console Windows habituelle ou ouvrir directement https://mpp-clan.fr/ dans un onglet sans session joueur. Cliquer sur **Administration** en dessous de la connexion Wargaming.
2. Saisir l’adresse et le mot de passe du compte réservé puis les six chiffres de l’application d’authentification. Aucun lien par courriel ou code joueur ne donne cet accès.
3. Vérifier la file et le temps restant dans **Sécurité**. Utiliser **Se déconnecter** pour fermer la session. Une nouvelle authentification est requise après rechargement. Si le navigateur signale une fermeture distante incertaine, vérifier la fin de la session sur le serveur.

### Décider d’une demande

1. Le joueur se connecte et attend une décision. Le propriétaire peut présenter son profil de joueur de la même façon.
2. Depuis la console privée, actualiser la liste puis examiner le dossier. Vérifier le pseudo et le grade renvoyés par le serveur. Le commandant doit avoir une preuve de moins de cinq minutes. Son absence ne bloque aucun autre grade.
3. Confirmer le dossier affiché. La confirmation est liée à la session, à la version du dossier, au grade et à une échéance courte. Une nouvelle consultation du clan et un verrou transactionnel précèdent l’écriture. Après une réponse incertaine, actualiser la liste avant toute autre action.
4. Le joueur se reconnecte avec Wargaming après validation. La règle de subordination et l’interdiction d’auto-validation s’appliquent aux officiers connectés comme joueurs.

### Publication de la direction Web

Après les tests, déployer uniquement `mpp-direction-session` avec vérification JWT, puis contrôler le prévol du domaine exact, le refus d’une autre origine et le refus sans session. Publier ensuite l’artefact Pages 0.13.0.16. Vérifier les deux boutons, le retour à l’accueil, les fichiers servis et les journaux sans données personnelles. Ce lot ne requiert ni migration ni modification des tâches.

En cas d’incident, rétablir la version précédente de la fonction réservée à Windows puis l’artefact Pages 0.13.0.15 vérifié. Contrôler que l’accès Web à la direction est fermé et que Wargaming reste disponible. Conserver intégralement les décisions enregistrées, Auth et les protections de la base.

### Historique du basculement Wargaming seul en 0.13.0.15

- Contrôler les 18 versions précédentes, répéter sur une base isolée et comparer la simulation CLI liée à la seule migration `alpha_0_13_0_wargaming_seul`. Vérifier l’archive chiffrée hors dépôt par restauration en mémoire.
- Fermer les écritures et suspendre les tâches. Vérifier les comptes, l’intégrité, les tâches et la file HTTP. Appliquer la migration en phase 06. Elle remplace la signature de `mpp_wg.ouvrir` et crée la contrainte de nullité des trois anciens champs, sans supprimer de données.
- Déployer les deux services compatibles et vérifier les refus. La remise à zéro initiale est une opération distincte, transactionnelle et à usage unique autorisée par le propriétaire. Elle cible les 18 tables applicatives et valide la contrainte dans la même transaction. Préserver l’état de livraison, les séquences, la configuration, le coffre et Auth. Ne jamais intégrer cette opération dans un déploiement récurrent.
- Vérifier le résultat avant de rouvrir sans tâches. Contrôler le départ et l’annulation de la connexion, puis reprendre séparément les trois tâches qualifiées. Conserver la diffusion collective désactivée. Publier l’artefact vérifié et contrôler les réponses HTTPS et les ressources versionnées.
- En cas d’écart, fermer les écritures et les tâches, garder la contrainte et l’ancien accès fermé. Corriger le service compatible sous maintenance. Toute récupération d’archive se fait sur une copie isolée sans remettre de codes, de sessions ni de privilèges historiques en production.

## Archives des qualifications antérieures

Les essais ci-dessous documentent l’ancien blocage du profil personnel et l’ancien ordre des nominations. Ils ne décrivent plus les règles de production.

## Accès du propriétaire

Le propriétaire dispose d’une identité Auth dédiée. Il est au-dessus du commandant dans la console privée, sans connexion Wargaming, sans présence et sans ligne dans l’effectif. Son profil de joueur reste distinct. La console de décision est uniquement testée sur des données fictives. Elle refuse de démarrer sans référence privée d’exclusion, vérifie que la fiche existe et interdit sa sélection pendant une décision. La route de direction vérifie la maintenance avant toute consultation de dossier. Le mode Windows `direction` reste distinct du contrôle de session.

| Élément | Comportement vérifié | Limite |
| --- | --- | --- |
| Assistant local `direction/acces-prive.ps1` | Inscription réservée, confirmation de l’adresse, création locale du QR, code TOTP, connexion et déconnexion | Hors de Pages. Pas de mot de passe, lien, code ou jeton dans un fichier ou un argument. |
| `mpp-direction-session/controle` | Requête POST sans origine Web, corps JSON vide, JWT du projet, session AAL2, adresse confirmée et facteur TOTP vérifié depuis moins de 15 minutes | Réponse limitée à l’état privé, la maintenance et l’interdiction des décisions. Aucune opération sur les joueurs. |
| Contrôle en base | Le titulaire, le facteur et l’adresse courante doivent correspondre à la configuration privée. Session, facteur, maintenance manuelle et absence d’opération sont revérifiés. | Une déconnexion, une suspension, une modification d’identité ou la levée de la maintenance bloque la vérification. |
| Commandant | Un constat signé de clan et de grade prépare la candidature. Les reprises et la première désignation sont répétées sur une base jetable. | Ce constat ne prouve pas la possession du compte. Aucun dossier réel ni droit attribué. |

### Exploitation et retour arrière

1. Sur un poste privé, utiliser PowerShell 7.3 ou ultérieur en mode STA. Le mode `essai` vérifie hors ligne les vues et le QR avec les composants locaux de Node et npm. Fournir `Projet`, `EmpreinteAdresse` et un `Dossier` de suivi privé hors du dépôt. Vérifier la concordance du projet avec la configuration publique et garder cette empreinte hors du dépôt.
2. Réserver `inscription` et `confirmation` au premier provisionnement supervisé. L’assistant attend alors le signal local `service.pret` après validation du second facteur. Ce signal n’octroie aucun droit. Le mode `connexion` réutilise le facteur déjà vérifié et lance directement le contrôle. Inspecter le dernier état après fermeture. Vérifier la révocation si le contrôle est interrompu.
3. Dans le paquet de déploiement privé uniquement, lier l’empreinte au titulaire Auth confirmé, au facteur et à l’adresse vérifiés indépendamment. Le point d’entrée versionné reste inerte sans cette configuration. Pour la version 12, fournir également `decisions.ts`, `console.ts` et leurs dépendances de `supabase/wargaming/` dans le sous-dossier `wargaming/` du paquet. Adapter les imports relatifs et fournir au serveur le clan et la destination OVH vérifiés. Contrôler le graphe recompilé et la concordance des sources exécutées. Conserver la vérification JWT de la passerelle. Aucun secret de projet à modifier.
4. Si le propriétaire perd son facteur, bloquer les décisions, confirmer son identité par une procédure distincte et revoir la configuration privée après récupération. Aucun ancien rôle ou compte du clan ne sert de secours. Une modification du facteur ne doit jamais provoquer de réassociation automatique.
5. Pour retirer le contrôle, conserver la maintenance et la suspension des tâches. Après autorisation, remplacer le point d’entrée par la version inerte avec contrôle JWT, vérifier le refus anonyme et l’absence de session restante. Préserver le compte Auth et le facteur. Aucune migration à inverser.

## Préparation du commandant

Le candidat repéré doit se connecter lui-même à Wargaming EU. Un pseudo, un classement public et un constat de grade ne suffisent jamais pour lui attribuer une fiche. Si une ancienne fiche existe, exiger aussi sa preuve. En cas d’ambiguïté, suspendre le dossier.

À partir de sa demande inactive au grade Réserviste, appliquer la [procédure du premier commandant](COMPTES_WARGAMING.md). Il faut une seule demande admissible, une preuve récente, un accord nominatif distinct du propriétaire, puis une nouvelle vérification indépendante du grade et de la révision avant toute décision. En cas d’expiration, de départ, de changement de grade ou d’erreur, arrêter. La répétition locale ne sert pas à enregistrer cet accord en production.

## Ce qui reste à faire avant l’ouverture

| Priorité | Contrôle de sortie | Si le contrôle échoue |
| --- | --- | --- |
| Sauvegarde | Confirmer la couverture et la rétention du projet actuel, y compris Auth et les nouvelles tables, et tester la reprise avec le facteur du propriétaire. La restauration de l’archive historique porte sur 13 tables. | Conserver la maintenance. Ne jamais restaurer cette archive seule par-dessus l’état actuel. |
| Anciens accès | Rapprocher les preuves de rotation des signalements SQL historiques et de l’inventaire actuel. Vérifier les accès privilégiés et les quatre secrets de tâche sans en afficher les valeurs. | Traiter les accès non justifiés avant toute reprise. Ne réutiliser aucun ancien secret. |
| Droits | Retirer les autorisations inutiles sur les sept fonctions historiques encore exécutables par les rôles clients. Vérifier les droits effectifs, les rôles hérités, les schémas privés et les politiques de lignes. | Tester retrait et compensation sur copie. Obtenir l’autorisation requise avant une intervention distante. |
| Comptes | Raccorder et qualifier les routes métier, la voie privée de première désignation et l’exclusion de la fiche du propriétaire. Vérifier les onze grades, les départs et la révocation avec les sessions du nouveau parcours. | Refuser toute décision. Ne pas importer les anciens privilèges. |
| Notifications | Qualifier le raccordement des tâches réelles aux préférences, aux rappels à H−12 et H−2 et à la reconfirmation sous 24 h. Tester les doubles appels, les erreurs et la reprise avant le premier envoi autorisé. | Garder les tâches suspendues. Examiner un envoi incertain avant toute nouvelle tentative. |
| Publication | Obtenir une décision d’ouverture distincte. Préparer l’artefact, l’observation des logs expurgés, les tests des rôles et le retour à la maintenance. | Maintenir ou rétablir la fermeture, isoler les tâches et vérifier les sessions. |

Les 17 versions répertoriées avant les rappels concordaient par numéro et par nom lors de la revue. Quatre sources historiques ont été neutralisées dans Git. Ne jamais réintroduire les anciens accès. La phase 06 a son historique distinct. Aucune réparation de registre ni exécution de la phase 07. Pour la migration des rappels, appliquer [les règles de migration](MIGRATIONS.md) et la simulation liée, sans reconduire une exception passée.

## Rappels privés et reprise

1. Refaire le contrôle de restauration et de l’historique avant installation. Isoler les 17 migrations enregistrées et le seul ajout `20261224133134_alpha_0_13_0_notifications_privees.sql`. Vérifier la simulation liée, les quatre tâches inactives, la maintenance et la file HTTP vide. Conserver l’archive précédente. Étendre les sauvegardes aux 19 tables et aux données d’horloge avant le premier usage.
2. La migration ajoute les préférences, la liste des présences à reconfirmer et les remises. Chaque table est privée et gardée pendant la maintenance. Vérifier leurs privilèges, l’intégrité du garde et le gel du temps de réponse pendant une fermeture. Aucun droit applicatif ne dépend d’une ancienne liaison Discord.
3. Déployer séparément le service des comptes avec `rappels.ts`, puis le paquet de tâche à partir de `supabase/wargaming/tache.ts` comme point d’entrée de `rappel-presences-discord`. Inclure le graphe TypeScript et la configuration Deno. Fournir dans la copie privée le clan, la cible OVH et le paramètre d’activation des rappels. Conserver l’authentification de la tâche par son secret existant. Vérifier les refus hors contexte et le comportement en maintenance. Les messages collectifs historiques restent suspendus.
4. Utiliser `supabase/maintenance/ouvrir_sans_relancer.sql` seulement après les contrôles de publication. Vérifier la liaison signée, l’accord personnel, le grade réel, les créneaux et la sélection des membres. Aucune tâche active par défaut. Ne reprendre le traitement privé qu’après vérification de la liste des destinataires, sans message d’essai réel.
5. Le déclencheur suit les présences futures déjà déclarées lors d’une validation. Une réponse modifiée est préservée. La révocation de l’accord coupe les prochains MP. Les deux rappels visent le premier créneau choisi, avec 15 minutes de tolérance. Une réservation ancienne ou une réponse incertaine exige un contrôle humain avant reprise. Si une tâche échoue, la suspendre, refermer les accès, conserver les preuves et vérifier les remises. Ne pas réactiver le traitement collectif pour compenser.

La version 13 ne gère pas le transfert entre deux comptes de jeu. La reconfirmation concerne la validation du dossier personnel. Les essais de double compte restent sur le schéma de simulation.

## Vérification du périmètre personnel sous maintenance

Le mode Windows `controle` limite le parcours à la connexion avec le facteur existant. Il n’inscrit personne et ne propose aucune opération de récupération ou de décision. Le contrôle utilise une requête POST vers `mpp-direction-session/controle` avec un objet vide. Les paramètres du serveur lient séparément le titulaire Auth et sa fiche de jeu à exclure. Le client ne choisit aucun de ces paramètres. Les deux valeurs sont absentes du dépôt.

L’empreinte de la fiche porte sur le préfixe `mpp-exclusion-v1`, son identifiant et son pseudo normalisé, séparés par des deux-points. Vérifier la concordance avec une fiche unique avant installation. Un changement d’identité ou un doublon interrompt le contrôle. Le serveur lit uniquement les éléments nécessaires et vérifie que le filtre partagé avec la console refuse la fiche personnelle. Aucun numéro, rôle ou pseudo n’est renvoyé au client. L’identité de jeu n’est jamais utilisée comme justificatif d’accès administrateur.

Pour conclure, la fenêtre ferme la session locale et vérifie le refus de la même requête après déconnexion. En cas d’incident de serveur, réinstaller le paquet de session antérieur avec la vérification JWT et vérifier le refus anonyme. Contrôler que la maintenance, les liaisons, les décisions et les tâches sont inchangées. La version précédente de session seule exclut les décisions.

## Première désignation

Le mode Windows `direction` utilise une session dédiée avec second facteur. En maintenance, la liste reste vide et aucune validation ne peut commencer. Une fois les inscriptions ouvertes, le commandant doit lui-même déposer son dossier via Wargaming. L’administrateur examine le candidat puis confirme explicitement le nom affiché. La fermeture, l’annulation ou l’expiration ne valent jamais confirmation.

Sur une base PostgreSQL isolée, tester deux appels simultanés avec des connexions et transactions distinctes. Vérifier la concurrence effective, le nombre de droits et de décisions enregistrés, le refus après déconnexion, le rejeu, la panne et le retour arrière. Une réponse incertaine exige de relire la situation. Ne jamais rejouer une confirmation à l’aveugle.

## Vérification reproductible

- Exécuter `npm.cmd test`, les tests d’interface sur ordinateur, tablette et mobile, puis le contrôle Git des différences. Les tests de navigateur utilisent des réponses simulées.
- Vérifier le format et le lint Deno de `supabase/direction`. Exécuter `deno check --frozen --config supabase/direction/deno.json supabase/direction/index.ts supabase/direction/console.ts`. La copie du dépôt reste fermée.
- Sur base jetable, les scénarios de `tests/edge/direction.mjs` exécutent les lectures SQL du contrôle de session avec une identité fictive. Ils vérifient la fermeture, le changement d’adresse, l’expiration, la séparation entre l’officier et le propriétaire et les refus sur sa propre fiche. Compléter par les contrôles PostgreSQL 17 de la branche.
- Les horloges, remises et confirmations de `tests/preproduction/repetition.mjs` et `tests/socle/remises.mjs` sont simulées. Elles ne déclenchent aucun envoi Discord.
