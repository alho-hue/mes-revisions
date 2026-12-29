const { randomBytes, createHash, scrypt: scryptCallback, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const { neon } = require('@neondatabase/serverless');

const scrypt = promisify(scryptCallback);
const COOKIE = 'revision_session';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
let schemaReady;

function database() {
  if (!process.env.DATABASE_URL) throw Object.assign(new Error('La base de données des comptes n’est pas encore configurée.'), { status: 503 });
  return neon(process.env.DATABASE_URL);
}

async function schema(sql) {
  if (!schemaReady) schemaReady = (async () => {
    await sql`CREATE TABLE IF NOT EXISTS revision_accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_salt TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
    await sql`CREATE TABLE IF NOT EXISTS revision_sessions (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES revision_accounts(id) ON DELETE CASCADE, expires_at TIMESTAMPTZ NOT NULL)`;
    await sql`CREATE TABLE IF NOT EXISTS revision_data (account_id TEXT PRIMARY KEY REFERENCES revision_accounts(id) ON DELETE CASCADE, data JSONB NOT NULL DEFAULT '{}'::jsonb, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
  })().catch(error => { schemaReady = null; throw error; });
  return schemaReady;
}

function tokenHash(value) { return createHash('sha256').update(value).digest('hex'); }
function cookieToken(req) {
  const header = String(req.headers.cookie || '');
  const pair = header.split(';').map(v => v.trim()).find(v => v.startsWith(`${COOKIE}=`));
  return pair ? decodeURIComponent(pair.slice(COOKIE.length + 1)) : '';
}
function setCookie(res, token, maxAge) {
  const secure = process.env.NODE_ENV === 'production' || String(res.req?.headers?.['x-forwarded-proto'] || '').includes('https');
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`);
}
function cleanSnapshot(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const result = {};
  for (const key of ['perso', 'vu', 'favoris', 'streak', 'modele', 'theme']) {
    if (Object.hasOwn(data, key)) result[key] = data[key];
  }
  if (!Array.isArray(result.perso)) result.perso = [];
  if (!result.vu || typeof result.vu !== 'object' || Array.isArray(result.vu)) result.vu = {};
  if (!Array.isArray(result.favoris)) result.favoris = [];
  return result;
}
function response(res, code, value) { return res.status(code).json(value); }

async function accountFor(req, sql) {
  const token = cookieToken(req);
  if (!token) return null;
  const rows = await sql`SELECT a.id, a.email FROM revision_sessions s JOIN revision_accounts a ON a.id = s.account_id WHERE s.token_hash = ${tokenHash(token)} AND s.expires_at > NOW() LIMIT 1`;
  return rows[0] || null;
}

module.exports = async function account(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Vary', 'Cookie');
  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host.toLowerCase() !== String(req.headers.host || '').toLowerCase()) return response(res, 403, { error: 'Origine refusée.' });
    } catch { return response(res, 403, { error: 'Origine invalide.' }); }
  }
  if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
    res.setHeader('Allow', 'GET, POST, DELETE');
    return response(res, 405, { error: 'Méthode non autorisée.' });
  }
  try {
    const sql = database();
    await schema(sql);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (Buffer.byteLength(JSON.stringify(body)) > 2_000_000) return response(res, 413, { error: 'Données trop volumineuses.' });
    const action = req.method === 'GET' ? String(req.query?.action || '') : String(body.action || '');

    if (req.method === 'POST' && ['register', 'login'].includes(action)) {
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return response(res, 400, { error: 'Adresse e-mail invalide.' });
      if (password.length < 10 || password.length > 128) return response(res, 400, { error: 'Le mot de passe doit contenir entre 10 et 128 caractères.' });
      let user;
      if (action === 'register') {
        const salt = randomBytes(16).toString('hex');
        const hash = (await scrypt(password, salt, 64)).toString('hex');
        const id = randomBytes(16).toString('hex');
        try {
          const rows = await sql`INSERT INTO revision_accounts (id, email, password_salt, password_hash) VALUES (${id}, ${email}, ${salt}, ${hash}) RETURNING id, email`;
          user = rows[0];
          await sql`INSERT INTO revision_data (account_id, data) VALUES (${id}, '{}'::jsonb)`;
        } catch (error) {
          if (error.code === '23505') return response(res, 409, { error: 'Un compte utilise déjà cette adresse e-mail.' });
          throw error;
        }
      } else {
        const rows = await sql`SELECT id, email, password_salt, password_hash FROM revision_accounts WHERE email = ${email} LIMIT 1`;
        const found = rows[0];
        const supplied = found ? Buffer.from((await scrypt(password, found.password_salt, 64)).toString('hex'), 'hex') : Buffer.alloc(64);
        const expected = found ? Buffer.from(found.password_hash, 'hex') : Buffer.alloc(64);
        if (!found || expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return response(res, 401, { error: 'E-mail ou mot de passe incorrect.' });
        user = { id: found.id, email: found.email };
      }
      const token = randomBytes(32).toString('base64url');
      await sql`INSERT INTO revision_sessions (token_hash, account_id, expires_at) VALUES (${tokenHash(token)}, ${user.id}, ${new Date(Date.now() + SESSION_MS).toISOString()})`;
      setCookie(res, token, SESSION_MS / 1000);
      return response(res, action === 'register' ? 201 : 200, { user });
    }

    if (req.method === 'DELETE') {
      const token = cookieToken(req);
      if (token) await sql`DELETE FROM revision_sessions WHERE token_hash = ${tokenHash(token)}`;
      setCookie(res, '', 0);
      return response(res, 200, { ok: true });
    }

    const user = await accountFor(req, sql);
    if (!user) return response(res, 401, { error: 'Connecte-toi pour accéder à ton compte.' });
    if (action === 'me') return response(res, 200, { user });
    if (action === 'sync' && req.method === 'GET') {
      const rows = await sql`SELECT data FROM revision_data WHERE account_id = ${user.id} LIMIT 1`;
      return response(res, 200, { data: rows[0]?.data || {} });
    }
    if (action === 'sync' && req.method === 'POST') {
      const data = cleanSnapshot(body.data);
      await sql`INSERT INTO revision_data (account_id, data, updated_at) VALUES (${user.id}, ${JSON.stringify(data)}::jsonb, NOW()) ON CONFLICT (account_id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`;
      return response(res, 200, { ok: true });
    }
    return response(res, 400, { error: 'Action de compte inconnue.' });
  } catch (error) {
    console.error('Account API error:', error?.message || 'unknown error');
    return response(res, error.status || 500, { error: error.status ? error.message : 'Impossible de traiter la demande de compte.' });
  }
};
