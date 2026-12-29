const { consumeAiQuota, authenticatedAccountId, MAX_COMPLETION_TOKENS } = require('../lib/ai-quota');

module.exports = async function chat(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Vary', 'Origin');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Méthode non autorisée.' });
  }

  const origin = req.headers.origin;
  const host = String(req.headers.host || '').toLowerCase();
  if (origin) {
    try {
      if (new URL(origin).host.toLowerCase() !== host) {
        return res.status(403).json({ error: 'Origine refusée.' });
      }
    } catch {
      return res.status(403).json({ error: 'Origine invalide.' });
    }
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (Buffer.byteLength(JSON.stringify(body)) > 2_000_000) {
    return res.status(413).json({ error: 'Requête trop volumineuse.' });
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0 || body.messages.length > 30) {
    return res.status(400).json({ error: 'Messages manquants ou invalides.' });
  }
  try {
    if (!await authenticatedAccountId(req)) return res.status(401).json({ error: 'Connecte-toi pour utiliser l’IA.' });
  } catch (error) {
    console.error('AI account check error:', error?.message || 'unknown error');
    return res.status(503).json({ error: 'La vérification du compte est temporairement indisponible.' });
  }
  if (body.apiKey !== undefined && (typeof body.apiKey !== 'string' || body.apiKey.length > 512)) {
    return res.status(400).json({ error: 'Clé API personnelle invalide.' });
  }

  const personalKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
  const apiKey = personalKey || process.env.GROQ_API_KEY;
  if (!apiKey) {
    return res.status(503).json({ error: 'Aucune clé active : ajoute une clé personnelle ou configure GROQ_API_KEY dans Vercel.' });
  }

  const messages = body.messages.filter(message =>
    message && ['system', 'user', 'assistant'].includes(message.role) && typeof message.content === 'string'
  );
  if (messages.length !== body.messages.length) {
    return res.status(400).json({ error: 'Format des messages invalide.' });
  }
  const inputCharacters = messages.reduce((total, message) => total + message.content.length, 0);
  if (inputCharacters > 50_000) return res.status(413).json({ error: 'Cette demande est trop longue. Réduis le document ou importe-le en plusieurs fois.' });

  let quota;
  if (!personalKey) {
    try {
      quota = await consumeAiQuota(req, body.json === true ? 'course' : 'tutor', inputCharacters);
    } catch (error) {
      console.error('AI quota error:', error?.message || 'unknown error');
      return res.status(503).json({ error: 'Le quota IA est temporairement indisponible. Réessaie plus tard ou utilise ta clé Groq personnelle.' });
    }
    if (!quota.ok) {
      const error = quota.code === 'APP_DAILY_LIMIT'
        ? (quota.purpose === 'course'
          ? `Limite quotidienne atteinte : ${quota.limit} parties de cours avec la clé du site. Ajoute ta clé Groq personnelle dans Réglages ou réessaie demain.`
          : `Limite quotidienne atteinte : ${quota.limit} demandes au tuteur avec la clé du site. Ajoute ta clé Groq personnelle dans Réglages ou réessaie demain.`)
        : 'Le quota quotidien partagé de la clé IA du site est atteint. Ajoute ta propre clé Groq dans Réglages ou réessaie demain.';
      return res.status(429).json({ error, code: quota.code, limit: quota.limit, remaining: 0, purpose: quota.purpose });
    }
    res.setHeader('X-AI-Quota-Limit', String(quota.limit));
    res.setHeader('X-AI-Quota-Remaining', String(quota.remaining));
  }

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
        max_completion_tokens: MAX_COMPLETION_TOKENS,
        ...(body.json === true ? { response_format: { type: 'json_object' } } : {})
      })
    });

    const result = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      return res.status(upstream.status).json({
        error: result.error?.message || `Erreur Groq ${upstream.status}`,
        retryAfter: upstream.headers.get('retry-after')
      });
    }

    const content = result.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      return res.status(502).json({ error: 'Réponse IA vide ou invalide.' });
    }
    return res.status(200).json({ content });
  } catch (error) {
    const status = error.name === 'TimeoutError' ? 504 : 502;
    return res.status(status).json({
      error: status === 504 ? 'Groq met trop de temps à répondre.' : 'Connexion à Groq impossible.'
    });
  }
};
