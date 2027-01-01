const classroom = require('../lib/classroom');

module.exports = async function classroomCallback(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return res.status(405).end('Méthode non autorisée.'); }
    const sql = classroom.sqlClient();
    await classroom.schema(sql);
    const user = await classroom.account(req, sql);
    const stateCookie = classroom.cookie(req, classroom.STATE_COOKIE);
    const stateQuery = String(req.query?.state || '');
    classroom.secureCookie(req, res, classroom.STATE_COOKIE, '', 0);
    if (!user || !stateCookie || stateCookie !== stateQuery) return res.status(403).end('Connexion Google expirée ou invalide. Reviens dans Réglages.');
    if (req.query?.error) { res.setHeader('Location', '/?classroom=cancelled#reglages'); return res.status(302).end(); }
    if (!classroom.configured() || typeof req.query?.code !== 'string') return res.status(400).end('Configuration OAuth ou code Google manquant.');
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code: req.query.code, client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, redirect_uri: process.env.GOOGLE_REDIRECT_URI, grant_type: 'authorization_code' })
    });
    const tokens = await response.json().catch(() => ({}));
    if (!response.ok || !tokens.access_token) throw Error('Google n’a pas fourni les jetons nécessaires. Recommence la connexion et accepte l’accès hors ligne.');
    if (!tokens.refresh_token) {
      const existing = await classroom.getStored(sql, user.id).catch(() => null);
      tokens.refresh_token = existing?.refresh_token || '';
    }
    if (!tokens.refresh_token) throw Error('Google n’a pas fourni de jeton de renouvellement. Reconnecte-toi et accepte l’accès hors ligne.');
    let email = '';
    try {
      const profile = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${tokens.access_token}` } });
      email = (await profile.json()).email || '';
    } catch { /* the Classroom connection itself can still succeed */ }
    tokens.expiry_date = Date.now() + Number(tokens.expires_in || 3600) * 1000;
    await classroom.store(sql, user.id, tokens, email, tokens.scope || classroom.SCOPES.join(' '));
    res.setHeader('Location', '/?classroom=connected#reglages');
    return res.status(302).end();
  } catch (error) {
    console.error('Classroom OAuth callback error:', error?.code || error?.status || 'unknown error');
    res.setHeader('Location', '/?classroom=error#reglages');
    return res.status(302).end();
  }
};
