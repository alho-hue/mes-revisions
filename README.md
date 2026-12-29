# Mes révisions

Mon site perso pour organiser mes cours et réviser : fiches, exercices, quiz, simulations et aide par IA. Le projet est pensé d’abord pour mon téléphone et peut aussi être installé comme une application web.

## Lancer le site sur mon ordinateur

1. Installer Node.js 18 ou une version plus récente.
2. Copier `.env.example` vers `.env` et ajouter une clé Groq dans `GROQ_API_KEY` si je veux utiliser l’IA sans clé personnelle dans le site.
3. Dans le dossier du projet, lancer :

   ```bash
   node server.js
   ```

4. Ouvrir <http://127.0.0.1:8000>.

Le site doit être ouvert avec `node server.js` pour que les fonctions IA marchent. Un serveur statique comme `python -m http.server` ne fournit pas l’API `/api/chat`.

## Clé IA

Dans **Réglages**, je peux enregistrer ma clé Groq personnelle. Elle est conservée dans le stockage local de ce navigateur et reste prioritaire tant qu’elle est active. Je peux la suspendre ou la supprimer pour revenir à la clé du serveur. Elle n’est pas incluse dans les exports de cours ni dans le dépôt.

La clé serveur se configure uniquement dans `.env`. Ce fichier est ignoré par Git. Après toute modification de `.env`, je redémarre `node server.js`.

## Installation sur téléphone

Depuis une adresse HTTPS, le navigateur compatible peut proposer l’installation du site. Les pages déjà chargées restent accessibles hors connexion; les demandes à l’IA nécessitent Internet.

## Données

Les cours créés, la progression et les réglages sont enregistrés dans le navigateur. Je peux exporter mes cours depuis Réglages pour en garder une copie. Effacer les données du navigateur peut supprimer ces informations.

## Structure

- `index.html`, `style.css` : interface responsive au style néo-brutaliste.
- `app.js`, `cours.js`, `ia.js` : navigation, contenu pédagogique et fonctions IA.
- `server.js` : serveur local et relais Groq.
- `api/chat.js` : endpoint IA pour l’hébergement Vercel.
- `manifest.webmanifest`, `sw.js`, `pwa.js`, `icons/` : installation et cache hors ligne.
