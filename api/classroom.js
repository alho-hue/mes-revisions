const { randomBytes } = require('node:crypto');
const classroom = require('../lib/classroom');

function json(res, status, value) { return res.status(status).json(value); }
function validId(value) { return /^[\w-]{1,200}$/.test(String(value || '')); }
function safeWebUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : '';
  } catch { return ''; }
}
async function listPages(sql, accountId, baseUrl, property) {
  const values = [];
  let pageToken = '';
  for (let page = 0; page < 20; page++) {
    const url = new URL(baseUrl);
    if (pageToken) url.searchParams.set('pageToken', pageToken);
    const response = await classroom.googleFetch(sql, accountId, url.toString());
    const payload = await response.json();
    values.push(...(payload[property] || []));
    pageToken = payload.nextPageToken || '';
    if (!pageToken) break;
  }
  return values;
}

module.exports = async function classroomApi(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Vary', 'Cookie');
  if (!['GET', 'POST'].includes(req.method)) { res.setHeader('Allow', 'GET, POST'); return json(res, 405, { error: 'Méthode non autorisée.' }); }
  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host.toLowerCase() !== String(req.headers.host || '').toLowerCase()) return json(res, 403, { error: 'Origine refusée.' });
    } catch { return json(res, 403, { error: 'Origine invalide.' }); }
  }
  const initialAction = req.method === 'GET' ? String(req.query?.action || '') : String(req.body?.action || '');
  if (initialAction === 'status' && req.method === 'GET' && !classroom.configured()) {
    return json(res, 200, { configured: false, connected: false, email: '', connectedAt: null });
  }
  try {
    const sql = classroom.sqlClient();
    await classroom.schema(sql);
    const user = await classroom.account(req, sql);
    if (!user) return json(res, 401, { error: 'Connecte-toi à Mes révisions.' });
    const action = req.method === 'GET' ? String(req.query?.action || '') : String(req.body?.action || '');

    if (action === 'status' && req.method === 'GET') {
      const rows = classroom.configured()
        ? await sql`SELECT google_email, connected_at FROM revision_google_classroom WHERE account_id = ${user.id} LIMIT 1`
        : [];
      return json(res, 200, { configured: classroom.configured(), pickerConfigured: classroom.pickerConfigured(), connected: rows.length > 0, email: rows[0]?.google_email || '', connectedAt: rows[0]?.connected_at || null });
    }
    if (action === 'picker-config' && req.method === 'GET') {
      if (!classroom.configured()) return json(res, 503, { error: 'La connexion Google Classroom doit être configurée par l’administrateur du site.' });
      if (!classroom.pickerConfigured()) return json(res, 503, { error: 'Le sélecteur sécurisé Google Drive n’est pas encore configuré.' });
      const accessToken = await classroom.accessToken(sql, user.id);
      const stored = await classroom.getStored(sql, user.id);
      return json(res, 200, {
        accessToken,
        expiresAt: Number(stored?.expiry_date || Date.now() + 3_600_000),
        apiKey: process.env.GOOGLE_PICKER_API_KEY,
        appId: process.env.GOOGLE_CLOUD_PROJECT_NUMBER
      });
    }
    if (action === 'connect' && req.method === 'GET') {
      if (!classroom.configured()) return json(res, 503, { error: 'La connexion Google Classroom doit être configurée par l’administrateur du site.' });
      const state = randomBytes(32).toString('base64url');
      classroom.secureCookie(req, res, classroom.STATE_COOKIE, state, 600);
      const params = new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: process.env.GOOGLE_REDIRECT_URI, response_type: 'code', scope: ['openid', 'email', 'https://www.googleapis.com/auth/classroom.courses.readonly', 'https://www.googleapis.com/auth/classroom.courseworkmaterials.readonly', 'https://www.googleapis.com/auth/classroom.coursework.me.readonly', 'https://www.googleapis.com/auth/drive.file'].join(' '), access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state });
      res.setHeader('Location', `https://accounts.google.com/o/oauth2/v2/auth?${params}`);
      return res.status(302).end();
    }
    if (action === 'disconnect' && req.method === 'POST') {
      await classroom.disconnect(sql, user.id);
      return json(res, 200, { ok: true });
    }
    if (action === 'courses' && req.method === 'GET') {
      if (!classroom.configured()) return json(res, 503, { error: 'Google Classroom n’est pas encore configuré pour le site.' });
      const courses = await listPages(sql, user.id, 'https://classroom.googleapis.com/v1/courses?courseStates=ACTIVE&pageSize=100&orderBy=updateTime%20desc', 'courses');
      return json(res, 200, { courses: courses.map(course => ({ id: course.id, name: course.name || 'Cours sans nom', section: course.section || '', subject: course.subject || '', link: course.alternateLink || '' })) });
    }
    if (action === 'materials' && req.method === 'GET') {
      const courseId = String(req.query?.courseId || '');
      if (!validId(courseId)) return json(res, 400, { error: 'Cours Google invalide.' });
      const [materials, work] = await Promise.all([
        listPages(sql, user.id, `https://classroom.googleapis.com/v1/courses/${encodeURIComponent(courseId)}/courseWorkMaterials?pageSize=100&orderBy=updateTime%20desc`, 'courseWorkMaterial'),
        listPages(sql, user.id, `https://classroom.googleapis.com/v1/courses/${encodeURIComponent(courseId)}/courseWork?pageSize=100&orderBy=updateTime%20desc`, 'courseWork')
      ]);
      const normalize = (item, kind) => ({
        id: item.id,
        kind,
        updatedAt: item.updateTime || item.creationTime || '',
        title: item.title || 'Document sans titre',
        description: item.description || '',
        link: item.alternateLink || '',
        files: (item.materials || []).map(material => material.driveFile?.driveFile ? ({ type: 'drive', id: material.driveFile.driveFile.id, name: material.driveFile.driveFile.title || 'Document', mimeType: material.driveFile.driveFile.mimeType || 'application/octet-stream' }) : material.link ? ({ type: 'link', name: material.link.title || material.link.url, url: safeWebUrl(material.link.url) }) : material.youtubeVideo ? ({ type: 'link', name: material.youtubeVideo.title || 'Vidéo', url: safeWebUrl(material.youtubeVideo.alternateLink) }) : null).filter(file => file && (file.type === 'drive' ? validId(file.id) : file.url))
      });
      return json(res, 200, { items: [...materials.map(item => normalize(item, 'Ressource')), ...work.map(item => normalize(item, 'Travail'))].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))) });
    }
    if (action === 'file' && req.method === 'GET') {
      const driveId = String(req.query?.driveId || '');
      if (!validId(driveId)) return json(res, 400, { error: 'Fichier Google Drive invalide.' });
      const metadataResponse = await classroom.googleFetch(sql, user.id, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveId)}?fields=id%2Cname%2CmimeType`);
      const metadata = await metadataResponse.json();
      let fileName = String(metadata.name || 'document').replace(/[\\/\u0000-\u001f]/g, '_').slice(0, 150);
      let url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveId)}?alt=media`;
      let mimeType = metadata.mimeType || 'application/octet-stream';
      const exports = {
        'application/vnd.google-apps.document': ['text/plain', '.txt', 'text/plain'],
        'application/vnd.google-apps.presentation': ['application/vnd.openxmlformats-officedocument.presentationml.presentation', '.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
        'application/vnd.google-apps.spreadsheet': ['text/csv', '.csv', 'text/csv']
      };
      if (exports[mimeType]) {
        const [exportType, extension, contentType] = exports[mimeType];
        url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveId)}/export?mimeType=${encodeURIComponent(exportType)}`;
        fileName += extension;
        mimeType = contentType;
      }
      const upstream = await classroom.googleFetch(sql, user.id, url);
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`);
      res.setHeader('Cache-Control', 'no-store');
      res.statusCode = 200;
      if (!upstream.body) return res.end();
      const reader = upstream.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!res.write(Buffer.from(value))) await new Promise(resolve => res.once('drain', resolve));
      }
      return res.end();
    }
    return json(res, 400, { error: 'Action Google Classroom inconnue.' });
  } catch (error) {
    console.error('Classroom API error:', error?.code || error?.status || 'unknown error');
    return json(res, error.status || 503, { error: error.status ? error.message : 'Connexion à Google Classroom impossible.' });
  }
};
