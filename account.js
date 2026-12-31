(() => {
  const KEYS = ['perso', 'vu', 'favoris', 'streak', 'modele', 'theme', 'notes', 'ai_history', 'cle', 'cle_suspendue'];
  const LAST_USER_KEY = 'account_last_user';
  const LAST_NAME_KEY = 'account_last_name';
  const SIGNED_OUT_KEY = 'account_signed_out';
  const OUTBOX_DB = 'mes-revisions-sync';
  const OUTBOX_STORE = 'snapshots';
  const state = { user: null, error: '', status: '', offline: false };
  let quiet = false;
  let syncTimer;
  let mutationVersion = 0;
  let pendingWrite = Promise.resolve();
  let dbPromise;
  let apiKeyVaultKey = null;
  let apiKeyVaultPassword = null;
  let apiKeyVaultSalt = null;
  let apiKeyVaultConfigured = false;
  let apiKeyVaultEnvelope = null;
  let apiKeyVaultDeleteRequested = false;
  const nativeSet = Storage.prototype.setItem;
  const nativeRemove = Storage.prototype.removeItem;
  const nativeClear = Storage.prototype.clear;

  function updateHeader() {
    const button = document.getElementById('account-button');
    if (!button) return;
    document.body.classList.toggle('logged-out', !state.user);
    button.textContent = state.user ? (state.offline ? 'HORS LIGNE' : 'MON COMPTE') : 'CONNEXION';
  }

  function accountEmail(email) { return String(email || '').trim().toLowerCase(); }
  function outboxKey(email) { return accountEmail(email); }
  function baselineKey(email) { return `${accountEmail(email)}:baseline`; }
  function lastUser() { return accountEmail(localStorage.getItem(LAST_USER_KEY)); }
  function rememberUser(email, name) {
    nativeSet.call(localStorage, LAST_USER_KEY, accountEmail(email));
    if (name) nativeSet.call(localStorage, LAST_NAME_KEY, String(name).slice(0, 40));
  }
  function readSnapshot() {
    const data = {};
    for (const key of KEYS) {
      const raw = localStorage.getItem(key);
      if (raw !== null) {
        try { data[key] = JSON.parse(raw); } catch { /* ignore invalid local values */ }
      }
    }
    return data;
  }

  function hasUsefulData(data) {
    return Boolean(data && (Object.keys(data).length || (data.perso || []).length || Object.keys(data.vu || {}).length));
  }

  function openOutbox() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(OUTBOX_DB, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(OUTBOX_STORE)) request.result.createObjectStore(OUTBOX_STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || Error('Stockage local indisponible.'));
      request.onblocked = () => reject(Error('Ferme un autre onglet pour activer la sauvegarde locale.'));
    }).catch(error => { dbPromise = null; throw error; });
    return dbPromise;
  }

  async function outboxAction(mode, email, data, key = outboxKey(email)) {
    const db = await openOutbox();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(OUTBOX_STORE, 'readwrite');
      const store = transaction.objectStore(OUTBOX_STORE);
      let request;
      if (mode === 'get') request = store.get(key);
      else if (mode === 'delete') request = store.delete(key);
      else request = store.put(data, key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || Error('Sauvegarde locale impossible.'));
      transaction.onabort = () => reject(transaction.error || Error('Sauvegarde locale interrompue.'));
    });
  }

  function applySnapshot(data) {
    quiet = true;
    try {
      for (const key of KEYS) {
        if (Object.hasOwn(data || {}, key)) nativeSet.call(localStorage, key, JSON.stringify(data[key]));
        else nativeRemove.call(localStorage, key);
      }
    } finally { quiet = false; }
  }

  async function deriveApiKeyVaultKey(password, salt) {
    const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 310_000, hash: 'SHA-256' },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  function bytesToBase64(bytes) {
    let binary = '';
    for (const value of bytes) binary += String.fromCharCode(value);
    return btoa(binary);
  }

  function base64ToBytes(value) {
    return Uint8Array.from(atob(value), character => character.charCodeAt(0));
  }

  async function encryptApiKey(key, suspended) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const salt = apiKeyVaultSalt || crypto.getRandomValues(new Uint8Array(16));
    const derived = apiKeyVaultKey || (apiKeyVaultPassword ? await deriveApiKeyVaultKey(apiKeyVaultPassword, salt) : null);
    if (!derived) throw Error('Reconnecte-toi pour synchroniser ta clé Groq.');
    const plaintext = new TextEncoder().encode(JSON.stringify({ key, suspended: suspended === true }));
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, derived, plaintext);
    apiKeyVaultKey = derived;
    apiKeyVaultSalt = salt;
    return JSON.stringify({ version: 1, salt: bytesToBase64(salt), iv: bytesToBase64(iv), data: bytesToBase64(new Uint8Array(encrypted)) });
  }

  async function decryptApiKey(vault) {
    if (typeof vault !== 'string' || !vault) return null;
    let envelope;
    try { envelope = JSON.parse(vault); } catch { return null; }
    if (envelope.version !== 1 || !envelope.salt || !envelope.iv || !envelope.data) return null;
    const salt = base64ToBytes(envelope.salt);
    const material = apiKeyVaultKey || (apiKeyVaultPassword ? await deriveApiKeyVaultKey(apiKeyVaultPassword, salt) : null);
    if (!material) return { locked: true };
    const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(envelope.iv) }, material, base64ToBytes(envelope.data));
    apiKeyVaultKey = material;
    apiKeyVaultSalt = salt;
    return JSON.parse(new TextDecoder().decode(decrypted));
  }

  async function protectSnapshot(snapshot) {
    const result = { ...(snapshot || {}) };
    const key = String(result.cle || '').trim();
    const suspended = result.cle_suspendue === true;
    delete result.cle;
    delete result.cle_suspendue;
    if (key && (apiKeyVaultKey || apiKeyVaultPassword)) {
      result.apiKeyVault = await encryptApiKey(key, suspended);
      apiKeyVaultConfigured = true;
    } else if (key && (result.apiKeyVault || apiKeyVaultEnvelope)) {
      // A remembered session can preserve its existing encrypted vault without decrypting it.
      result.apiKeyVault = result.apiKeyVault || apiKeyVaultEnvelope;
    } else if (!key && apiKeyVaultDeleteRequested) {
      result.apiKeyVault = null;
      apiKeyVaultConfigured = false;
      apiKeyVaultEnvelope = null;
      apiKeyVaultDeleteRequested = false;
    } else if (apiKeyVaultEnvelope) {
      // Keep the account copy when this device has not unlocked it yet.
      result.apiKeyVault = apiKeyVaultEnvelope;
    }
    return result;
  }

  async function unlockSnapshot(snapshot) {
    const result = { ...(snapshot || {}) };
    if (!result.apiKeyVault) {
      const localKey = localStorage.getItem('cle');
      const localSuspended = localStorage.getItem('cle_suspendue');
      if (localKey !== null) result.cle = JSON.parse(localKey);
      if (localSuspended !== null) result.cle_suspendue = JSON.parse(localSuspended);
      return result;
    }
    apiKeyVaultEnvelope = result.apiKeyVault;
    try {
      const unlocked = await decryptApiKey(result.apiKeyVault);
      apiKeyVaultConfigured = true;
      if (unlocked && !unlocked.locked) {
        result.cle = unlocked.key;
        result.cle_suspendue = unlocked.suspended === true;
      } else if (unlocked?.locked) {
        const localKey = localStorage.getItem('cle');
        const localSuspended = localStorage.getItem('cle_suspendue');
        if (localKey !== null) result.cle = JSON.parse(localKey);
        if (localSuspended !== null) result.cle_suspendue = JSON.parse(localSuspended);
      }
    } catch { state.status = 'La clé API enregistrée est protégée par ton mot de passe; reconnecte-toi pour la déverrouiller.'; }
    return result;
  }

  async function prepareApiKeySync(password = '') {
    if (apiKeyVaultKey) return true;
    if (!password) throw Error('Saisis le mot de passe de ton compte pour chiffrer la clé et la synchroniser.');
    const remote = (await request('/api/account?action=sync')).data || {};
    if (remote.apiKeyVault) {
      await decryptApiKeyWithPassword(remote.apiKeyVault, password);
      return true;
    }
    apiKeyVaultSalt = crypto.getRandomValues(new Uint8Array(16));
    apiKeyVaultKey = await deriveApiKeyVaultKey(password, apiKeyVaultSalt);
    return true;
  }

  async function decryptApiKeyWithPassword(vault, password) {
    let envelope;
    try { envelope = JSON.parse(vault); } catch { throw Error('La clé synchronisée est illisible.'); }
    if (envelope.version !== 1 || !envelope.salt || !envelope.iv || !envelope.data) throw Error('La clé synchronisée est illisible.');
    const salt = base64ToBytes(envelope.salt);
    let derived;
    try {
      derived = await deriveApiKeyVaultKey(password, salt);
      const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(envelope.iv) }, derived, base64ToBytes(envelope.data));
      const value = JSON.parse(new TextDecoder().decode(decrypted));
      apiKeyVaultKey = derived;
      apiKeyVaultSalt = salt;
      apiKeyVaultConfigured = true;
      if (value?.key) {
        quiet = true;
        try {
          nativeSet.call(localStorage, 'cle', JSON.stringify(value.key));
          nativeSet.call(localStorage, 'cle_suspendue', JSON.stringify(value.suspended === true));
        } finally { quiet = false; }
      }
      return value;
    } catch { throw Error('Mot de passe incorrect pour déverrouiller la clé synchronisée.'); }
  }

  function mergeSnapshots(remote, local) {
    const result = { ...(remote || {}), ...(local || {}) };
    const courses = new Map();
    for (const item of [...(Array.isArray(remote?.perso) ? remote.perso : []), ...(Array.isArray(local?.perso) ? local.perso : [])]) {
      if (item && typeof item === 'object' && item.id) courses.set(String(item.id), item);
    }
    result.perso = [...courses.values()];
    result.vu = { ...(remote?.vu || {}), ...(local?.vu || {}) };
    result.favoris = [...new Set([...(remote?.favoris || []), ...(local?.favoris || [])])];
    if (remote?.streak && local?.streak) {
      const newer = String(local.streak.lastDate || '') >= String(remote.streak.lastDate || '') ? local.streak : remote.streak;
      result.streak = { ...newer, best: Math.max(Number(remote.streak.best) || 0, Number(local.streak.best) || 0) };
    }
    return result;
  }

  function mergePendingSnapshot(remote, local, baseline) {
    if (!baseline) return { ...(remote || {}), ...(local || {}) };
    const merged = mergeSnapshots(remote, local);
    const currentCourseIds = new Set((Array.isArray(local.perso) ? local.perso : []).map(course => String(course?.id || '')).filter(Boolean));
    const deletedCourseIds = new Set((Array.isArray(baseline.perso) ? baseline.perso : [])
      .map(course => String(course?.id || '')).filter(id => id && !currentCourseIds.has(id)));
    if (deletedCourseIds.size) merged.perso = merged.perso.filter(course => !deletedCourseIds.has(String(course?.id || '')));
    const currentFavorites = new Set(Array.isArray(local.favoris) ? local.favoris.map(String) : []);
    const deletedFavorites = new Set((Array.isArray(baseline.favoris) ? baseline.favoris : []).map(String).filter(id => !currentFavorites.has(id)));
    if (deletedFavorites.size) merged.favoris = merged.favoris.filter(id => !deletedFavorites.has(String(id)));
    const currentSeen = local.vu && typeof local.vu === 'object' ? local.vu : {};
    const previousSeen = baseline.vu && typeof baseline.vu === 'object' ? baseline.vu : {};
    for (const key of Object.keys(previousSeen)) if (!Object.hasOwn(currentSeen, key)) delete merged.vu[key];
    for (const key of KEYS) if (Object.hasOwn(baseline, key) && !Object.hasOwn(local, key) && !['perso', 'favoris', 'vu'].includes(key)) delete merged[key];
    return merged;
  }

  async function request(url, options) {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = Error(body.error || `Erreur ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return body;
  }

  async function writeRemote(snapshot) {
    const safeData = await protectSnapshot(snapshot);
    await request('/api/account', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'sync', data: safeData }) });
  }

  async function loadAccountData(includeLocal = false) {
    const local = readSnapshot();
    let pending = null;
    try { pending = await outboxAction('get', state.user.email); }
    catch { state.status = 'La sauvegarde locale est indisponible; garde cet onglet ouvert pendant la reprise.'; }
    const baseline = await outboxAction('get', state.user.email, undefined, baselineKey(state.user.email)).catch(() => null);
    const remote = await unlockSnapshot((await request('/api/account?action=sync')).data || {});
    if (pending) {
      const merged = mergePendingSnapshot(remote, pending, baseline);
      applySnapshot(merged);
      await outboxAction('put', state.user.email, merged).catch(() => {});
      await writeRemote(merged);
      await outboxAction('delete', state.user.email).catch(() => {});
      await outboxAction('put', state.user.email, merged, baselineKey(state.user.email)).catch(() => {});
    } else if (hasUsefulData(remote) && includeLocal && hasUsefulData(local)) {
      const merged = mergeSnapshots(remote, local);
      await writeRemote(merged);
      applySnapshot(merged);
      await outboxAction('put', state.user.email, merged, baselineKey(state.user.email)).catch(() => {});
    } else if (hasUsefulData(remote)) {
      applySnapshot(remote);
      await outboxAction('put', state.user.email, remote, baselineKey(state.user.email)).catch(() => {});
    } else if (hasUsefulData(local)) {
      await writeRemote(local);
      await outboxAction('put', state.user.email, local, baselineKey(state.user.email)).catch(() => {});
    } else {
      applySnapshot(remote);
      await outboxAction('put', state.user.email, remote, baselineKey(state.user.email)).catch(() => {});
    }
  }

  function queueSync() {
    if (!state.user || quiet) return;
    const email = state.user.email;
    const snapshot = readSnapshot();
    mutationVersion++;
    pendingWrite = pendingWrite.catch(() => {}).then(() => outboxAction('put', email, snapshot));
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncNow, 500);
  }

  async function syncNow() {
    if (!state.user || quiet) return;
    if (state.offline) {
      await recoverOnline();
      return;
    }
    const email = state.user.email;
    const version = mutationVersion;
    const snapshot = readSnapshot();
    try { await pendingWrite; }
    catch {
      state.status = 'Ne ferme pas cette page : la sauvegarde locale de secours n’a pas pu être créée.';
      window.dispatchEvent(new CustomEvent('account:sync'));
      return;
    }
    try {
      await writeRemote(snapshot);
      await outboxAction('put', email, snapshot, baselineKey(email)).catch(() => {});
      if (version === mutationVersion) await outboxAction('delete', email).catch(() => {});
      state.offline = false;
      state.status = 'Synchronisé';
    } catch (error) {
      if (error.status === 401) {
        state.user = null;
        state.offline = false;
        state.error = 'Ta session a expiré. Reconnecte-toi pour synchroniser tes changements.';
        state.status = 'Session expirée; les changements locaux restent sauvegardés.';
        updateHeader();
        location.hash = 'compte';
      } else {
        state.offline = !error.status || error.status >= 500;
        state.status = state.offline
          ? `Neon indisponible : changements gardés sur cet appareil. ${error.message}`
          : `Synchronisation impossible : ${error.message}`;
      }
    }
    updateHeader();
    window.dispatchEvent(new CustomEvent('account:sync'));
  }

  async function recoverOnline() {
    if (!state.user) return false;
    try {
      const result = await request('/api/account?action=me');
      const oldEmail = accountEmail(state.user.email);
      const newEmail = accountEmail(result.user?.email);
      if (!newEmail) return false;
      if (oldEmail && oldEmail !== newEmail) applySnapshot({});
      state.user = result.user;
      rememberUser(newEmail, result.user.name);
      await loadAccountData();
      state.offline = false;
      state.error = '';
      state.status = 'Synchronisé';
      updateHeader();
      window.dispatchEvent(new CustomEvent('account:sync'));
      return true;
    } catch { return false; }
  }

  Storage.prototype.setItem = function(key, value) {
    nativeSet.call(this, key, value);
    if (this === localStorage && KEYS.includes(String(key))) queueSync();
  };
  Storage.prototype.removeItem = function(key) {
    nativeRemove.call(this, key);
    if (this === localStorage && KEYS.includes(String(key))) {
      if (String(key) === 'cle' && !quiet) apiKeyVaultDeleteRequested = true;
      queueSync();
    }
  };
  Storage.prototype.clear = function() {
    nativeClear.call(this);
    queueSync();
  };

  const ready = (async () => {
    try {
      const result = await request('/api/account?action=me');
      if (lastUser() && accountEmail(localStorage.getItem(SIGNED_OUT_KEY)) === accountEmail(result.user?.email)) {
        try {
          await request('/api/account', { method: 'DELETE' });
          nativeRemove.call(localStorage, SIGNED_OUT_KEY);
        } catch { /* keep the local sign-out marker until the server can clear the cookie */ }
        state.user = null;
        updateHeader();
        return;
      }
      state.user = result.user;
      state.offline = false;
      rememberUser(result.user.email, result.user.name);
      try {
        await loadAccountData();
        state.status = 'Synchronisé';
      } catch (error) {
        state.offline = !error.status || error.status >= 500;
        state.status = state.offline
          ? `Neon indisponible : données locales actives. ${error.message}`
          : `Synchronisation impossible : ${error.message}`;
      }
    } catch (error) {
      if (error.status === 401) {
        nativeRemove.call(localStorage, LAST_USER_KEY);
        return;
      }
      const cachedEmail = lastUser();
      if (cachedEmail && accountEmail(localStorage.getItem(SIGNED_OUT_KEY)) === cachedEmail) {
        state.user = null;
        updateHeader();
        return;
      }
      if (cachedEmail) {
        state.user = { email: cachedEmail, name: localStorage.getItem(LAST_NAME_KEY) || cachedEmail.split('@')[0] };
        state.offline = true;
        state.status = 'Neon est indisponible. Les cours déjà présents restent accessibles sur cet appareil; les changements attendent le retour de la synchronisation.';
      } else {
        state.error = 'Le stockage distant est indisponible. Aucun cours local lié à un compte n’a été trouvé; réessaie quand Neon sera de nouveau accessible.';
      }
    }
    updateHeader();
  })();

  window.addEventListener('online', () => { if (state.offline) recoverOnline(); });
  window.addEventListener('focus', () => { if (state.offline) recoverOnline(); });
  window.addEventListener('account:sync', updateHeader);

  window.account = {
    state,
    ready,
    async signIn(action, email, password, name, termsAccepted = false) {
      const result = await request('/api/account', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, email, password, name, termsAccepted }) });
      const nextEmail = accountEmail(result.user.email);
      const previousEmail = lastUser();
      if (previousEmail && previousEmail !== nextEmail) applySnapshot({});
      const preserveLocal = !previousEmail;
      nativeRemove.call(localStorage, SIGNED_OUT_KEY);
      apiKeyVaultKey = null;
      apiKeyVaultPassword = null;
      apiKeyVaultSalt = null;
      apiKeyVaultConfigured = false;
      apiKeyVaultEnvelope = null;
      apiKeyVaultDeleteRequested = false;
      if (crypto?.subtle) apiKeyVaultPassword = password;
      state.user = result.user;
      state.error = '';
      state.offline = false;
      rememberUser(nextEmail, result.user.name);
      try {
        await loadAccountData(preserveLocal);
        state.status = 'Synchronisé';
      } catch (error) {
        state.offline = !error.status || error.status >= 500;
        state.status = state.offline
          ? `Compte reconnu; Neon est temporairement indisponible. Tes données locales sont gardées. ${error.message}`
          : `Compte reconnu; synchronisation impossible : ${error.message}`;
      }
      if (apiKeyVaultPassword) {
        apiKeyVaultPassword = null;
      }
      updateHeader();
      return result.user;
    },
    async deleteAccount(password) {
      return request('/api/account', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'delete-account', password }) });
    },
    async signOut() {
      const email = state.user?.email;
      if (email) nativeSet.call(localStorage, SIGNED_OUT_KEY, accountEmail(email));
      let serverCleared = false;
      try {
        await request('/api/account', { method: 'DELETE' });
        nativeRemove.call(localStorage, SIGNED_OUT_KEY);
        serverCleared = true;
      } catch { /* local logout still works when the network or Neon is unavailable */ }
      quiet = true;
      try {
        for (const key of KEYS) nativeRemove.call(localStorage, key);
        nativeRemove.call(localStorage, LAST_USER_KEY);
        nativeRemove.call(localStorage, LAST_NAME_KEY);
      } finally { quiet = false; }
      if (email) {
        await outboxAction('delete', email).catch(() => {});
        await outboxAction('delete', email, undefined, baselineKey(email)).catch(() => {});
      }
      apiKeyVaultKey = null;
      apiKeyVaultPassword = null;
      apiKeyVaultSalt = null;
      apiKeyVaultConfigured = false;
      apiKeyVaultEnvelope = null;
      apiKeyVaultDeleteRequested = false;
      state.user = null;
      state.offline = false;
      state.status = '';
      state.error = '';
      updateHeader();
      return { serverCleared };
    },
    syncNow,
    prepareApiKeySync,
    async restoreApiKey(password) {
      if (!password) throw Error('Saisis le mot de passe de ton compte pour récupérer la clé synchronisée.');
      const remote = (await request('/api/account?action=sync')).data || {};
      if (!remote.apiKeyVault) throw Error('Aucune clé Groq chiffrée n’a été enregistrée dans ce compte.');
      const value = await decryptApiKeyWithPassword(remote.apiKeyVault, password);
      if (!value?.key) throw Error('La clé Groq synchronisée est vide ou illisible.');
      apiKeyVaultEnvelope = remote.apiKeyVault;
      return { suspended: value.suspended === true };
    },
    async shareCourse(courseId) {
      if (state.offline) throw Error('Reconnecte-toi pour créer un partage de cours.');
      await syncNow();
      if (state.offline) throw Error('La synchronisation est indisponible. Réessaie quand le réseau sera revenu.');
      return request('/api/account', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'share-create', courseId }) });
    },
    async joinCourse(code) {
      return request('/api/account', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'share-join', code }) });
    },
    async shareInfo(code) {
      return request('/api/account', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'share-info', code }) });
    },
    async submitChallenge(code, challengeId, score, maxScore) {
      return request('/api/account', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'share-challenge-submit', code, challengeId, score, maxScore }) });
    }
  };
})();
