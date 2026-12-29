const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const accountApi = require('./api/account');

const ROOT = __dirname;
const KEY_FILE = path.join(ROOT, '.env');
const TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};

function loadEnv() {
  if (!fs.existsSync(KEY_FILE)) return;
  for (const line of fs.readFileSync(KEY_FILE, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (match && process.env[match[1]] === undefined) {
      process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
}

function json(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(JSON.stringify(payload));
}

async function groq(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Méthode non autorisée.' });
  const host = String(req.headers.host || '').toLowerCase();
  if (!new Set([`127.0.0.1:${port}`, `localhost:${port}`]).has(host)) {
    return json(res, 403, { error: 'Hôte local refusé.' });
  }
  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host.toLowerCase() !== host) return json(res, 403, { error: 'Origine refusée.' });
    } catch {
      return json(res, 403, { error: 'Origine invalide.' });
    }
  }
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 2_000_000) return json(res, 413, { error: 'Requête trop volumineuse.' });
  }

  let body;
  try { body = JSON.parse(raw); }
  catch { return json(res, 400, { error: 'Requête JSON invalide.' }); }

  if (!Array.isArray(body.messages) || body.messages.length === 0 || body.messages.length > 30) {
    return json(res, 400, { error: 'Messages manquants ou invalides.' });
  }
  if (body.apiKey !== undefined && (typeof body.apiKey !== 'string' || body.apiKey.length > 512)) {
    return json(res, 400, { error: 'Clé API personnelle invalide.' });
  }
  const personalKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
  const apiKey = personalKey || process.env.GROQ_API_KEY;
  if (!apiKey) {
    return json(res, 503, { error: 'Aucune clé active : ajoute une clé personnelle ou configure GROQ_API_KEY dans .env.' });
  }
  const messages = body.messages.filter(m => m && ['system', 'user', 'assistant'].includes(m.role) && typeof m.content === 'string');
  if (messages.length !== body.messages.length) return json(res, 400, { error: 'Format des messages invalide.' });

  const model = typeof body.model === 'string' && /^[\w./-]{1,100}$/.test(body.model)
    ? body.model
    : (process.env.GROQ_MODEL || 'openai/gpt-oss-120b');

  try {
    const upstream = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      signal: AbortSignal.timeout(120_000),
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.3,
        max_completion_tokens: 4500,
        ...(body.json === true ? { response_format: { type: 'json_object' } } : {})
      })
    });

    const result = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      return json(res, upstream.status, {
        error: result.error?.message || `Erreur Groq ${upstream.status}`,
        retryAfter: upstream.headers.get('retry-after')
      });
    }
    const content = result.choices?.[0]?.message?.content;
    if (typeof content !== 'string') return json(res, 502, { error: 'Réponse IA vide ou invalide.' });
    return json(res, 200, { content });
  } catch (error) {
    const status = error.name === 'TimeoutError' ? 504 : 502;
    return json(res, status, { error: status === 504 ? 'Groq met trop de temps à répondre.' : 'Connexion à Groq impossible.' });
  }
}

loadEnv();
const port = Number(process.env.PORT || 8000);
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  if (pathname === '/api/chat') return groq(req, res);
  if (pathname === '/api/account') {
    req.query = Object.fromEntries(url.searchParams.entries());
    req.body = {};
    if (req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 2_000_000) return json(res, 413, { error: 'Données trop volumineuses.' });
      }
      try { req.body = raw ? JSON.parse(raw) : {}; }
      catch { return json(res, 400, { error: 'Requête JSON invalide.' }); }
    }
    res.req = req;
    res.status = status => { res.statusCode = status; return res; };
    res.json = value => json(res, res.statusCode || 200, value);
    return accountApi(req, res);
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Méthode non autorisée.' });

  let requested;
  try { requested = decodeURIComponent(pathname); }
  catch { return json(res, 400, { error: 'Chemin invalide.' }); }
  if (requested === '/') requested = '/index.html';
  if (requested.split('/').some(part => part.startsWith('.'))) return json(res, 404, { error: 'Introuvable.' });

  const filename = path.resolve(ROOT, `.${requested}`);
  if (!filename.startsWith(ROOT + path.sep)) return json(res, 403, { error: 'Accès refusé.' });
  fs.stat(filename, (statError, stat) => {
    if (statError || !stat.isFile()) return json(res, 404, { error: 'Introuvable.' });
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(filename)] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-cache'
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filename).pipe(res);
  });
});

server.on('error', error => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Le port ${port} est déjà utilisé. Ferme l'ancien serveur (souvent python http.server), puis relance node server.js.`);
    process.exitCode = 1;
    return;
  }
  throw error;
});
server.listen(port, '127.0.0.1', () => {
  console.log(`Mes révisions : http://127.0.0.1:${port}`);
  if (!process.env.GROQ_API_KEY) console.log('Configure GROQ_API_KEY dans .env pour activer l’IA.');
});
