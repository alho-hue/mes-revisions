const { randomBytes, createHash, scrypt: scryptCallback, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const { neon } = require('@neondatabase/serverless');
const classroom = require('../lib/classroom');

const scrypt = promisify(scryptCallback);
const COOKIE = 'revision_session';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
let schemaReady;

function database() {
  if (!process.env.DATABASE_URL) throw Object.assign(new Error('La base de données des comptes n’est pas encore configurée.'), { status: 503 });
  return neon(process.env.DATABASE_URL);
}

async function createSchema(sql) {
  await sql`CREATE TABLE IF NOT EXISTS revision_accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL DEFAULT '', password_salt TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
  await sql`ALTER TABLE revision_accounts ADD COLUMN IF NOT EXISTS display_name TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE revision_accounts ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMPTZ`;
  await sql`CREATE TABLE IF NOT EXISTS revision_sessions (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES revision_accounts(id) ON DELETE CASCADE, expires_at TIMESTAMPTZ NOT NULL)`;
  await sql`CREATE TABLE IF NOT EXISTS revision_data (account_id TEXT PRIMARY KEY REFERENCES revision_accounts(id) ON DELETE CASCADE, data JSONB NOT NULL DEFAULT '{}'::jsonb, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
  await sql`CREATE TABLE IF NOT EXISTS revision_auth_limits (subject_hash TEXT PRIMARY KEY, window_started_at TIMESTAMPTZ NOT NULL, attempts INTEGER NOT NULL)`;
  await sql`CREATE TABLE IF NOT EXISTS revision_course_shares (code TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES revision_accounts(id) ON DELETE CASCADE, source_course_id TEXT, course JSONB NOT NULL, member_ids TEXT[] NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
  await sql`ALTER TABLE revision_course_shares ADD COLUMN IF NOT EXISTS source_course_id TEXT`;
  await sql`ALTER TABLE revision_course_shares ADD COLUMN IF NOT EXISTS challenges JSONB NOT NULL DEFAULT '{}'::jsonb`;
}

async function schema(sql) {
  if (!schemaReady) schemaReady = (async () => {
    for (let attempt = 0; ; attempt++) {
      try { await createSchema(sql); return; }
      catch (error) {
        if (attempt >= 2 || !['23505', '42P07', '42710'].includes(String(error?.code || ''))) throw error;
        await new Promise(resolve => setTimeout(resolve, 80 * (attempt + 1)));
      }
    }
  })().catch(error => { schemaReady = null; throw error; });
  return schemaReady;
}

function tokenHash(value) { return createHash('sha256').update(value).digest('hex'); }
function authSubjectHash(req, action) {
  const forwarded = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown');
  const ip = forwarded.split(',')[0].trim().slice(0, 200);
  return tokenHash(`auth:${action}:${ip}`);
}
function cookieToken(req) {
  const header = String(req.headers.cookie || '');
  const pair = header.split(';').map(v => v.trim()).find(v => v.startsWith(`${COOKIE}=`));
  try { return pair ? decodeURIComponent(pair.slice(COOKIE.length + 1)) : ''; }
  catch { return ''; }
}
function setCookie(res, token, maxAge) {
  const secure = process.env.NODE_ENV === 'production' || String(res.req?.headers?.['x-forwarded-proto'] || '').includes('https');
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`);
}
function cleanSnapshot(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const result = {};
  for (const key of ['perso', 'vu', 'favoris', 'streak', 'modele', 'theme', 'notes', 'ai_history']) {
    if (Object.hasOwn(data, key)) result[key] = data[key];
  }
  if (typeof data.apiKeyVault === 'string' && data.apiKeyVault.length <= 8192) result.apiKeyVault = data.apiKeyVault;
  if (!Array.isArray(result.perso)) result.perso = [];
  if (!result.vu || typeof result.vu !== 'object' || Array.isArray(result.vu)) result.vu = {};
  if (!Array.isArray(result.favoris)) result.favoris = [];
  if (!Array.isArray(result.notes)) result.notes = [];
  if (!Array.isArray(result.ai_history)) result.ai_history = [];
  return result;
}
function response(res, code, value) { return res.status(code).json(value); }
function databaseUnavailable(error) {
  const code = String(error?.code || '');
  const status = Number(error?.status || error?.statusCode || 0);
  const message = String(error?.message || '');
  return status === 402 || status === 503 || ['53000', '53100', '53300', '57P01', '57P03', '08001', '08006', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ERR_HTTP2_STREAM_ERROR', 'SPENDING_LIMIT_EXCEEDED'].includes(code) || /HTTP 402|spending.*limit|compute.*suspend|quota.*exceed|resource.*exhaust|storage.*limit|storage quota|disk full|out of space|temporarily unavailable|connection.*refused/i.test(message);
}

async function accountFor(req, sql) {
  const token = cookieToken(req);
  if (!token) return null;
  const rows = await sql`SELECT a.id, a.email, COALESCE(NULLIF(a.display_name, ''), split_part(a.email, '@', 1)) AS name FROM revision_sessions s JOIN revision_accounts a ON a.id = s.account_id WHERE s.token_hash = ${tokenHash(token)} AND s.expires_at > NOW() LIMIT 1`;
  return rows[0] || null;
}

async function allowAuthAttempt(sql, req, action) {
  const limit = action === 'register' ? 5 : 20;
  const windowMs = action === 'register' ? 60 * 60 * 1000 : 15 * 60 * 1000;
  await sql`DELETE FROM revision_auth_limits WHERE window_started_at < NOW() - INTERVAL '24 hours'`;
  const subject = authSubjectHash(req, action);
  const rows = await sql`INSERT INTO revision_auth_limits (subject_hash, window_started_at, attempts) VALUES (${subject}, NOW(), 1) ON CONFLICT (subject_hash) DO UPDATE SET attempts = CASE WHEN revision_auth_limits.window_started_at <= NOW() - (${windowMs} * INTERVAL '1 millisecond') THEN 1 ELSE revision_auth_limits.attempts + 1 END, window_started_at = CASE WHEN revision_auth_limits.window_started_at <= NOW() - (${windowMs} * INTERVAL '1 millisecond') THEN NOW() ELSE revision_auth_limits.window_started_at END WHERE revision_auth_limits.window_started_at <= NOW() - (${windowMs} * INTERVAL '1 millisecond') OR revision_auth_limits.attempts < ${limit} RETURNING attempts`;
  return rows.length > 0;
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
  if (req.method === 'DELETE') {
    const token = cookieToken(req);
    setCookie(res, '', 0);
    if (token && process.env.DATABASE_URL) {
      try {
        const sql = database();
        await sql`DELETE FROM revision_sessions WHERE token_hash = ${tokenHash(token)}`;
      } catch { /* clearing the browser cookie is enough while Neon is unavailable */ }
    }
    return response(res, 200, { ok: true });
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
      const name = String(body.name || '').trim().replace(/\s+/g, ' ');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return response(res, 400, { error: 'Adresse e-mail invalide.' });
      if (password.length < 8 || password.length > 128) return response(res, 400, { error: 'Le mot de passe doit contenir entre 8 et 128 caractères.' });
      if (action === 'register' && (name.length < 2 || name.length > 40 || /[<>\u0000-\u001f]/.test(name))) return response(res, 400, { error: 'Entre un nom de 2 à 40 caractères.' });
      if (action === 'register' && body.termsAccepted !== true) return response(res, 400, { error: 'Lis et accepte les conditions et la politique de confidentialité pour créer ton compte.' });
      if (!await allowAuthAttempt(sql, req, action)) {
        res.setHeader('Retry-After', action === 'register' ? '3600' : '900');
        return response(res, 429, { error: 'Trop de tentatives depuis cette connexion. Attends un peu puis réessaie.' });
      }
      let user;
      if (action === 'register') {
        const salt = randomBytes(16).toString('hex');
        const hash = (await scrypt(password, salt, 64)).toString('hex');
        const id = randomBytes(16).toString('hex');
        try {
          const rows = await sql`INSERT INTO revision_accounts (id, email, display_name, password_salt, password_hash, terms_accepted_at) VALUES (${id}, ${email}, ${name}, ${salt}, ${hash}, NOW()) RETURNING id, email, display_name AS name`;
          user = rows[0];
          await sql`INSERT INTO revision_data (account_id, data) VALUES (${id}, '{}'::jsonb)`;
        } catch (error) {
          if (error.code === '23505') return response(res, 409, { error: 'Un compte utilise déjà cette adresse e-mail.' });
          throw error;
        }
      } else {
        const rows = await sql`SELECT id, email, display_name, password_salt, password_hash FROM revision_accounts WHERE email = ${email} LIMIT 1`;
        const found = rows[0];
        const salt = found?.password_salt || 'mes-revisions-login-fallback-salt';
        const supplied = Buffer.from((await scrypt(password, salt, 64)).toString('hex'), 'hex');
        const expected = found ? Buffer.from(found.password_hash, 'hex') : Buffer.alloc(64);
        if (!found || expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return response(res, 401, { error: 'E-mail ou mot de passe incorrect.' });
        user = { id: found.id, email: found.email, name: found.display_name || found.email.split('@')[0] };
      }
      const token = randomBytes(32).toString('base64url');
      await sql`INSERT INTO revision_sessions (token_hash, account_id, expires_at) VALUES (${tokenHash(token)}, ${user.id}, ${new Date(Date.now() + SESSION_MS).toISOString()})`;
      setCookie(res, token, SESSION_MS / 1000);
      return response(res, action === 'register' ? 201 : 200, { user });
    }

    const user = await accountFor(req, sql);
    if (!user) return response(res, 401, { error: 'Connecte-toi pour accéder à ton compte.' });
    if (req.method === 'POST' && action === 'delete-account') {
      const password = String(body.password || '');
      if (password.length < 8 || password.length > 128) return response(res, 400, { error: 'Saisis ton mot de passe actuel pour confirmer la suppression.' });
      if (!await allowAuthAttempt(sql, req, 'delete-account')) {
        res.setHeader('Retry-After', '900');
        return response(res, 429, { error: 'Trop de tentatives depuis cette connexion. Attends un peu puis réessaie.' });
      }
      const credentials = await sql`SELECT password_salt, password_hash FROM revision_accounts WHERE id = ${user.id} LIMIT 1`;
      const record = credentials[0];
      const supplied = Buffer.from((await scrypt(password, record?.password_salt || 'mes-revisions-delete-fallback-salt', 64)).toString('hex'), 'hex');
      const expected = record ? Buffer.from(record.password_hash, 'hex') : Buffer.alloc(64);
      if (!record || expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return response(res, 401, { error: 'Mot de passe incorrect.' });
      await classroom.disconnect(sql, user.id);
      const shares = await sql`SELECT code, challenges FROM revision_course_shares WHERE ${user.id} = ANY(member_ids)`;
      for (const share of shares) {
        const challenges = share.challenges && typeof share.challenges === 'object' && !Array.isArray(share.challenges) ? share.challenges : {};
        for (const [challengeId, result] of Object.entries(challenges)) {
          if (Array.isArray(result)) {
            challenges[challengeId] = Object.fromEntries(result.filter(entry => entry && String(entry.accountId || '') !== user.id).map(entry => [String(entry.accountId || ''), entry]).filter(([accountId]) => accountId));
          } else if (result && typeof result === 'object') delete result[user.id];
        }
        await sql`UPDATE revision_course_shares SET member_ids = array_remove(member_ids, ${user.id}), challenges = ${JSON.stringify(challenges)}::jsonb WHERE code = ${share.code}`;
      }
      await sql`DELETE FROM revision_accounts WHERE id = ${user.id}`;
      setCookie(res, '', 0);
      return response(res, 200, { ok: true, deleted: true });
    }
    if (action === 'me') return response(res, 200, { user });
    if (action === 'sync' && req.method === 'GET') {
      const rows = await sql`SELECT data FROM revision_data WHERE account_id = ${user.id} LIMIT 1`;
      return response(res, 200, { data: rows[0]?.data || {} });
    }
    if (action === 'sync' && req.method === 'POST') {
      const data = cleanSnapshot(body.data);
      await sql`INSERT INTO revision_data (account_id, data, updated_at) VALUES (${user.id}, ${JSON.stringify(data)}::jsonb, NOW()) ON CONFLICT (account_id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`;
      await sql`UPDATE revision_course_shares AS share SET course = item.course FROM revision_data AS account_data CROSS JOIN LATERAL jsonb_array_elements(COALESCE(account_data.data -> 'perso', '[]'::jsonb)) AS item(course) WHERE account_data.account_id = ${user.id} AND share.owner_id = ${user.id} AND share.source_course_id = (item.course ->> 'id')`;
      return response(res, 200, { ok: true });
    }
    if (req.method === 'POST' && action === 'share-create') {
      const courseId = String(body.courseId || '');
      const rows = await sql`SELECT data FROM revision_data WHERE account_id = ${user.id} LIMIT 1`;
      const course = (rows[0]?.data?.perso || []).find(item => String(item?.id || '') === courseId);
      if (!course) return response(res, 404, { error: 'Cours introuvable dans ton compte.' });
      const previous = await sql`SELECT code FROM revision_course_shares WHERE owner_id = ${user.id} AND source_course_id = ${courseId} LIMIT 1`;
      if (previous.length) return response(res, 200, { code: previous[0].code, course });
      const safeCourse = JSON.parse(JSON.stringify(course));
      for (let attempt = 0; attempt < 3; attempt++) {
        const code = randomBytes(6).toString('hex').toUpperCase();
        const inserted = await sql`INSERT INTO revision_course_shares (code, owner_id, source_course_id, course, member_ids) VALUES (${code}, ${user.id}, ${courseId}, ${JSON.stringify(safeCourse)}::jsonb, ARRAY[${user.id}]) ON CONFLICT (code) DO NOTHING RETURNING code`;
        if (inserted.length) return response(res, 201, { code, course: safeCourse });
      }
      return response(res, 503, { error: 'Impossible de créer un code de partage. Réessaie.' });
    }
    if (req.method === 'POST' && action === 'share-join') {
      const code = String(body.code || '').trim().toUpperCase();
      if (!/^[A-Z0-9]{12}$/.test(code)) return response(res, 400, { error: 'Le code doit contenir 12 caractères.' });
      const rows = await sql`UPDATE revision_course_shares SET member_ids = CASE WHEN ${user.id} = ANY(member_ids) THEN member_ids ELSE array_append(member_ids, ${user.id}) END WHERE code = ${code} RETURNING course, cardinality(member_ids) AS participants`;
      if (!rows.length) return response(res, 404, { error: 'Aucun cours ne correspond à ce code.' });
      return response(res, 200, { course: rows[0].course, participants: Number(rows[0].participants) });
    }
    if (req.method === 'POST' && action === 'share-info') {
      const code = String(body.code || '').trim().toUpperCase();
      const rows = await sql`SELECT cardinality(member_ids) AS participants, challenges FROM revision_course_shares WHERE code = ${code} AND ${user.id} = ANY(member_ids) LIMIT 1`;
      if (!rows.length) return response(res, 404, { error: 'Partage introuvable.' });
      return response(res, 200, { participants: Number(rows[0].participants), challenges: rows[0].challenges || {} });
    }
    if (req.method === 'POST' && action === 'share-challenge-submit') {
      const code = String(body.code || '').trim().toUpperCase();
      const challengeId = String(body.challengeId || '').slice(0, 80);
      const score = Number(body.score);
      const maxScore = Number(body.maxScore);
      if (!/^[A-Z0-9]{12}$/.test(code) || !/^[\w-]{1,80}$/.test(challengeId) || !Number.isInteger(score) || !Number.isInteger(maxScore) || score < 0 || maxScore < 1 || score > maxScore) return response(res, 400, { error: 'Résultat de défi invalide.' });
      const rows = await sql`
        WITH eligible AS (
          SELECT code, CASE WHEN jsonb_typeof(challenges) = 'object' THEN challenges ELSE '{}'::jsonb END AS all_challenges
          FROM revision_course_shares WHERE code = ${code} AND ${user.id} = ANY(member_ids)
        ), prepared_challenge AS (
          SELECT code, all_challenges,
            CASE
              WHEN jsonb_typeof(all_challenges -> ${challengeId}) = 'object' THEN all_challenges -> ${challengeId}
              WHEN jsonb_typeof(all_challenges -> ${challengeId}) = 'array' THEN COALESCE(
                (SELECT jsonb_object_agg(item.value ->> 'accountId', item.value ORDER BY item.ordinal)
                 FROM jsonb_array_elements(all_challenges -> ${challengeId}) WITH ORDINALITY AS item(value, ordinal)
                 WHERE item.value ? 'accountId'), '{}'::jsonb)
              ELSE '{}'::jsonb
            END AS scores
          FROM eligible
        )
        UPDATE revision_course_shares AS target_row
        SET challenges = jsonb_set(prepared_challenge.all_challenges, ARRAY[${challengeId}],
          jsonb_set(prepared_challenge.scores, ARRAY[${user.id}],
            jsonb_build_object('accountId', ${user.id}, 'name', ${user.name}, 'score', ${score}, 'maxScore', ${maxScore}, 'updatedAt', NOW()), true), true)
        FROM prepared_challenge WHERE target_row.code = prepared_challenge.code RETURNING target_row.challenges`;
      if (!rows.length) return response(res, 404, { error: 'Tu ne fais pas partie de ce cours partagé.' });
      return response(res, 200, { challenges: rows[0].challenges || {} });
    }
    return response(res, 400, { error: 'Action de compte inconnue.' });
  } catch (error) {
    console.error('Account API error:', error?.code || error?.status || 'unknown error');
    const unavailable = databaseUnavailable(error);
    return response(res, unavailable ? 503 : (error.status || 500), {
      error: unavailable
        ? 'Neon est temporairement indisponible. Les données déjà présentes sur cet appareil sont conservées; la synchronisation reprendra au retour du stockage.'
        : (error.status ? error.message : 'Impossible de traiter la demande de compte.')
    });
  }
};
