const { createHash } = require('node:crypto');
const { neon } = require('@neondatabase/serverless');

const LIMITS = { course: 10, tutor: 25 };
const GLOBAL_REQUEST_LIMIT = 80;
const GLOBAL_TOKEN_RESERVE_LIMIT = 250_000;
const MAX_COMPLETION_TOKENS = 3_500;
const MEMORY_USAGE = new Map();
let schemaReady;

function hash(value) { return createHash('sha256').update(String(value)).digest('hex'); }

function identity(req) {
  const cookie = String(req.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith('revision_session='));
  if (cookie) {
    try {
      const token = decodeURIComponent(cookie.slice('revision_session='.length));
      if (token) return { tokenHash: hash(token) };
    } catch { /* malformed cookie is treated as anonymous */ }
  }
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const remote = forwarded || String(req.socket?.remoteAddress || 'unknown');
  const pepper = process.env.GROQ_API_KEY || process.env.DATABASE_URL || 'mes-revisions-local-quota';
  return { anonymousId: hash(`${pepper}:${remote}`) };
}

async function ensureSchema(sql) {
  if (!schemaReady) schemaReady = (async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        await sql`CREATE TABLE IF NOT EXISTS revision_ai_daily_usage (usage_day DATE NOT NULL, subject TEXT NOT NULL, bucket TEXT NOT NULL, request_count INTEGER NOT NULL DEFAULT 0, reserved_tokens INTEGER NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (usage_day, subject, bucket))`;
        return;
      } catch (error) {
        if (attempt >= 2 || !['23505', '42P07', '42710'].includes(String(error?.code || ''))) throw error;
        await new Promise(resolve => setTimeout(resolve, 80 * (attempt + 1)));
      }
    }
  })().catch(error => { schemaReady = null; throw error; });
  return schemaReady;
}

async function subjectFor(req, sql) {
  const auth = identity(req);
  if (!auth.tokenHash) return `anonymous:${auth.anonymousId}`;
  const rows = await sql`SELECT account_id FROM revision_sessions WHERE token_hash = ${auth.tokenHash} AND expires_at > NOW() LIMIT 1`;
  return rows[0] ? `account:${rows[0].account_id}` : `anonymous:${auth.anonymousId}`;
}

async function authenticatedAccountId(req) {
  const auth = identity(req);
  if (!auth.tokenHash || !process.env.DATABASE_URL) return null;
  const sql = neon(process.env.DATABASE_URL);
  const rows = await sql`SELECT account_id FROM revision_sessions WHERE token_hash = ${auth.tokenHash} AND expires_at > NOW() LIMIT 1`;
  return rows[0]?.account_id || null;
}

async function increment(sql, day, subject, bucket, requestLimit, tokenReserve = 0, tokenLimit = Number.MAX_SAFE_INTEGER) {
  const rows = await sql`INSERT INTO revision_ai_daily_usage (usage_day, subject, bucket, request_count, reserved_tokens, updated_at) VALUES (${day}, ${subject}, ${bucket}, 1, ${tokenReserve}, NOW()) ON CONFLICT (usage_day, subject, bucket) DO UPDATE SET request_count = revision_ai_daily_usage.request_count + 1, reserved_tokens = revision_ai_daily_usage.reserved_tokens + ${tokenReserve}, updated_at = NOW() WHERE revision_ai_daily_usage.request_count < ${requestLimit} AND revision_ai_daily_usage.reserved_tokens + ${tokenReserve} <= ${tokenLimit} RETURNING request_count, reserved_tokens`;
  if (!rows.length) return null;
  return { count: Number(rows[0].request_count), remaining: Math.max(0, requestLimit - Number(rows[0].request_count)) };
}

function incrementMemory(day, subject, bucket, limit, reserve, tokenLimit = Infinity) {
  const key = `${day}:${subject}:${bucket}`;
  const record = MEMORY_USAGE.get(key) || { count: 0, tokens: 0 };
  if (record.count >= limit || record.tokens + reserve > tokenLimit) return null;
  record.count++;
  record.tokens += reserve;
  MEMORY_USAGE.set(key, record);
  if (MEMORY_USAGE.size > 5000) {
    for (const oldKey of MEMORY_USAGE.keys()) if (!oldKey.startsWith(`${day}:`)) MEMORY_USAGE.delete(oldKey);
  }
  return { count: record.count, remaining: Math.max(0, limit - record.count) };
}

function decrementMemory(day, subject, bucket) {
  const record = MEMORY_USAGE.get(`${day}:${subject}:${bucket}`);
  if (record) record.count = Math.max(0, record.count - 1);
}

async function consumeAiQuota(req, purpose, inputCharacters) {
  const kind = purpose === 'course' ? 'course' : 'tutor';
  const accountLimit = LIMITS[kind];
  const maxAccountLimit = req.headers.cookie?.includes('revision_session=') ? accountLimit : Math.min(accountLimit, kind === 'course' ? 2 : 5);
  const tokens = Math.ceil(inputCharacters / 3) + MAX_COMPLETION_TOKENS;
  const day = new Date().toISOString().slice(0, 10);
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) {
    const identityInfo = identity(req);
    const who = identityInfo.tokenHash || identityInfo.anonymousId;
    const personal = incrementMemory(day, who, kind, maxAccountLimit, tokens);
    if (!personal) return { ok: false, code: 'APP_DAILY_LIMIT', limit: maxAccountLimit, remaining: 0, purpose: kind };
    const global = incrementMemory(day, 'shared-server-key', 'global', GLOBAL_REQUEST_LIMIT, tokens, GLOBAL_TOKEN_RESERVE_LIMIT);
    if (!global) decrementMemory(day, who, kind);
    return global
      ? { ok: true, limit: maxAccountLimit, remaining: personal.remaining }
      : { ok: false, code: 'APP_SHARED_LIMIT', limit: GLOBAL_REQUEST_LIMIT, remaining: 0, purpose: kind };
  }

  const sql = neon(dbUrl);
  await ensureSchema(sql);
  const who = await subjectFor(req, sql);
  const personal = await increment(sql, day, who, kind, maxAccountLimit, 0);
  if (!personal) return { ok: false, code: 'APP_DAILY_LIMIT', limit: maxAccountLimit, remaining: 0, purpose: kind };
  let global;
  try { global = await increment(sql, day, 'shared-server-key', 'global', GLOBAL_REQUEST_LIMIT, tokens, GLOBAL_TOKEN_RESERVE_LIMIT); }
  catch (error) {
    await sql`UPDATE revision_ai_daily_usage SET request_count = GREATEST(0, request_count - 1), updated_at = NOW() WHERE usage_day = ${day} AND subject = ${who} AND bucket = ${kind}`.catch(() => {});
    throw error;
  }
  if (!global) await sql`UPDATE revision_ai_daily_usage SET request_count = GREATEST(0, request_count - 1), updated_at = NOW() WHERE usage_day = ${day} AND subject = ${who} AND bucket = ${kind}`;
  return global
    ? { ok: true, limit: maxAccountLimit, remaining: personal.remaining }
    : { ok: false, code: 'APP_SHARED_LIMIT', limit: GLOBAL_REQUEST_LIMIT, remaining: 0, purpose: kind };
}

module.exports = { consumeAiQuota, authenticatedAccountId, MAX_COMPLETION_TOKENS, GLOBAL_REQUEST_LIMIT, GLOBAL_TOKEN_RESERVE_LIMIT };
