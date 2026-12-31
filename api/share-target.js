const { randomBytes, createHash } = require('node:crypto');
const { neon } = require('@neondatabase/serverless');

const COOKIE = 'revision_session';
// A base64 response is about 4/3 of the file size. Keep it below Vercel's
// 4.5 MB non-streamed function response cap, with room for JSON metadata.
const MAX_UPLOAD_BYTES = 3 * 1024 * 1024;
let schemaReady;

function reply(res, status, payload) { return res.status(status).json(payload); }
function sharePage(res, status, title, message) {
  const escape = value => String(value || '').replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.end(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · Mes révisions</title><style>*{box-sizing:border-box}body{width:100%;max-width:608px;margin:12vh auto;padding:24px;font:16px system-ui,sans-serif;color:#171717;background:#fffdf6}main{padding:24px;border:2px solid;border-radius:12px;box-shadow:6px 6px 0}h1{font-size:1.5rem}a{display:inline-block;margin-top:16px;padding:12px 18px;border:2px solid;border-radius:8px;background:#ffe14b;color:inherit;font-weight:700;text-decoration:none}</style></head><body><main><h1>${escape(title)}</h1><p>${escape(message)}</p><a href="/#compte">Ouvrir Mes révisions</a></main></body></html>`);
}
function hash(value) { return createHash('sha256').update(value).digest('hex'); }
function tokenFrom(req) {
  const part = String(req.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith(`${COOKIE}=`));
  try { return part ? decodeURIComponent(part.slice(COOKIE.length + 1)) : ''; } catch { return ''; }
}
async function getSql() {
  if (!process.env.DATABASE_URL) throw Object.assign(new Error('Base de données indisponible.'), { status: 503 });
  const sql = neon(process.env.DATABASE_URL);
  if (!schemaReady) schemaReady = (async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        await sql`CREATE TABLE IF NOT EXISTS revision_incoming_uploads (token TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES revision_accounts(id) ON DELETE CASCADE, filename TEXT NOT NULL, content_type TEXT NOT NULL, data_base64 TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL)`;
        return;
      } catch (error) {
        if (attempt >= 2 || !['23505', '42P07', '42710'].includes(String(error?.code || ''))) throw error;
        await new Promise(resolve => setTimeout(resolve, 80 * (attempt + 1)));
      }
    }
  })().catch(error => { schemaReady = null; throw error; });
  await schemaReady;
  return sql;
}
async function accountId(req, sql) {
  const token = tokenFrom(req);
  if (!token) return null;
  const rows = await sql`SELECT account_id FROM revision_sessions WHERE token_hash = ${hash(token)} AND expires_at > NOW() LIMIT 1`;
  return rows[0]?.account_id || null;
}

async function readBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return Buffer.from(req.body);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_UPLOAD_BYTES + 64 * 1024) throw Object.assign(new Error('Fichier trop volumineux pour le menu de partage. Maximum : 3 Mo; utilise Importer pour un fichier plus lourd.'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseFile(contentType, body) {
  const boundary = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i)?.slice(1).find(Boolean)?.trim();
  if (!boundary) throw Object.assign(new Error('Formulaire de partage invalide.'), { status: 400 });
  const delimiter = Buffer.from(`--${boundary}`);
  const separator = Buffer.from('\r\n\r\n');
  const nextBoundary = Buffer.from(`\r\n--${boundary}`);
  let cursor = body.indexOf(delimiter);
  while (cursor >= 0) {
    const headersStart = cursor + delimiter.length + 2;
    const headerEnd = body.indexOf(separator, headersStart);
    if (headerEnd < 0) break;
    const headers = body.subarray(headersStart, headerEnd).toString('utf8');
    const dataStart = headerEnd + separator.length;
    const dataEnd = body.indexOf(nextBoundary, dataStart);
    if (dataEnd < 0) break;
    const disposition = headers.match(/content-disposition:\s*form-data;([^\r\n]+)/i)?.[1] || '';
    const filename = disposition.match(/filename="([^"]+)"/i)?.[1];
    if (filename) {
      const safeName = filename.replace(/[\\/\u0000-\u001f]/g, '_').slice(-180);
      const bytes = body.subarray(dataStart, dataEnd);
      if (!/\.(pdf|pptx|zip|txt|md|csv|c|h|py|java|js)$/i.test(safeName)) throw Object.assign(new Error('Format non pris en charge. Choisis un PDF, PPTX, ZIP, CSV, fichier texte ou code.'), { status: 415 });
      if (!bytes.length || bytes.length > MAX_UPLOAD_BYTES) throw Object.assign(new Error('Fichier vide ou supérieur à 3 Mo; utilise Importer pour un fichier plus lourd.'), { status: 413 });
      const type = headers.match(/content-type:\s*([^\r\n]+)/i)?.[1]?.trim() || 'application/octet-stream';
      return { filename: safeName, contentType: type, dataBase64: bytes.toString('base64') };
    }
    cursor = body.indexOf(delimiter, dataEnd + nextBoundary.length);
  }
  throw Object.assign(new Error('Aucun fichier reçu. Partage un PDF, PPTX, ZIP, CSV, texte ou code.'), { status: 400 });
}

module.exports = async function shareTarget(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    const sql = await getSql();
    const userId = await accountId(req, sql);
    if (!userId) return req.method === 'POST'
      ? sharePage(res, 401, 'Connecte-toi avant le partage', 'Aucun fichier n’a été importé. Connecte-toi sur cet appareil, puis repartage le fichier depuis ton téléphone.')
      : reply(res, 401, { error: 'Connecte-toi sur cet appareil avant de partager un fichier à Mes révisions.' });
    if (req.method === 'POST') {
      if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('multipart/form-data')) return reply(res, 415, { error: 'Un formulaire de fichier est attendu.' });
      const file = parseFile(String(req.headers['content-type']), await readBody(req));
      const token = randomBytes(18).toString('base64url');
      await sql`DELETE FROM revision_incoming_uploads WHERE expires_at <= NOW()`;
      await sql`INSERT INTO revision_incoming_uploads (token, account_id, filename, content_type, data_base64, expires_at) VALUES (${token}, ${userId}, ${file.filename}, ${file.contentType}, ${file.dataBase64}, NOW() + INTERVAL '10 minutes')`;
      res.status(303);
      res.setHeader('Location', `/?incoming=${encodeURIComponent(token)}#import`);
      return res.end();
    }
    if (req.method === 'GET') {
      const token = String(req.query?.token || '');
      if (!/^[A-Za-z0-9_-]{20,40}$/.test(token)) return reply(res, 400, { error: 'Lien de partage expiré ou invalide.' });
      const rows = await sql`DELETE FROM revision_incoming_uploads WHERE token = ${token} AND account_id = ${userId} AND expires_at > NOW() RETURNING filename, content_type, data_base64`;
      if (!rows.length) return reply(res, 404, { error: 'Fichier temporaire introuvable ou expiré. Partage-le de nouveau depuis ton appareil.' });
      return reply(res, 200, { name: rows[0].filename, type: rows[0].content_type, base64: rows[0].data_base64 });
    }
    res.setHeader('Allow', 'GET, POST');
    return reply(res, 405, { error: 'Méthode non autorisée.' });
  } catch (error) {
    console.error('Share target error:', error?.code || error?.status || 'unknown error');
    if (req.method === 'POST') return sharePage(res, error.status || 503, 'Partage impossible', error.status ? error.message : 'Le fichier ne peut pas être reçu maintenant. Ouvre Importer et choisis-le directement.');
    return reply(res, error.status || 503, { error: error.status ? error.message : 'Impossible de recevoir le fichier partagé. Réessaie avec le bouton Importer.' });
  }
};
module.exports.config = { api: { bodyParser: false } };
