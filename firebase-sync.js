/* ============================================================================
   FIREBASE REALTIME SYNC + ECHTZEIT-ZÄHLER + TAGESLIMIT + NTFY-APP-PUSH
   Für „Für Laura — 100 Weihnachtsbäume“
   ============================================================================ */
(function () {
  const FIREBASE_DB_URL = 'https://kalender-d6d2c-default-rtdb.europe-west1.firebasedatabase.app';
  const SECRET_PATH     = 'laura_geheim_7x9k2m';
  const MAX_PER_DAY     = 10; // 0 = Tageslimit deaktiviert

  const LS_FB_DAILY          = 'laura100_fb_daily_map_v2';
  const LS_FB_DAILY_RESET_AT = 'laura100_fb_daily_reset_at';

  let isResettingProgress = false;
  let appearanceTimer = null;
  let notifyTimer = null;
  let liveDebounceTimer = null;
  let liveEventSource = null;
  let lastSyncText = 'Verbinde …';
  let lastSyncOk = null;
  let dailyMap = {};
  let knownDiscovered = new Set();

  function isConfigured() {
    return (
      FIREBASE_DB_URL &&
      FIREBASE_DB_URL.startsWith('https://') &&
      !FIREBASE_DB_URL.includes('DEIN-PROJEKT') &&
      SECRET_PATH &&
      SECRET_PATH.trim().length > 0
    );
  }

  function buildUrl(subPath) {
    const base = FIREBASE_DB_URL.trim().replace(/\/+$/, '');
    const secret = SECRET_PATH.trim().replace(/^\/+|\/+$/g, '');
    return subPath ? `${base}/${secret}/${subPath}.json` : `${base}/${secret}.json`;
  }

  async function fbRequest(subPath, method = 'GET', body = null) {
    if (!isConfigured()) return null;
    const opts = {
      method,
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store'
    };
    if (body !== null) opts.body = JSON.stringify(body);
    const res = await fetch(buildUrl(subPath), opts);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  // --- ZUVERLÄSSIGER VERSAND AN DIE NTFY-APP (AUCH VON LAURAS HANDY) ---

  function getEffectiveNotifyConfig() {
    let cfg = { aktiv: false, ntfyTopic: '' };
    try {
      const stored = JSON.parse(localStorage.getItem('laura100_v1_notify_cfg') || 'null');
      if (stored && typeof stored === 'object') cfg = { ...cfg, ...stored };
    } catch (e) {}
    if (typeof activeNotifyConfig === 'object' && activeNotifyConfig) {
      cfg = { ...cfg, ...activeNotifyConfig };
    }
    // Formularfelder NUR auslesen, wenn das Admin-Fenster gerade wirklich geöffnet ist
    const adminOverlay = document.getElementById('adminOverlay');
    if (adminOverlay && !adminOverlay.classList.contains('hidden')) {
      const chk = document.getElementById('cfgAktiv');
      const inp = document.getElementById('cfgNtfyTopic');
      if (chk) cfg.aktiv = !!chk.checked;
      if (inp && inp.value.trim()) cfg.ntfyTopic = inp.value.trim();
    }
    return cfg;
  }

 const NTFY_RELAY_URL = 'https://script.google.com/macros/s/AKfycbzVAmzaCFWNsuGW4Nb7XywCzB_yltoITfLJfeCiRgP_IKPSXN3VPCJuG_HNPojI1cZL/exec';

async function postToNtfyApp(topicRaw, titleAscii, messageBody) {
  const topic = String(topicRaw || '').trim().replace(/^\/+|\/+$/g, '');
  if (!topic) throw new Error('Kein ntfy-Topic eingetragen');
  const res = await fetch(NTFY_RELAY_URL, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ topic: topic, title: titleAscii, body: messageBody })
  });
  if (!res.ok) throw new Error('Relay HTTP ' + res.status);
  const json = await res.json();
  if (!json.ok) throw new Error('ntfy HTTP ' + (json.status || 'Fehler'));
  return true;
}

  async function sendTreePushToApp(nr) {
    try {
      let cfg = getEffectiveNotifyConfig();

      // Falls Lauras Handy das Topic noch nicht lokal hat, direkt live aus Firebase holen
      if ((!cfg.aktiv || !cfg.ntfyTopic) && isConfigured()) {
        const remoteCfg = await fbRequest('notifyConfig', 'GET').catch(() => null);
        if (remoteCfg && typeof remoteCfg === 'object') {
          cfg = { ...cfg, ...remoteCfg };
          if (typeof activeNotifyConfig === 'object' && activeNotifyConfig) {
            Object.assign(activeNotifyConfig, cfg);
          }
          try { localStorage.setItem('laura100_v1_notify_cfg', JSON.stringify(cfg)); } catch (e) {}
        }
      }

      if (!cfg.aktiv || !cfg.ntfyTopic) return;

      const entry = (typeof BAUM_DATEN !== 'undefined' && Array.isArray(BAUM_DATEN))
        ? BAUM_DATEN.find(b => b && Number(b.nr) === nr)
        : null;
      const titel = entry && entry.titel ? entry.titel : '';
      const total = sanitizeDiscoveredSet(discoveredNrs).size;

      await postToNtfyApp(
        cfg.ntfyTopic,
        `Laura: Baum #${nr} (${total}/100)`,
        `🎄 Laura hat Baum #${nr}${titel ? ' („' + titel + '“)' : ''} eingelöst! Stand: ${total} / 100`
      );
    } catch (e) {}
  }

  // --- BEREINIGUNG ---

  function sanitizeDiscoveredSet(items) {
    const clean = new Set();
    if (!items) return clean;
    items.forEach(val => {
      const num = Number(val);
      if (Number.isInteger(num) && num >= 1 && num <= 100) {
        clean.add(num);
      }
    });
    return clean;
  }

  function dedupeBaumDaten() {
    if (typeof BAUM_DATEN === 'undefined' || !Array.isArray(BAUM_DATEN)) return;
    const seen = new Set();
    const unique = [];
    BAUM_DATEN.forEach(b => {
      if (!b || typeof b !== 'object') return;
      const nr = Number(b.nr);
      if (!Number.isInteger(nr) || nr < 1 || nr > 100 || seen.has(nr)) return;
      seen.add(nr);
      b.nr = nr;
      unique.push(b);
    });
    if (unique.length !== BAUM_DATEN.length) {
      BAUM_DATEN.length = 0;
      unique.forEach(b => BAUM_DATEN.push(b));
    }
  }

  function syncCounterDom() {
    const cleanCount = (typeof discoveredNrs !== 'undefined' && discoveredNrs)
      ? sanitizeDiscoveredSet(discoveredNrs).size
      : 0;
    const countEl = document.getElementById('treeCountText');
    if (countEl) countEl.textContent = `${cleanCount} / 100 Bäume entdeckt`;
    const barEl = document.getElementById('treeProgressBar');
    if (barEl) barEl.style.width = `${Math.min(100, Math.max(0, cleanCount))}%`;
  }

  // --- TAGESLIMIT-HELFER ---

  function getTodayKey() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function normalizeDailyDay(rawDay) {
    const out = {};
    if (!rawDay) return out;
    if (Array.isArray(rawDay)) {
      rawDay.forEach(val => {
        const n = Number(val);
        if (Number.isInteger(n) && n >= 1 && n <= 100) out['nr_' + n] = true;
      });
    } else if (typeof rawDay === 'object') {
      Object.keys(rawDay).forEach(k => {
        if (!rawDay[k]) return;
        if (k.startsWith('nr_') || k.startsWith('lock_')) {
          out[k] = true;
        } else {
          const n = Number(rawDay[k]);
          if (Number.isInteger(n) && n >= 1 && n <= 100) out['nr_' + n] = true;
        }
      });
    }
    return out;
  }

  function loadLocalDaily() {
    try {
      const parsed = JSON.parse(localStorage.getItem(LS_FB_DAILY) || '{}');
      dailyMap = {};
      if (parsed && typeof parsed === 'object') {
        Object.keys(parsed).forEach(day => {
          const norm = normalizeDailyDay(parsed[day]);
          if (Object.keys(norm).length) dailyMap[day] = norm;
        });
      }
    } catch (e) {
      dailyMap = {};
    }
  }

  function saveLocalDaily() {
    try {
      localStorage.setItem(LS_FB_DAILY, JSON.stringify(dailyMap));
    } catch (e) {}
  }

  function getTodayCount() {
    const dayObj = dailyMap[getTodayKey()];
    return dayObj ? Object.keys(dayObj).length : 0;
  }

  function isLimitReached() {
    return MAX_PER_DAY > 0 && getTodayCount() >= MAX_PER_DAY;
  }

  function extractCodeString(raw) {
    if (!raw) return '';
    if (typeof raw === 'string') return raw.trim().toUpperCase();
    if (typeof raw === 'object' && raw.code) return String(raw.code).trim().toUpperCase();
    return String(raw).trim().toUpperCase();
  }

  function findTreeByCode(rawCode) {
    const clean = extractCodeString(rawCode);
    if (!clean || typeof BAUM_DATEN === 'undefined' || !Array.isArray(BAUM_DATEN)) return null;
    return BAUM_DATEN.find(b => b && extractCodeString(b.code) === clean) || null;
  }

  function shouldBlockCode(rawCode) {
    if (!isLimitReached()) return false;
    const entry = findTreeByCode(rawCode);
    if (entry && typeof discoveredNrs !== 'undefined' && discoveredNrs.has(entry.nr)) {
      return false;
    }
    return true;
  }

  function getCurrentDecoderCode() {
    if (typeof lastGeneratedCode !== 'undefined' && lastGeneratedCode) {
      const extracted = extractCodeString(lastGeneratedCode);
      if (extracted && extracted !== '[OBJECT OBJECT]') return extracted;
    }
    const disp = document.getElementById('generatedCodeDisplay');
    return disp ? extractCodeString(disp.textContent) : '';
  }

  function updateLimitBanner() {
    let banner = document.getElementById('fbDailyLimitBanner');
    if (isLimitReached()) {
      if (!banner) {
        const nav = document.querySelector('nav');
        if (nav && nav.parentNode) {
          banner = document.createElement('div');
          banner.id = 'fbDailyLimitBanner';
          banner.className = 'mb-5 px-4 py-3.5 rounded-2xl bg-wine-700/45 border border-champagne-300/50 text-cream text-center text-xs sm:text-sm leading-relaxed';
          nav.parentNode.insertBefore(banner, nav);
        }
      }
      if (banner) {
        banner.classList.remove('hidden');
        banner.innerHTML = `<strong>🎄 Tageslimit erreicht (${getTodayCount()} / ${MAX_PER_DAY} heute):</strong> Morgen ab 00:00 Uhr kannst du wieder neue Bäume öffnen. Bereits entdeckte Bäume bleiben jederzeit sichtbar.`;
      }
    } else if (banner) {
      banner.classList.add('hidden');
    }
  }

  function showDailyLimitModal() {
    const errEl = document.getElementById('redeemError');
    if (errEl) errEl.classList.add('hidden');

    let modal = document.getElementById('fbDailyLimitModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'fbDailyLimitModal';
      modal.className = 'fixed inset-0 z-[90] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm';
      modal.innerHTML = `
        <div class="max-w-md w-full rounded-3xl p-6 sm:p-7 bg-spruce-900 border border-champagne-300/60 shadow-2xl text-center space-y-4">
          <div class="text-4xl">🎄✨</div>
          <h3 class="font-serif text-2xl sm:text-3xl font-semibold text-champagne-100">
            Für heute genug gezaubert
          </h3>
          <p id="fbDailyLimitMsg" class="text-sm sm:text-base text-cream/90 leading-relaxed"></p>
          <p class="text-xs text-champagne-200/75">
            Deine bereits entdeckten Bäume kannst du dir natürlich jederzeit weiter ansehen.
          </p>
          <button
            id="fbDailyLimitCloseBtn"
            type="button"
            class="w-full py-3 px-5 rounded-xl font-semibold text-sm text-spruce-950 bg-gradient-to-r from-champagne-200 via-champagne-300 to-champagne-400 hover:brightness-105 shadow cursor-pointer"
          >
            Bis morgen!
          </button>
        </div>
      `;
      modal.addEventListener('click', e => {
        if (e.target === modal) modal.classList.add('hidden');
      });
      document.body.appendChild(modal);
      document.getElementById('fbDailyLimitCloseBtn').addEventListener('click', () => {
        modal.classList.add('hidden');
      });
    }

    const msgEl = document.getElementById('fbDailyLimitMsg');
    if (msgEl) {
      msgEl.textContent = `Du hast heute schon ${MAX_PER_DAY} von ${MAX_PER_DAY} Weihnachtsbäumen eingelöst. Damit die Vorfreude noch ein bisschen länger anhält, warten die nächsten Bäume ab morgen auf dich.`;
    }
    modal.classList.remove('hidden');
  }

  // --- DATENPACKER FÜR FIREBASE ---

  function packTrees(arr) {
    const out = {};
    arr.forEach(b => { out['nr_' + b.nr] = { ...b }; });
    return out;
  }

  function unpackTrees(raw) {
    const map = {};
    if (!raw || typeof raw !== 'object') return map;
    Object.keys(raw).forEach(k => {
      const item = raw[k];
      if (item && typeof item === 'object' && item.nr != null) {
        map[item.nr] = item;
      }
    });
    return map;
  }

  function unpackDiscovered(progress) {
    const set = new Set();
    if (!progress || typeof progress !== 'object') return set;
    if (Array.isArray(progress.discovered)) {
      progress.discovered.forEach(n => {
        const num = Number(n);
        if (Number.isInteger(num) && num >= 1 && num <= 100) set.add(num);
      });
    }
    if (progress.discoveredMap && typeof progress.discoveredMap === 'object') {
      Object.keys(progress.discoveredMap).forEach(k => {
        if (!progress.discoveredMap[k]) return;
        const clean = k.startsWith('nr_') ? k.slice(3) : k;
        const num = Number(clean);
        if (Number.isInteger(num) && num >= 1 && num <= 100) set.add(num);
      });
    }
    return set;
  }

  function packThoughts(obj) {
    const out = {};
    Object.keys(obj || {}).forEach(k => { out['t_' + k] = obj[k]; });
    return out;
  }

  function unpackThoughts(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    Object.keys(raw).forEach(k => {
      if (raw[k] != null) {
        const cleanKey = k.startsWith('t_') ? k.slice(2) : k;
        out[cleanKey] = raw[k];
      }
    });
    return out;
  }

  function nowTimeStr() {
    return new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  // --- ADMIN-STATUSZEILE ---

  function updateAdminSyncBar(msg, ok) {
    if (msg) lastSyncText = msg;
    if (typeof ok === 'boolean') lastSyncOk = ok;
    const el = document.getElementById('fbSyncStatusText');
    if (!el) return;
    const count = (typeof discoveredNrs !== 'undefined' && discoveredNrs) ? sanitizeDiscoveredSet(discoveredNrs).size : 0;
    const dot = lastSyncOk === true ? '🟢' : (lastSyncOk === false ? '🔴' : '⚪');
    const dailyPart = MAX_PER_DAY > 0 ? ` · Heute: ${getTodayCount()} / ${MAX_PER_DAY}` : '';
    const cfg = getEffectiveNotifyConfig();
    const pushPart = (cfg.aktiv && cfg.ntfyTopic) ? ' · Push: 🟢' : ' · Push: ⚪';
    el.textContent = `${dot} Firebase: ${lastSyncText} · Entdeckt: ${count} / 100${dailyPart}${pushPart}`;
  }

  function injectAdminSyncBar() {
    if (document.getElementById('fbSyncAdminBar')) return;
    const panel = document.getElementById('adminPanelList');
    if (!panel) return;

    const bar = document.createElement('div');
    bar.id = 'fbSyncAdminBar';
    bar.className = 'p-3.5 rounded-2xl bg-spruce-950/90 border border-emerald-400/35 flex flex-wrap items-center justify-between gap-2.5';
    bar.innerHTML = `
      <div class="text-xs text-cream/90">
        <span id="fbSyncStatusText" class="font-medium text-emerald-200">⚪ Firebase wird verbunden …</span>
      </div>
      <div class="flex flex-wrap gap-2">
        <button id="fbReloadBtn" type="button" class="px-3 py-1.5 rounded-lg bg-spruce-800 border border-champagne-400/35 text-champagne-200 hover:bg-spruce-700 text-xs font-medium cursor-pointer">
          🔄 Stand laden
        </button>
        <button id="fbAddTreesBtn" type="button" class="px-3 py-1.5 rounded-lg bg-spruce-800 border border-champagne-400/35 text-champagne-200 hover:bg-spruce-700 text-xs font-medium cursor-pointer">
          ➕ Nummern nachtragen
        </button>
        <button id="fbLockTodayBtn" type="button" class="px-3 py-1.5 rounded-lg bg-wine-700 border border-rose-300/35 text-rose-100 hover:bg-wine-600 text-xs font-medium cursor-pointer">
          🚫 Heute sperren
        </button>
        <button id="fbResetDailyBtn" type="button" class="px-3 py-1.5 rounded-lg bg-spruce-800 border border-champagne-400/35 text-champagne-200 hover:bg-spruce-700 text-xs font-medium cursor-pointer">
          🔓 Heute freigeben
        </button>
        <button id="fbPushAllBtn" type="button" class="px-3 py-1.5 rounded-lg bg-emerald-800 hover:bg-emerald-700 text-cream text-xs font-semibold cursor-pointer">
          ☁️ Alle Texte hochladen
        </button>
      </div>
    `;
    panel.prepend(bar);

    document.getElementById('fbReloadBtn').addEventListener('click', () => {
      syncFromFirebase(true);
    });

    document.getElementById('fbAddTreesBtn').addEventListener('click', async () => {
      const input = prompt('Welche Baum-Nummern (1–100) sollen als entdeckt nachgetragen werden? Mit Komma trennen (z. B. 1, 7, 9, 10):');
      if (!input) return;
      const parts = input.split(/[^0-9]+/).map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= 100);
      const unique = [...new Set(parts)];
      if (!unique.length) return;
      discoveredNrs = sanitizeDiscoveredSet(discoveredNrs);
      const patch = {};
      unique.forEach(nr => {
        discoveredNrs.add(nr);
        knownDiscovered.add(nr);
        patch['nr_' + nr] = true;
      });
      try { localStorage.setItem(LS_DISCOVERED, JSON.stringify([...discoveredNrs])); } catch (e) {}
      try {
        await fbRequest('progress/discoveredMap', 'PATCH', patch);
        if (typeof refreshAllViews === 'function') refreshAllViews();
        syncCounterDom();
        if (typeof renderAdminTreeTable === 'function') renderAdminTreeTable();
        updateAdminSyncBar(`${unique.length} Bäume nachgetragen (${nowTimeStr()})`, true);
      } catch (e) {
        updateAdminSyncBar(`Nachtragen fehlgeschlagen (${e.message})`, false);
      }
    });

    document.getElementById('fbLockTodayBtn').addEventListener('click', async () => {
      const key = getTodayKey();
      if (!dailyMap[key]) dailyMap[key] = {};
      const patch = {};
      let idx = 1;
      while (Object.keys(dailyMap[key]).length < MAX_PER_DAY) {
        const lockKey = 'lock_' + (idx++);
        dailyMap[key][lockKey] = true;
        patch[lockKey] = true;
      }
      saveLocalDaily();
      updateLimitBanner();
      try {
        if (Object.keys(patch).length) {
          await fbRequest('progress/dailyMap/' + key, 'PATCH', patch);
        }
        updateAdminSyncBar(`Heute gesperrt (${getTodayCount()} / ${MAX_PER_DAY})`, true);
      } catch (e) {
        updateAdminSyncBar(`Sperren fehlgeschlagen (${e.message})`, false);
      }
    });

    document.getElementById('fbResetDailyBtn').addEventListener('click', async () => {
      const key = getTodayKey();
      delete dailyMap[key];
      saveLocalDaily();
      updateLimitBanner();
      const dailyResetTs = Date.now();
      try { localStorage.setItem(LS_FB_DAILY_RESET_AT, String(dailyResetTs)); } catch (e) {}
      try {
        await Promise.all([
          fbRequest('progress/dailyMap/' + key, 'DELETE'),
          fbRequest('progress/dailyRedemptions/' + key, 'DELETE'),
          fbRequest('progress', 'PATCH', { dailyResetAt: dailyResetTs })
        ]);
        updateAdminSyncBar(`Heute freigegeben (${nowTimeStr()})`, true);
      } catch (e) {
        updateAdminSyncBar(`Freigeben fehlgeschlagen (${e.message})`, false);
      }
    });

    document.getElementById('fbPushAllBtn').addEventListener('click', async () => {
      dedupeBaumDaten();
      const cfg = getEffectiveNotifyConfig();
      if (typeof activeNotifyConfig === 'object' && activeNotifyConfig) {
        Object.assign(activeNotifyConfig, cfg);
      }
      updateAdminSyncBar('Lade Texte hoch …', null);
      try {
        await Promise.all([
          fbRequest('trees', 'PUT', packTrees(BAUM_DATEN)),
          fbRequest('appearance', 'PUT', activeAppearance),
          fbRequest('notifyConfig', 'PUT', cfg),
          fbRequest('adminPin', 'PUT', activeAdminPin)
        ]);
        updateAdminSyncBar(`Texte & Push-Config gespeichert (${nowTimeStr()})`, true);
      } catch (e) {
        updateAdminSyncBar(`Fehler beim Hochladen (${e.message})`, false);
      }
    });

    updateAdminSyncBar();
  }

  // --- LESEN & ECHTZEIT-SYNCHRONISATION ---

  async function syncFromFirebase(manual = false) {
    dedupeBaumDaten();
    if (!isConfigured()) {
      updateAdminSyncBar('URL / geheimer Pfad fehlt', false);
      return;
    }
    if (manual) updateAdminSyncBar('Lade Stand …', null);

    try {
      const data = await fbRequest('', 'GET');

      if (!data || typeof data !== 'object') {
        syncCounterDom();
        updateLimitBanner();
        updateAdminSyncBar('Live verbunden (noch leer)', true);
        return;
      }

      let uiChanged = manual;

      if (data.trees && typeof data.trees === 'object') {
        const treeMap = unpackTrees(data.trees);
        BAUM_DATEN.forEach(b => {
          if (treeMap[b.nr]) {
            if (JSON.stringify(b) !== JSON.stringify(treeMap[b.nr])) uiChanged = true;
            Object.assign(b, treeMap[b.nr]);
          }
        });
        try { localStorage.setItem(LS_CUSTOM_CFG, JSON.stringify(treeMap)); } catch (e) {}
      }

      if (data.appearance && typeof data.appearance === 'object') {
        activeAppearance = { ...activeAppearance, ...data.appearance };
        try { localStorage.setItem(LS_APPEARANCE, JSON.stringify(activeAppearance)); } catch (e) {}
        if (typeof applyAppearanceSettings === 'function') applyAppearanceSettings();
      }

      if (data.notifyConfig && typeof data.notifyConfig === 'object') {
        if (typeof activeNotifyConfig === 'object' && activeNotifyConfig) {
          Object.assign(activeNotifyConfig, data.notifyConfig);
        }
        try { localStorage.setItem(LS_NOTIFY_CFG, JSON.stringify(data.notifyConfig)); } catch (e) {}
        if (typeof populateAdminNotifyForm === 'function') populateAdminNotifyForm();
      } else {
        const localCfg = getEffectiveNotifyConfig();
        if (localCfg.aktiv && localCfg.ntfyTopic) {
          fbRequest('notifyConfig', 'PUT', localCfg).catch(() => {});
        }
      }

      if (typeof data.adminPin === 'string' && data.adminPin.trim()) {
        activeAdminPin = data.adminPin.trim();
        try { localStorage.setItem(LS_ADMIN_PIN, activeAdminPin); } catch (e) {}
      }

      const prog = (data.progress && typeof data.progress === 'object') ? data.progress : {};
      const remoteDiscSet = unpackDiscovered(prog);
      const remoteMapOnly = (prog.discoveredMap && typeof prog.discoveredMap === 'object') ? prog.discoveredMap : {};
      const remoteThoughts = unpackThoughts(prog.thoughts);

      const prevRawSize = discoveredNrs.size;
      const cleanLocalDisc = sanitizeDiscoveredSet(discoveredNrs);
      const mergedDisc = new Set([...cleanLocalDisc, ...remoteDiscSet]);
      const mergedThoughts = { ...remoteThoughts, ...thoughtStatusByNr };

      if (mergedDisc.size !== prevRawSize) uiChanged = true;

      const missingRemoteDisc = {};
      mergedDisc.forEach(nr => {
        if (!remoteMapOnly['nr_' + nr]) missingRemoteDisc['nr_' + nr] = true;
      });

      Object.keys(remoteMapOnly).forEach(k => {
        const num = Number(k.startsWith('nr_') ? k.slice(3) : k);
        if (!Number.isInteger(num) || num < 1 || num > 100) {
          fbRequest('progress/discoveredMap/' + k, 'DELETE').catch(() => {});
        }
      });

      const missingRemoteThoughts = {};
      Object.keys(mergedThoughts).forEach(k => {
        if (remoteThoughts[k] !== mergedThoughts[k]) {
          missingRemoteThoughts['t_' + k] = mergedThoughts[k];
          uiChanged = true;
        }
      });

      discoveredNrs = mergedDisc;
      thoughtStatusByNr = mergedThoughts;
      knownDiscovered = new Set(discoveredNrs);

      if (discoveredNrs.size > 0 && typeof LS_INTRO_SEEN !== 'undefined') {
        try { localStorage.setItem(LS_INTRO_SEEN, '1'); } catch (e) {}
        const introEl = document.getElementById('introParchmentOverlay');
        if (introEl && !introEl.classList.contains('hidden') && typeof closeIntroParchment === 'function') {
          closeIntroParchment();
        }
      }

      const remoteDailyAll = {};
      ['dailyRedemptions', 'dailyMap'].forEach(field => {
        if (prog[field] && typeof prog[field] === 'object') {
          Object.keys(prog[field]).forEach(day => {
            remoteDailyAll[day] = { ...(remoteDailyAll[day] || {}), ...normalizeDailyDay(prog[field][day]) };
          });
        }
      });

      const remoteDailyResetAt = Number(prog.dailyResetAt || 0);
      const localDailyResetAt = Number(localStorage.getItem(LS_FB_DAILY_RESET_AT) || 0);
      const todayKey = getTodayKey();
      const missingRemoteToday = {};

      if (remoteDailyResetAt > localDailyResetAt) {
        dailyMap = remoteDailyAll;
        try { localStorage.setItem(LS_FB_DAILY_RESET_AT, String(remoteDailyResetAt)); } catch (e) {}
      } else {
        const allDays = new Set([...Object.keys(remoteDailyAll), ...Object.keys(dailyMap)]);
        const mergedDaily = {};
        allDays.forEach(day => {
          const rObj = remoteDailyAll[day] || {};
          const lObj = dailyMap[day] || {};
          const combined = { ...rObj, ...lObj };
          if (Object.keys(combined).length) mergedDaily[day] = combined;
          if (day === todayKey) {
            Object.keys(combined).forEach(k => {
              if (!rObj[k]) missingRemoteToday[k] = true;
            });
          }
        });
        dailyMap = mergedDaily;
      }

      saveLocalDaily();
      try {
        localStorage.setItem(LS_DISCOVERED, JSON.stringify([...discoveredNrs]));
        localStorage.setItem(LS_THOUGHTS, JSON.stringify(thoughtStatusByNr));
      } catch (e) {}

      if (Object.keys(missingRemoteDisc).length) {
        fbRequest('progress/discoveredMap', 'PATCH', missingRemoteDisc).catch(() => {});
      }
      if (Object.keys(missingRemoteThoughts).length) {
        fbRequest('progress/thoughts', 'PATCH', missingRemoteThoughts).catch(() => {});
      }
      if (Object.keys(missingRemoteToday).length) {
        fbRequest('progress/dailyMap/' + todayKey, 'PATCH', missingRemoteToday).catch(() => {});
      }

      if (uiChanged) {
        if (typeof refreshAllViews === 'function') refreshAllViews();
        if (typeof populateAdminAppearanceForm === 'function') populateAdminAppearanceForm();
        const adminOverlay = document.getElementById('adminOverlay');
        if (adminOverlay && !adminOverlay.classList.contains('hidden') && typeof renderAdminTreeTable === 'function') {
          renderAdminTreeTable();
        }
      }

      syncCounterDom();
      updateLimitBanner();
      updateAdminSyncBar(`Live verbunden (${nowTimeStr()})`, true);
    } catch (e) {
      updateAdminSyncBar(`Offline / Fehler (${e.message})`, false);
    }
  }

  function startLiveStream() {
    if (!isConfigured() || typeof EventSource === 'undefined') return;
    if (liveEventSource) {
      try { liveEventSource.close(); } catch (e) {}
    }
    try {
      liveEventSource = new EventSource(buildUrl('progress'));
      const onRemoteChange = () => {
        clearTimeout(liveDebounceTimer);
        liveDebounceTimer = setTimeout(() => syncFromFirebase(false), 180);
      };
      liveEventSource.addEventListener('put', onRemoteChange);
      liveEventSource.addEventListener('patch', onRemoteChange);
    } catch (e) {}
  }

  // --- TAGESLIMIT BEIM EINLÖSEN PRÜFEN ---

  document.addEventListener('click', e => {
    if (!isLimitReached()) return;
    const btn = e.target && e.target.closest ? e.target.closest('button') : null;
    if (!btn) return;

    const oc = btn.getAttribute('onclick') || '';
    if (oc.includes('redeemGeneratedCodeDirectly') && shouldBlockCode(getCurrentDecoderCode())) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      showDailyLimitModal();
      return;
    }

    const codeInput = document.getElementById('codeInput');
    if (codeInput && btn.type === 'submit' && btn.form && btn.form.contains(codeInput) && shouldBlockCode(codeInput.value)) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      showDailyLimitModal();
    }
  }, true);

  document.addEventListener('submit', e => {
    const codeInput = document.getElementById('codeInput');
    if (codeInput && e.target && e.target.contains(codeInput) && shouldBlockCode(codeInput.value)) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      showDailyLimitModal();
    }
  }, true);

  if (typeof window.redeemGeneratedCodeDirectly === 'function') {
    const origRedeemDirect = window.redeemGeneratedCodeDirectly;
    window.redeemGeneratedCodeDirectly = function (...args) {
      if (shouldBlockCode(getCurrentDecoderCode())) {
        showDailyLimitModal();
        return;
      }
      return origRedeemDirect.apply(this, args);
    };
  }

  // --- BESTEHENDE FUNKTIONEN AUS index.html EINKLINKEN ---

  if (typeof window.refreshAllViews === 'function') {
    const origRefresh = window.refreshAllViews;
    window.refreshAllViews = function (...args) {
      dedupeBaumDaten();
      const res = origRefresh.apply(this, args);
      syncCounterDom();
      return res;
    };
  }

  if (typeof window.saveProgress === 'function') {
    const origSaveProgress = window.saveProgress;
    window.saveProgress = function (...args) {
      discoveredNrs = sanitizeDiscoveredSet(discoveredNrs);
      const res = origSaveProgress.apply(this, args);
      syncCounterDom();
      if (!isResettingProgress) {
        const newlyAdded = [...discoveredNrs].filter(nr => !knownDiscovered.has(nr));
        const dailyPatch = {};
        if (newlyAdded.length) {
          const tk = getTodayKey();
          if (!dailyMap[tk]) dailyMap[tk] = {};
          newlyAdded.forEach(nr => {
            dailyMap[tk]['nr_' + nr] = true;
            dailyPatch['nr_' + nr] = true;
            knownDiscovered.add(nr);
            sendTreePushToApp(nr);
          });
          saveLocalDaily();
          updateLimitBanner();
        }

        const discPatch = {};
        (newlyAdded.length ? newlyAdded : [...discoveredNrs]).forEach(nr => {
          discPatch['nr_' + nr] = true;
        });
        if (Object.keys(discPatch).length) {
          fbRequest('progress/discoveredMap', 'PATCH', discPatch)
            .then(() => updateAdminSyncBar(`Live verbunden (${nowTimeStr()})`, true))
            .catch(() => {});
        }

        const thoughtsPatch = packThoughts(thoughtStatusByNr);
        if (Object.keys(thoughtsPatch).length) {
          fbRequest('progress/thoughts', 'PATCH', thoughtsPatch).catch(() => {});
        }

        if (Object.keys(dailyPatch).length) {
          fbRequest('progress/dailyMap/' + getTodayKey(), 'PATCH', dailyPatch).catch(() => {});
        }
      }
      return res;
    };
  }

  if (typeof window.saveCustomTreeConfig === 'function') {
    const origSaveCustom = window.saveCustomTreeConfig;
    window.saveCustomTreeConfig = function (...args) {
      dedupeBaumDaten();
      const res = origSaveCustom.apply(this, args);
      if (isConfigured() && Array.isArray(BAUM_DATEN) && BAUM_DATEN.length) {
        fbRequest('trees', 'PUT', packTrees(BAUM_DATEN))
          .then(() => updateAdminSyncBar(`Texte live gespeichert (${nowTimeStr()})`, true))
          .catch(e => updateAdminSyncBar(`Speichern fehlgeschlagen (${e.message})`, false));
      }
      return res;
    };
  }

  if (typeof window.saveAppearanceLocal === 'function') {
    const origSaveApp = window.saveAppearanceLocal;
    window.saveAppearanceLocal = function (...args) {
      const res = origSaveApp.apply(this, args);
      if (isConfigured()) {
        clearTimeout(appearanceTimer);
        appearanceTimer = setTimeout(() => {
          fbRequest('appearance', 'PUT', activeAppearance)
            .then(() => updateAdminSyncBar(`Darstellung gespeichert (${nowTimeStr()})`, true))
            .catch(() => {});
        }, 900);
      }
      return res;
    };
  }

  if (typeof window.saveAdminNotifyForm === 'function') {
    const origSaveNotify = window.saveAdminNotifyForm;
    window.saveAdminNotifyForm = function (...args) {
      const res = origSaveNotify.apply(this, args);
      const cfg = getEffectiveNotifyConfig();
      if (typeof activeNotifyConfig === 'object' && activeNotifyConfig) {
        Object.assign(activeNotifyConfig, cfg);
      }
      try { localStorage.setItem(LS_NOTIFY_CFG, JSON.stringify(cfg)); } catch (e) {}
      updateAdminSyncBar();
      if (isConfigured()) {
        clearTimeout(notifyTimer);
        notifyTimer = setTimeout(() => {
          fbRequest('notifyConfig', 'PUT', cfg)
            .then(() => updateAdminSyncBar(`ntfy-Topic in Firebase gespeichert (${nowTimeStr()})`, true))
            .catch(() => {});
        }, 300);
      }
      return res;
    };
  }

  window.runTestNotification = async function () {
    const cfg = getEffectiveNotifyConfig();
    if (typeof activeNotifyConfig === 'object' && activeNotifyConfig) {
      Object.assign(activeNotifyConfig, cfg);
    }
    try { localStorage.setItem(LS_NOTIFY_CFG, JSON.stringify(cfg)); } catch (e) {}

    const box = document.getElementById('notifyTestStatus');
    if (box) {
      box.classList.remove('hidden');
      box.innerHTML = '<p class="text-champagne-200">⏳ Sende Test-Push an die ntfy-App und speichere in Firebase …</p>';
    }

    if (!cfg.aktiv) {
      if (box) box.innerHTML = '<p class="text-rose-300">⚠️ Bitte setze oben zuerst den Haken bei <strong>Aktiv</strong>.</p>';
      return;
    }
    if (!cfg.ntfyTopic) {
      if (box) box.innerHTML = '<p class="text-rose-300">⚠️ Bitte trage zuerst deinen Topic-Namen im Feld <strong>Push aufs Handy (ntfy.sh)</strong> ein.</p>';
      return;
    }

    try {
      await postToNtfyApp(
        cfg.ntfyTopic,
        'Test: Laura Kalender',
        '🎄 Test erfolgreich! Deine ntfy-App ist verbunden.'
      );
      if (isConfigured()) {
        await fbRequest('notifyConfig', 'PUT', cfg);
      }
      if (box) {
        box.innerHTML = `<p class="text-emerald-300 font-semibold">✅ Push erfolgreich an „${cfg.ntfyTopic}“ gesendet & für Lauras Handy in Firebase gespeichert!</p>`;
      }
      updateAdminSyncBar(`ntfy-Topic gespeichert (${nowTimeStr()})`, true);
    } catch (e) {
      if (box) {
        box.innerHTML = `<p class="text-rose-300">❌ Fehler beim Senden an ntfy.sh: ${e.message}</p>`;
      }
    }
  };

  if (typeof window.saveNewAdminPin === 'function') {
    const origSavePin = window.saveNewAdminPin;
    window.saveNewAdminPin = function (...args) {
      const res = origSavePin.apply(this, args);
      if (isConfigured()) {
        fbRequest('adminPin', 'PUT', activeAdminPin).catch(() => {});
      }
      return res;
    };
  }

  if (typeof window.resetUserProgress === 'function') {
    const origResetProgress = window.resetUserProgress;
    window.resetUserProgress = function (...args) {
      isResettingProgress = true;
      let res;
      try {
        res = origResetProgress.apply(this, args);
      } finally {
        isResettingProgress = false;
      }
      if (discoveredNrs.size === 0 && Object.keys(thoughtStatusByNr).length === 0) {
        dailyMap = {};
        knownDiscovered = new Set();
        saveLocalDaily();
        syncCounterDom();
        updateLimitBanner();
        if (isConfigured() && confirm('Soll der Fortschritt auch in Firebase komplett gelöscht werden?')) {
          fbRequest('progress', 'DELETE')
            .then(() => updateAdminSyncBar(`Firebase-Fortschritt gelöscht (${nowTimeStr()})`, true))
            .catch(() => {});
        }
      }
      return res;
    };
  }

  if (typeof window.resetCustomTreeConfig === 'function') {
    const origResetCustom = window.resetCustomTreeConfig;
    window.resetCustomTreeConfig = function (...args) {
      const res = origResetCustom.apply(this, args);
      dedupeBaumDaten();
      if (!localStorage.getItem(LS_CUSTOM_CFG) && isConfigured()) {
        if (confirm('Möchtest du auch die in Firebase gespeicherten Texte zurücksetzen?')) {
          fbRequest('trees', 'DELETE')
            .then(() => updateAdminSyncBar(`Firebase-Texte zurückgesetzt (${nowTimeStr()})`, true))
            .catch(() => {});
        }
      }
      return res;
    };
  }

  if (typeof window.openAdminOverlay === 'function') {
    const origOpenAdmin = window.openAdminOverlay;
    window.openAdminOverlay = function (...args) {
      dedupeBaumDaten();
      const res = origOpenAdmin.apply(this, args);
      injectAdminSyncBar();
      syncFromFirebase(false);
      return res;
    };
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      syncFromFirebase(false);
      startLiveStream();
    }
  });

  setInterval(() => {
    if (!document.hidden) syncFromFirebase(false);
  }, 10000);

  function bootSync() {
    dedupeBaumDaten();
    loadLocalDaily();
    if (typeof discoveredNrs !== 'undefined' && discoveredNrs) {
      discoveredNrs = sanitizeDiscoveredSet(discoveredNrs);
      knownDiscovered = new Set(discoveredNrs);
      try { localStorage.setItem(LS_DISCOVERED, JSON.stringify([...discoveredNrs])); } catch (e) {}
      if (typeof refreshAllViews === 'function') refreshAllViews();
      syncCounterDom();
    }
    injectAdminSyncBar();
    updateLimitBanner();
    setTimeout(() => {
      syncFromFirebase(false);
      startLiveStream();
    }, 60);
  }

  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', bootSync);
  } else {
    bootSync();
  }
})();
