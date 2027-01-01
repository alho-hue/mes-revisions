const { createHash, randomBytes } = require('node:crypto');
const { neon } = require('@neondatabase/serverless');

const COOKIE = 'revision_session';
const STATE_COOKIE = 'classroom_oauth_state';
const SCOPES = Object.freeze(['openid', 'email', 'https://www.googleapis.com/auth/classroom.courses.readonly', 'https://www.googleapis.com/auth/classroom.courseworkmaterials.readonly', 'https://www.googleapis.com/auth/classroom.coursework.me.readonly', 'https://www.googleapis.com/auth/drive.file']);
let schemaReady;

function configured() {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.CLASSROOM_TOKEN_ENCRYPTION_KEY && process.env.GOOGLE_REDIRECT_URI);
}

function pickerConfigured() {
  return Boolean(process.env.GOOGLE_PICKER_API_KEY && process.env.GOOGLE_CLOUD_PROJECT_NUMBER);
}

function hasNarrowDriveScope(scopes) {
  const values = new Set(String(scopes || '').split(/\s+/).filter(Boolean));
  return values.has('https://www.googleapis.com/auth/drive.file')
    && !values.has('https://www.googleapis.com/auth/drive.readonly')
    && !values.has('https://www.googleapis.com/auth/drive');
}

function sqlClient() {
  if (!process.env.DATABASE_URL) throw Object.assign(new Error('La base de données est indisponible.'), { status: 503 });
  return neon(process.env.DATABASE_URL);
}

function cookie(req, name) {
  const part = String(req.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith(`${name}=`));
  try { return part ? decodeURIComponent(part.slice(name.length + 1)) : ''; } catch { return ''; }
}

function secureCookie(req, res, name, value, age) {
  const https = process.env.NODE_ENV === 'production' || String(req.headers['x-forwarded-proto'] || '').includes('https');
  res.setHeader('Set-Cookie', `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${https ? '; Secure' : ''}`);
}

async function schema(sql) {
  if (!schemaReady) schemaReady = (async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        await sql`CREATE TABLE IF NOT EXISTS revision_google_classroom (account_id TEXT PRIMARY KEY REFERENCES revision_accounts(id) ON DELETE CASCADE, token_cipher TEXT NOT NULL, google_email TEXT NOT NULL DEFAULT '', scopes TEXT NOT NULL DEFAULT '', connected_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        return;
      } catch (error) {
        if (attempt >= 2 || !['23505', '42P07', '42710'].includes(String(error?.code || ''))) throw error;
        await new Promise(resolve => setTimeout(resolve, 80 * (attempt + 1)));
      }
    }
  })().catch(error => { schemaReady = null; throw error; });
  return schemaReady;
}

async function account(req, sql) {
  const token = cookie(req, COOKIE);
  if (!token) return null;
  const rows = await sql`SELECT a.id, a.email, a.display_name AS name FROM revision_sessions s JOIN revision_accounts a ON a.id = s.account_id WHERE s.token_hash = ${createHash('sha256').update(token).digest('hex')} AND s.expires_at > NOW() LIMIT 1`;
  return rows[0] || null;
}

function encryptionKey() {
  const value = String(process.env.CLASSROOM_TOKEN_ENCRYPTION_KEY || '');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length === 32) return bytes;
  const hex = Buffer.from(value, 'hex');
  if (hex.length === 32) return hex;
  throw Object.assign(new Error('CLASSROOM_TOKEN_ENCRYPTION_KEY doit contenir une clé aléatoire de 32 octets en base64 ou hexadécimal.'), { status: 503 });
}

function seal(value) {
  const crypto = require('node:crypto');
  const iv = randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') });
}

function unseal(value) {
  const crypto = require('node:crypto');
  const envelope = JSON.parse(value);
  if (envelope.v !== 1) throw Error('Jeton Google illisible.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(envelope.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]).toString('utf8'));
}

async function getStored(sql, accountId) {
  await schema(sql);
  const rows = await sql`SELECT token_cipher, scopes FROM revision_google_classroom WHERE account_id = ${accountId} LIMIT 1`;
  return rows[0] ? { ...unseal(rows[0].token_cipher), scopes: rows[0].scopes || '' } : null;
}

async function store(sql, accountId, tokens, email = '', scopes = '') {
  await schema(sql);
  await sql`INSERT INTO revision_google_classroom (account_id, token_cipher, google_email, scopes, connected_at) VALUES (${accountId}, ${seal(tokens)}, ${email}, ${scopes}, NOW()) ON CONFLICT (account_id) DO UPDATE SET token_cipher = EXCLUDED.token_cipher, google_email = CASE WHEN EXCLUDED.google_email = '' THEN revision_google_classroom.google_email ELSE EXCLUDED.google_email END, scopes = CASE WHEN EXCLUDED.scopes = '' THEN revision_google_classroom.scopes ELSE EXCLUDED.scopes END, connected_at = NOW()`;
}

async function accessToken(sql, accountId) {
  if (!configured()) throw Object.assign(new Error('Google Classroom n’est pas encore configuré pour le site.'), { status: 503 });
  const stored = await getStored(sql, accountId);
  if (!stored?.refresh_token) throw Object.assign(new Error('Connecte d’abord ton compte Google Classroom.'), { status: 401 });
  if (stored.access_token && Number(stored.expiry_date || 0) > Date.now() + 60_000) return stored.access_token;
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, refresh_token: stored.refresh_token, grant_type: 'refresh_token' })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.access_token) throw Object.assign(new Error('La connexion Google a expiré. Reconnecte Classroom depuis Réglages.'), { status: 401 });
  const next = { ...stored, ...result, refresh_token: result.refresh_token || stored.refresh_token, expiry_date: Date.now() + Number(result.expires_in || 3600) * 1000 };
  await store(sql, accountId, next);
  return next.access_token;
}

async function googleFetch(sql, accountId, url, options = {}) {
  const token = await accessToken(sql, accountId);
  const response = await fetch(url, { ...options, headers: { ...(options.headers || {}), Authorization: `Bearer ${token}` } });
  if (response.status === 401) throw Object.assign(new Error('Google a refusé le jeton. Reconnecte Classroom depuis Réglages.'), { status: 401 });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw Object.assign(new Error(detail.error?.message || `Google Classroom a répondu ${response.status}.`), { status: response.status >= 500 ? 502 : response.status });
  }
  return response;
}

async function disconnect(sql, accountId) {
  const stored = await getStored(sql, accountId).catch(() => null);
  await sql`DELETE FROM revision_google_classroom WHERE account_id = ${accountId}`;
  if (stored?.refresh_token) {
    try {
      await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: stored.refresh_token }) });
    } catch { /* removing the encrypted local grant still disconnects this app */ }
  }
}

module.exports = { COOKIE, STATE_COOKIE, SCOPES, configured, pickerConfigured, hasNarrowDriveScope, sqlClient, cookie, secureCookie, schema, account, getStored, store, accessToken, googleFetch, disconnect };
