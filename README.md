# Mes révisions

Application mobile-first de révision pour les étudiants : la création d’un compte avec nom ou la connexion est nécessaire avant d’accéder aux cours, exercices, quiz et outils IA. Un compte permet de retrouver ses données sur plusieurs appareils.

## Démarrage local

1. Installer Node.js 20 ou plus récent.
2. Installer les dépendances avec `npm install`.
3. Copier `.env.example` vers `.env` et renseigner `GROQ_API_KEY` et `DATABASE_URL`.
4. Lancer `npm start`, puis ouvrir <http://127.0.0.1:8000>.

L’IA peut aussi utiliser la clé personnelle saisie dans **Réglages**. Celle-ci reste dans le stockage local de l’appareil et n’est pas synchronisée au compte.

## Comptes et synchronisation

Les comptes utilisent PostgreSQL via Neon et l’API serverless Vercel. Ajouter `DATABASE_URL` dans l’environnement **Production** de Vercel et dans `.env` pour le développement local. Les tables des comptes, sessions, données, quotas et limites de connexion sont créées automatiquement au premier appel. Le nom est demandé à la création. Le mot de passe demande au moins 8 caractères et doit être confirmé à la création. Les mots de passe sont dérivés avec scrypt; les sessions sont stockées sous forme de condensat et transmises dans un cookie HTTP-only.

Les cours importés par l’utilisateur, la progression, les favoris, la série de révision, le thème et le modèle IA choisi sont synchronisés. Les clés Groq personnelles restent uniquement sur leur appareil. Le cours de démonstration sert de référence interne à la génération IA, mais n’est pas affiché dans le compte étudiant : un nouvel espace est vide jusqu’à l’importation du premier document.

## Quotas IA

Pour préserver la clé Groq du site, la clé serveur est limitée à 6 parties de génération de cours et 15 demandes au tuteur par compte et par jour, ainsi qu’à un budget quotidien global partagé. Une importation de document volumineux peut consommer plusieurs parties. Une clé Groq personnelle configurée dans **Réglages** contourne le quota de l’application; les limites de Groq continuent de s’appliquer à cette clé.

## IA et clé Groq

`GROQ_API_KEY` est lue par le serveur et ne doit jamais être ajoutée au dépôt. `.env` est ignoré par Git. Depuis **Réglages**, une clé personnelle active remplace la clé serveur pour les demandes IA de cet appareil.

## Mode hors ligne et panne de Neon

Après une première connexion sur un appareil, le shell PWA et les données locales permettent de relire les cours déjà présents sans réseau. Les changements sont placés dans une file locale puis synchronisés au retour de Neon. Les nouvelles connexions, créations de compte, synchronisations distantes et demandes IA attendent le retour du service; une clé Groq personnelle ne contourne pas l’indisponibilité de la base qui vérifie la session. Garde une exportation depuis **Réglages** pour les sauvegardes importantes, car effacer les données du navigateur peut supprimer les changements qui n’ont pas encore été synchronisés.

## Installation PWA

Le site peut être installé depuis un navigateur compatible sur une adresse HTTPS. Les cours téléchargés sur l’appareil restent lisibles hors ligne. Les pages inconnues affichent une page 404 dédiée.

## Fichiers principaux

- `app.js`, `cours.js`, `ia.js` : navigation, cours, exercices et fonctions IA.
- `account.js`, `api/account.js` : session de compte et synchronisation PostgreSQL.
- `api/chat.js`, `server.js` : API Groq et serveur local.
- `index.html`, `style.css`, `manifest.webmanifest`, `sw.js`, `pwa.js`, `icons/` : interface responsive et PWA.
