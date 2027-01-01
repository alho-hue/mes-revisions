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

L’intégration liste les cours Classroom accessibles (actifs, archivés et en préparation), les ressources de la classe, les documents, les liens, les formulaires et les devoirs. L’IA peut créer un cours depuis les descriptions Classroom ou depuis un fichier Drive choisi. Le sélecteur officiel Google demande l’autorisation pour chaque fichier Drive choisi; le site ne parcourt pas le reste du Drive. Elle demande un client OAuth Web, le sélecteur Google Drive et les API Classroom, Drive et Picker activés dans Google Cloud, ainsi que ces variables :

- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GOOGLE_REDIRECT_URI` — l’URL publique du projet suivie de `/api/classroom-callback`
- `CLASSROOM_TOKEN_ENCRYPTION_KEY` — clé aléatoire de 32 octets en base64 ou hexadécimal
- `GOOGLE_CLOUD_PROJECT_NUMBER` — numéro public du projet Google Cloud, utilisé comme identifiant Picker
- `GOOGLE_PICKER_API_KEY` — clé API restreinte aux API Google Picker et Drive, et aux référents HTTPS du site et de `docs.google.com`

Le client OAuth utilise `openid`, `email`, les lectures Classroom nécessaires et `drive.file`. Le sélecteur Drive limite l’accès aux fichiers choisis par l’utilisateur. La portée `drive.file` évite la lecture globale de Drive. Les portées Classroom peuvent quand même demander une validation OAuth Google avant d’ouvrir l’application à tous les comptes. Pour le déploiement Vercel, garder les secrets OAuth et la clé de chiffrement en variables Secret. La clé Picker est publique par conception, mais doit être restreinte par API et par référents Web.

Les jetons de renouvellement sont chiffrés côté serveur dans Neon. Avant chaque création IA à partir d’un document ou de descriptions Classroom, le site explique quelles données partent au fournisseur IA configuré et demande une confirmation. L’utilisateur peut déconnecter Google ou supprimer son compte et les données associées. Les pages publiques de confidentialité et de conditions sont servies par `/confidentialite.html` et `/conditions.html`.

**Disponibilité OAuth :** tant que l’application Google OAuth est à l’état « Test », seuls les comptes ajoutés comme utilisateurs de test peuvent connecter Classroom. L’accès aux autres comptes exige la publication et, pour les portées sensibles, la validation Google. La publication du site Vercel seule ne change pas cette restriction.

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
