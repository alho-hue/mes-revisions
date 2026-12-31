# Mes révisions

Application personnelle de révision, maintenant organisée pour plusieurs comptes. Chaque étudiant retrouve ses cours importés, sa progression, ses favoris, ses notes et ses conversations IA sur ses appareils.

## Lancer en local

1. Installer Node.js 20 ou plus récent.
2. Lancer `npm install`.
3. Copier `.env.example` vers `.env`, puis ajouter `DATABASE_URL` et, si tu veux utiliser la clé IA du site en local, `GROQ_API_KEY`.
4. Lancer `npm start` et ouvrir <http://127.0.0.1:8000>.

## Comptes et données

PostgreSQL via Neon stocke les comptes, les sessions, les cours importés, les favoris, la progression, les notes, l’historique IA et les réglages. Les mots de passe sont dérivés avec scrypt; les sessions sont conservées sous forme de condensat dans des cookies HTTP-only. Le mot de passe du compte doit avoir au moins 8 caractères et être confirmé à l’inscription.

Un nouveau compte commence sans cours. Le cours intégré au dépôt sert uniquement d’exemple de structure pour la génération IA. L’import accepte PDF avec texte sélectionnable, PowerPoint `.pptx`, CSV, ZIP, texte et fichiers de code. Une présentation PowerPoint scannée ou composée uniquement d’images ne fournit pas de texte à importer.

Les cours sont rangés par matière et date. Tu peux créer des notes mises en forme, les relier à des cours, partager leur texte depuis le menu de partage du téléphone et les imprimer en PDF. Les cours et notes ont aussi un export PDF imprimable depuis Réglages ou le bloc-notes. Les conversations avec l’IA gardent leur historique et reçoivent un titre à partir de la première réponse.

## IA, modèle et quotas

Le champ **Modèle IA** est un réglage du compte : il s’applique aux demandes de cet utilisateur et suit son compte sur ses appareils. Il ne change pas le modèle des autres étudiants.

La clé Groq du serveur est lue dans `GROQ_API_KEY`; garde-la dans l’environnement du serveur Vercel ou dans `.env`, jamais dans Git. Le site autorise jusqu’à 10 parties de génération de cours et 25 demandes au tuteur par compte et par jour lorsqu’il utilise la clé commune, avec un plafond global journalier partagé. Les documents longs comptent comme plusieurs parties. Une clé personnelle active remplace la clé commune pour ce compte; sa suspension revient à la clé du site. Elle reste locale et une copie chiffrée avec le mot de passe du compte est synchronisée pour les autres appareils.

Pour l’hébergement Vercel, ajouter `DATABASE_URL` et `GROQ_API_KEY` dans les variables d’environnement **Production**, puis redéployer. Les tables de comptes, de quotas, de partages et de données se créent au premier appel.

## Google Classroom

L’intégration permet de lister les classes actives, les ressources et les devoirs, puis d’importer leurs fichiers Google Drive dans le générateur de cours. Elle demande un client OAuth Web dans Google Cloud, les API Google Classroom et Google Drive activées, un écran de consentement configuré et ces variables d’environnement :

- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GOOGLE_REDIRECT_URI` — l’URL publique du projet suivie de `/api/classroom-callback`
- `CLASSROOM_TOKEN_ENCRYPTION_KEY` — clé aléatoire de 32 octets en base64 ou hexadécimal

Pour créer le client OAuth Web, ouvre [Google Cloud Console · Identifiants](https://console.cloud.google.com/apis/credentials), configure l’écran de consentement, active les API Classroom et Drive, puis ajoute `https://revision-fr.vercel.app/api/classroom-callback` aux URI de redirection autorisés. Pour générer la clé de chiffrement, lance `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"` et colle le résultat dans `CLASSROOM_TOKEN_ENCRYPTION_KEY`.

Les jetons de renouvellement sont chiffrés côté serveur dans Neon. Le bouton Classroom reste désactivé tant que ces paramètres ne sont pas présents. L’import direct de pièces jointes demande la portée `drive.readonly`, qui couvre la lecture de tout Drive; Google la classe comme portée restreinte. Une publication ouverte à tous peut demander la vérification OAuth de Google et une évaluation de sécurité. [Scopes et vérification Drive](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)

## Partage depuis un téléphone

Sur Android, l’application installée apparaît dans le menu de partage du téléphone pour les fichiers pris en charge jusqu’à 3 Mo. Les fichiers partagés sont stockés temporairement pendant dix minutes puis importés automatiquement. Pour les fichiers plus lourds, ouvrir **Importer** et choisir le fichier. Sur iPhone, choisir le fichier depuis l’application reste l’option prise en charge par Safari.

## Mode hors ligne

Après une première connexion sur un appareil, le shell PWA et les cours déjà synchronisés restent lisibles hors ligne. Les modifications locales sont mises en attente puis synchronisées au retour du réseau. La création de compte, la connexion, Classroom et les demandes IA nécessitent une connexion. Garde une sauvegarde exportée si tu effaces les données du navigateur avant leur synchronisation.

## Installation PWA

Le site s’installe depuis un navigateur compatible sur HTTPS. Le manifeste ajoute un raccourci vers les cours et l’examen blanc; les pages inconnues affichent une vraie page 404.

## Principaux fichiers

- `index.html`, `style.css`, `app.js`, `cours.js`, `ia.js` — interface, navigation, cours, notes et IA.
- `account.js`, `api/account.js` — compte, synchronisation et partage de cours.
- `api/chat.js`, `lib/ai-quota.js` — demandes Groq et quotas.
- `api/classroom.js`, `api/classroom-callback.js`, `lib/classroom.js` — OAuth et import Classroom.
- `api/share-target.js`, `manifest.webmanifest`, `sw.js`, `pwa.js` — partage de fichiers et PWA.
