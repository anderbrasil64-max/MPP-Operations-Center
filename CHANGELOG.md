## Alpha 0.15.0 · 27 décembre 2026

- L’accueil affiche un seul rôle dans le profil. « Mes compétitions » regroupe les soirées par compétition. Le calendrier personnel affiche les dates, tes réponses et tes créneaux en lecture seule.
- « Mon compte » sépare la liaison Discord du réglage des rappels. Les officiers habilités y retrouvent leur tableau de bord, les présences du jour et par compétition, l’effectif, les compétitions et le journal d’activité.
- « Apparence » propose six couleurs et une palette personnalisée. La couleur est enregistrée sur le compte et commune aux deux espaces. Tu la retrouves à la connexion, même sur un autre appareil.

## Alpha 0.14.1 · 27 décembre 2026

- Dans « Compétitions », choisir « Une journée » ou « Plusieurs jours ». Pour une période, sélectionner les jours de la semaine puis saisir les horaires communs, en heure de Paris. Les bornes sont incluses quand leur jour est coché.
- L’aperçu indique les dates retenues, jusqu’à 366 journées par création. Le brouillon conserve le choix des jours, les horaires et les bornes pendant 30 minutes dans le même onglet.
- Une seule fiche rassemble toutes les journées. Chaque date a sa propre feuille de présence. Le serveur vérifie la période et le grade de l’officier puis enregistre l’ensemble en une transaction. Une nouvelle tentative avec la même référence évite les doublons.

## Alpha 0.14.0 · 24 décembre 2026

- Le commandant voit le délai Wargaming. L’administration actualise les demandes visibles et conserve le filtre de recherche. Une preuve expirée ne permet aucune décision.
- Les officiers peuvent reprendre un brouillon pendant 30 minutes dans le même onglet avec le même dossier vérifié. La déconnexion volontaire efface le brouillon. Une tentative de création conserve sa référence.
- Le calendrier mensuel, les réponses attendues, la liaison Discord et les 30 dernières réponses passées sont accessibles depuis le profil. Le décompte par créneau distingue les remplaçants. L’objectif saisi est une simulation personnelle.
- Le site livre des fonds WebP adaptés et charge l’administration à la demande. L’installation sur l’écran d’accueil dépend du navigateur et nécessite une connexion.
- Publication de test sur le schéma existant. Les contrats étendus des deux services restent compatibles avec la console Windows et le site précédent.

# Changelog

## Alpha 0.13.0.4 - Interface MPP (proposition locale)

- Unifie la connexion, les espaces joueur et officier, les formulaires et les tableaux.
- Ajoute une navigation adaptée au rôle existant et six couleurs d’accent locales.
- Conserve les contrôles d’accès et les deux correctifs de présences de la version 0.13.0.3.
- Embarque le visuel alpin dans le manifeste Pages. Aucune modification du schéma de données.

## Alpha 0.13.0.3 - Lecture des présences (proposition)

- Conserve les créneaux enregistrés des présents et des remplaçants quand la
  compétition est fermée. Les champs restent en lecture seule.
- Indique clairement les journées sans compétition dans la vue officier.
- Ajoute trois scénarios de régression sur ordinateur, tablette et mobile.

## Alpha 0.13.0.2 - Icônes d’actions (prévisualisation locale)

- Ajoute un registre SVG local et sûr pour les boutons, sans dépendance externe ni
  modification des noms accessibles.
- Conserve les proportions validées de l’accueil et du tableau de bord Officier sur
  desktop, tablette et mobile.
- Porte le manifeste Pages à 21 fichiers runtime avec `js/icons.js`.

## Alpha 0.13.0 - Security & Reliability (release candidate)

> Etat: prepare localement. Ce journal ne signifie ni migration appliquee, ni Edge
> Function deployee, ni test SQL/RLS execute sur une base isolee.

### Securite

- Prepare le remplacement des credentials en clair par des hashes bcrypt, sans mot de
  passe privilegie de secours, avec limitation des tentatives et evenements rediges.
- Ajoute des sessions opaques courtes: joueur lie a `joueur_id`, admin en memoire
  uniquement, expiration absolue/inactivite et revocation serveur.
- Remplace l'API navigateur par deux passerelles RPC sessionnelles; les decisions de
  role, statut et identite sont prises en base.
- Prepare le cutover qui retire les lectures/ecritures de tables, sequences et RPC
  historiques aux roles navigateur tout en conservant les API minimales.
- Supprime les sinks HTML et handlers inline identifies, ajoute CSP, dependance
  navigateur epinglee, auto-hebergee et logs rediges.

### Integrite et fiabilite

- Ajoute identifiants joueur/date, backfills, FK composites, unicites, controles de
  statut et synchronisation transitoire des anciens champs.
- Prepare des reservations Discord atomiques avec lease, fragments figes, empreinte,
  etats `en_cours/envoye/echec/incertain`, retries bornes et revue manuelle.
- Versionne les huit Edge Functions connues avec helpers communs de CORS,
  authentification, corps bornes, deadlines et logs securises.
- Prepare la maintenance de retention des sessions, tentatives, evenements et demandes
  Discord expirees; aucun Cron distant n'est cree ou modifie par le RC.

### Qualite et exploitation

- Modularise progressivement le frontend sans framework, ajoute dialogues accessibles,
  focus/clavier, responsive, metadonnees gestionnaire de mots de passe et favicon.
- Ajoute outillage npm epingle, tests statiques/unitaires/Edge/Playwright/accessibilite,
  contrats SQL, CI Deno et controles de securite.
- GitHub Pages construit un artefact exact de 21 fichiers en liste blanche, jamais la
  racine du depot.
- Ajoute documentation d'architecture, migrations `01-07`, compensations, deploiement,
  rollback, tests, exploitation, sauvegarde et rotation/nettoyage historique.

### Conditions de publication

- Rotation manuelle de toute categorie historiquement exposee.
- Credential personnel configure pour chaque compte privilegie actif et code d'acces
  configure pour chaque joueur actif.
- Migrations et compensations repetees sur une base isolee, y compris RPC/RLS,
  concurrence Discord et restauration.
- Publication dans l'ordre documente, cutover `06` apres frontend/Edge compatibles,
  puis nettoyage irreversible `07` dans une fenetre separee.
