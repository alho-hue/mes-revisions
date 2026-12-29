(() => {
  const KEYS = ['perso', 'vu', 'favoris', 'streak', 'modele', 'theme'];
  const state = { user: null, error: '', status: '' };
  let quiet = false;
  let syncTimer;
  const nativeSet = Storage.prototype.setItem;
  const nativeRemove = Storage.prototype.removeItem;
  const nativeClear = Storage.prototype.clear;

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
    return Boolean((data.perso || []).length || Object.keys(data.vu || {}).length || (data.favoris || []).length || data.streak?.lastDate);
  }

  function applySnapshot(data) {
    quiet = true;
    for (const key of KEYS) {
      if (Object.hasOwn(data || {}, key)) nativeSet.call(localStorage, key, JSON.stringify(data[key]));
      else nativeRemove.call(localStorage, key);
    }
    quiet = false;
  }

  async function request(url, options) {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(body.error || `Erreur ${response.status}`);
    return body;
  }

  async function loadAccountData() {
    const remote = (await request('/api/account?action=sync')).data || {};
    if (hasUsefulData(remote)) applySnapshot(remote);
    else if (hasUsefulData(readSnapshot())) await request('/api/account', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'sync', data: readSnapshot() }) });
  }

  async function syncNow() {
    if (!state.user || quiet) return;
    try {
      await request('/api/account', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'sync', data: readSnapshot() }) });
      state.status = 'Synchronisé';
      window.dispatchEvent(new CustomEvent('account:sync'));
    } catch (error) {
      state.status = `Synchronisation en attente : ${error.message}`;
      window.dispatchEvent(new CustomEvent('account:sync'));
    }
  }

  function queueSync() {
    if (!state.user || quiet) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncNow, 500);
  }

  Storage.prototype.setItem = function(key, value) {
    nativeSet.call(this, key, value);
    if (this === localStorage && KEYS.includes(String(key))) queueSync();
  };
  Storage.prototype.removeItem = function(key) {
    nativeRemove.call(this, key);
    if (this === localStorage && KEYS.includes(String(key))) queueSync();
  };
  Storage.prototype.clear = function() {
    nativeClear.call(this);
    queueSync();
  };

  const ready = (async () => {
    try {
      const result = await request('/api/account?action=me');
      state.user = result.user;
      await loadAccountData();
      state.status = 'Synchronisé';
    } catch (error) {
      if (!/Connecte-toi/.test(error.message)) state.error = error.message;
    }
  })();

  window.account = {
    state,
    ready,
    async signIn(action, email, password) {
      const result = await request('/api/account', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, email, password }) });
      state.user = result.user;
      state.error = '';
      await loadAccountData();
      state.status = 'Synchronisé';
      return result.user;
    },
    async signOut() {
      await request('/api/account', { method: 'DELETE' });
      state.user = null;
      quiet = true;
      for (const key of KEYS) nativeRemove.call(localStorage, key);
      quiet = false;
      state.status = '';
    },
    syncNow
  };
})();
