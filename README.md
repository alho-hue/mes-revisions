# Mes révisions

Application mobile-first de révision pour les étudiants : cours personnels, leçons, exercices, quiz, examens blancs et aide par IA. Un compte permet de retrouver ses cours et sa progression sur plusieurs appareils.

## Démarrage local

1. Installer Node.js 20 ou plus récent.
2. Installer les dépendances avec `npm install`.
3. Copier `.env.example` vers `.env` et renseigner `GROQ_API_KEY` et `DATABASE_URL`.
4. Lancer `npm start`, puis ouvrir <http://127.0.0.1:8000>.

L’IA peut aussi utiliser la clé personnelle saisie dans **Réglages**. Celle-ci reste dans le stockage local de l’appareil et n’est pas synchronisée au compte.

## Comptes et synchronisation

Les comptes utilisent PostgreSQL via Neon et l’API serverless Vercel. Ajouter `DATABASE_URL` dans l’environnement **Production** de Vercel et dans `.env` pour le développement local. Les tables des comptes, sessions et données sont créées automatiquement au premier appel. Les mots de passe sont dérivés avec scrypt; les sessions sont stockées sous forme de condensat et transmises dans un cookie HTTP-only.

Les cours importés par l’utilisateur, la progression, les favoris, la série de révision, le thème et le modèle IA choisi sont synchronisés. Les clés Groq personnelles restent uniquement sur leur appareil. Le cours de démonstration sert de référence interne à la génération IA, mais n’est pas affiché dans le compte étudiant : un nouvel espace est vide jusqu’à l’importation du premier document.

## IA et clé Groq

`GROQ_API_KEY` est lue par le serveur et ne doit jamais être ajoutée au dépôt. `.env` est ignoré par Git. Depuis **Réglages**, une clé personnelle active remplace la clé serveur pour les demandes IA de cet appareil.

## Installation PWA

Le site peut être installé depuis un navigateur compatible sur une adresse HTTPS. Les ressources de l’application sont mises en cache pour l’ouverture hors ligne; les comptes, la synchronisation et l’IA nécessitent une connexion réseau.

## Fichiers principaux

- `app.js`, `cours.js`, `ia.js` : navigation, cours, exercices et fonctions IA.
- `account.js`, `api/account.js` : session de compte et synchronisation PostgreSQL.
- `api/chat.js`, `server.js` : API Groq et serveur local.
- `index.html`, `style.css`, `manifest.webmanifest`, `sw.js`, `pwa.js`, `icons/` : interface responsive et PWA.
