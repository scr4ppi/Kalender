/* ============================================================================
   FIREBASE REALTIME SYNC + TAGESLIMIT für „Für Laura — 100 Weihnachtsbäume“
   Speichert Texte, Darstellung, Fortschritt & Tageslimit live in Firebase.
   ============================================================================ */
(function () {
  // >>> HIER DEINE DATEN EINTRAGEN <<<
  const FIREBASE_DB_URL = 'https://kalender-d6d2c-default-rtdb.europe-west1.firebasedatabase.app';
  const SECRET_PATH     = 'laura_geheim_7x9k2m';
  const MAX_PER_DAY     = 10; // 0 = Tageslimit deaktiviert
  // >>> AB HIER NICHTS MEHR ÄNDERN <<<

  const LS_FB_RESET_AT       = 'laura100_fb_reset_at';
  const LS_FB_DAILY          = 'laura100_fb_daily_redemptions';
  const LS_FB_DAILY_RESET_AT = 'laura100_fb_daily_reset_at';

  let isResettingProgress = false;
  let appearanceTimer = null;
  let lastSyncText = 'Noch nicht synchronisiert';
  let lastSyncOk = null;
  let dailyRedemptions = {};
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
    const opts = { method, headers: { 'Content-Type': 'application/json' } };
    if (body !== null) opts.body = JSON.stringify(body);
    const res = await fetch(buildUrl(subPath), opts);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return res.json();
  }

  // Lokales Datum (YYYY-MM-DD), damit um 00:00 Uhr Ortszeit zurückgesetzt wird
  function getTodayKey() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function loadLocalDaily() {
    try {
      const parsed = JSON.parse(localStorage.getItem(LS_FB_DAILY) || '{}');
      if (parsed && typeof parsed === 'object') {
        dailyRedemptions = unpackDaily(parsed);
      }
    } catch (e) {
      dailyRedemptions = {};
    }
  }

  function saveLocalDaily() {
    try {
      localStorage.setItem(LS_FB_DAILY, JSON.stringify(dailyRedemptions));
    } catch (e) {}
  }

  function unpackDaily(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    Object.keys(raw).forEach(dateKey => {
      const val = raw[dateKey];
      const arr = Array.isArray(val)
        ? val
        : (val && typeof val === 'object' ? Object.values(val) : []);
      const clean = [...new Set(arr.map(Number).filter(n => Number.isFinite(n) && n > 0))];
      if (clean.length) out[dateKey] = clean;
    });
    return out;
  }

  function getTodayCount() {
    const list = dailyRedemptions[getTodayKey()];
    return Array.isArray(list) ? list.length : 0;
  }

  function recordNewDiscoveriesToday(newNrs) {
    if (!newNrs || !newNrs.length) return;
    const key = getTodayKey();
    const set = new Set(dailyRedemptions[key] || []);
    newNrs.forEach(nr => set.add(nr));
    dailyRedemptions[key] = [...set];
    saveLocalDaily();
  }

  function findTreeByCode(rawCode) {
    const clean = String(rawCode || '').trim().toUpperCase();
    if (!clean || typeof BAUM_DATEN === 'undefined' || !Array.isArray(BAUM_DATEN)) return null;
    return BAUM_DATEN.find(b => b && String(b.code || '').trim().toUpperCase() === clean) || null;
  }

  function isDailyLimitReachedForCode(rawCode) {
    if (!MAX_PER_DAY || MAX_PER_DAY <= 0) return false;
    const entry = findTreeByCode(rawCode);
    // Nur echte, noch unentdeckte Bäume blockieren (bereits entdeckte & Tippfehler passieren normal)
    if (!entry) return false;
    if (typeof discoveredNrs !== 'undefined' && discoveredNrs.has(entry.nr)) return false;
    return getTodayCount() >= MAX_PER_DAY;
  }

  function showDailyLimitModal() {
    const errEl = document.getElementById('redeemError');
    if (errEl) errEl.classList.add('hidden');

    let modal = document.getElementById('fbDailyLimitModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'fbDailyLimitModal';
      modal.className = 'fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm';
      modal.innerHTML = `
        <div class="max-w-md w-full rounded-3xl p-6 sm:p-7 bg-spruce-900 border border-champagne-300/55 shadow-2xl text-center space-y-4">
          <div class="text-4xl">🎄✨</div>
          <h3 class="font-serif text-2xl sm:text-3xl font-semibold text-champagne-100">
            Für heute genug gezaubert
          </h3>
          <p id="fbDailyLimitMsg" class="text-sm sm:text-base text-cream/85 leading-relaxed"></p>
          <p class="text-xs text-champagne-200/70">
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
      modal.addEventListener('click', (e) => {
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

  // Schlüssel-Präfixe verhindern, dass Firebase Zahlen-Keys automatisch in Arrays umwandelt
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

  function updateAdminSyncBar(msg, ok) {
    if (msg) lastSyncText = msg;
    if (typeof ok === 'boolean') lastSyncOk = ok;
    const el = document.getElementById('fbSyncStatusText');
    if (!el) return;
    const count = (typeof discoveredNrs !== 'undefined' && discoveredNrs) ? discoveredNrs.size : 0;
    const dot = lastSyncOk === true ? '🟢' : (lastSyncOk === false ? '🔴' : '⚪');
    const dailyPart = MAX_PER_DAY > 0 ? ` · Heute: ${getTodayCount()} / ${MAX_PER_DAY}` : '';
    el.textContent = `${dot} Firebase: ${lastSyncText} · Entdeckt: ${count} / 100${dailyPart}`;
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
        <button id="fbResetDailyBtn" type="button" class="px-3 py-1.5 rounded-lg bg-spruce-800 border border-champagne-400/35 text-champagne-200 hover:bg-spruce-700 text-xs font-medium cursor-pointer">
          🔓 Tageslimit heute zurücksetzen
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
    document.getElementById('fbResetDailyBtn').addEventListener('click', async () => {
      delete dailyRedemptions[getTodayKey()];
      saveLocalDaily();
      const dailyResetTs = Date.now();
      try { localStorage.setItem(LS_FB_DAILY_RESET_AT, String(dailyResetTs)); } catch (e) {}
      await pushProgress(null, dailyResetTs);
      updateAdminSyncBar(`Tageslimit für heute zurückgesetzt (${nowTimeStr()})`, true);
    });
    document.getElementById('fbPushAllBtn').addEventListener('click', async () => {
      updateAdminSyncBar('Lade Texte hoch …', null);
      try {
        await pushAllAdminData();
        updateAdminSyncBar(`Alle 100 Texte gespeichert (${nowTimeStr()})`, true);
      } catch (e) {
        updateAdminSyncBar(`Fehler beim Hochladen (${e.message})`, false);
      }
    });

    updateAdminSyncBar();
  }

  // --- SCHREIBEN NACH FIREBASE ---

  async function pushProgress(overrideResetAt = null, overrideDailyResetAt = null) {
    if (!isConfigured()) return;
    const resetAt = overrideResetAt !== null
      ? overrideResetAt
      : Number(localStorage.getItem(LS_FB_RESET_AT) || 0);
    const dailyResetAt = overrideDailyResetAt !== null
      ? overrideDailyResetAt
      : Number(localStorage.getItem(LS_FB_DAILY_RESET_AT) || 0);

    const payload = {
      discovered: [...discoveredNrs],
      thoughts: packThoughts(thoughtStatusByNr),
      dailyRedemptions,
      resetAt,
      dailyResetAt,
      updatedAt: Date.now()
    };
    try {
      await fbRequest('progress', 'PUT', payload);
      updateAdminSyncBar(`Synchronisiert (${nowTimeStr()})`, true);
    } catch (e) {
      console.warn('[Firebase Sync] Fortschritt-Upload fehlgeschlagen:', e);
      updateAdminSyncBar(`Fortschritt-Sync fehlgeschlagen (${e.message})`, false);
    }
  }

  async function pushTrees() {
    if (!isConfigured() || !Array.isArray(BAUM_DATEN) || !BAUM_DATEN.length) return;
    try {
      await fbRequest('trees', 'PUT', packTrees(BAUM_DATEN));
      updateAdminSyncBar(`Texte live gespeichert (${nowTimeStr()})`, true);
    } catch (e) {
      console.warn('[Firebase Sync] Texte-Upload fehlgeschlagen:', e);
      updateAdminSyncBar(`Speichern fehlgeschlagen (${e.message})`, false);
    }
  }

  function pushAppearanceDebounced() {
    if (!isConfigured()) return;
    clearTimeout(appearanceTimer);
    appearanceTimer = setTimeout(async () => {
      try {
        await fbRequest('appearance', 'PUT', activeAppearance);
        updateAdminSyncBar(`Darstellung gespeichert (${nowTimeStr()})`, true);
      } catch (e) {
        console.warn('[Firebase Sync] Darstellung-Upload fehlgeschlagen:', e);
      }
    }, 900);
  }

  async function pushAdminPin() {
    if (!isConfigured()) return;
    try {
      await fbRequest('adminPin', 'PUT', activeAdminPin);
    } catch (e) {
      console.warn('[Firebase Sync] PIN-Upload fehlgeschlagen:', e);
    }
  }

  async function pushAllAdminData() {
    await fbRequest('trees', 'PUT', packTrees(BAUM_DATEN));
    await fbRequest('appearance', 'PUT', activeAppearance);
    await fbRequest('adminPin', 'PUT', activeAdminPin);
  }

  // --- LESEN AUS FIREBASE ---

  async function syncFromFirebase(manual = false) {
    if (!isConfigured()) {
      updateAdminSyncBar('URL / geheimer Pfad in firebase-sync.js noch nicht eingetragen', false);
      return;
    }
    if (manual) updateAdminSyncBar('Lade aktuellen Stand …', null);

    try {
      const data = await fbRequest('', 'GET');

      if (!data || typeof data !== 'object') {
        if (discoveredNrs.size > 0 || Object.keys(thoughtStatusByNr).length > 0) {
          await pushProgress();
        }
        updateAdminSyncBar('Verbunden (noch leer — klicke auf „Alle Texte hochladen“)', true);
        return;
      }

      // 1. Texte & Baum-Konfiguration übernehmen
      if (data.trees) {
        const treeMap = unpackTrees(data.trees);
        BAUM_DATEN.forEach(b => {
          if (treeMap[b.nr]) Object.assign(b, treeMap[b.nr]);
        });
        try { localStorage.setItem(LS_CUSTOM_CFG, JSON.stringify(treeMap)); } catch (e) {}
      }

      // 2. Darstellung (Handschrift, Pergament-Text) übernehmen
      if (data.appearance && typeof data.appearance === 'object') {
        activeAppearance = { ...activeAppearance, ...data.appearance };
        try { localStorage.setItem(LS_APPEARANCE, JSON.stringify(activeAppearance)); } catch (e) {}
        if (typeof applyAppearanceSettings === 'function') applyAppearanceSettings();
      }

      // 3. Admin-PIN übernehmen
      if (typeof data.adminPin === 'string' && data.adminPin.trim()) {
        activeAdminPin = data.adminPin.trim();
        try { localStorage.setItem(LS_ADMIN_PIN, activeAdminPin); } catch (e) {}
      }

      // 4. Fortschritt & Tageszähler zusammenführen
      if (data.progress && typeof data.progress === 'object') {
        const remoteDisc = Array.isArray(data.progress.discovered) ? data.progress.discovered : [];
        const remoteThoughts = unpackThoughts(data.progress.thoughts);
        const remoteDaily = unpackDaily(data.progress.dailyRedemptions);
        const remoteResetAt = Number(data.progress.resetAt || 0);
        const localResetAt = Number(localStorage.getItem(LS_FB_RESET_AT) || 0);
        const remoteDailyResetAt = Number(data.progress.dailyResetAt || 0);
        const localDailyResetAt = Number(localStorage.getItem(LS_FB_DAILY_RESET_AT) || 0);

        let needsPushBack = false;

        if (remoteResetAt > localResetAt) {
          discoveredNrs = new Set(remoteDisc);
          thoughtStatusByNr = { ...remoteThoughts };
          dailyRedemptions = { ...remoteDaily };
          try {
            localStorage.setItem(LS_FB_RESET_AT, String(remoteResetAt));
            localStorage.setItem(LS_FB_DAILY_RESET_AT, String(Math.max(remoteResetAt, remoteDailyResetAt)));
          } catch (e) {}
        } else {
          const mergedDisc = new Set([...discoveredNrs, ...remoteDisc]);
          const mergedThoughts = { ...remoteThoughts, ...thoughtStatusByNr };
          if (
            mergedDisc.size > remoteDisc.length ||
            Object.keys(mergedThoughts).length > Object.keys(remoteThoughts).length
          ) {
            needsPushBack = true;
          }
          discoveredNrs = mergedDisc;
          thoughtStatusByNr = mergedThoughts;

          if (remoteDailyResetAt > localDailyResetAt) {
            dailyRedemptions = { ...remoteDaily };
            try { localStorage.setItem(LS_FB_DAILY_RESET_AT, String(remoteDailyResetAt)); } catch (e) {}
          } else {
            const allDays = new Set([...Object.keys(remoteDaily), ...Object.keys(dailyRedemptions)]);
            const mergedDaily = {};
            allDays.forEach(day => {
              const rArr = remoteDaily[day] || [];
              const lArr = dailyRedemptions[day] || [];
              const merged = [...new Set([...rArr, ...lArr])];
              if (merged.length) mergedDaily[day] = merged;
              if (merged.length > rArr.length) needsPushBack = true;
            });
            dailyRedemptions = mergedDaily;
          }
        }

        knownDiscovered = new Set(discoveredNrs);
        saveLocalDaily();

        try {
          localStorage.setItem(LS_DISCOVERED, JSON.stringify([...discoveredNrs]));
          localStorage.setItem(LS_THOUGHTS, JSON.stringify(thoughtStatusByNr));
        } catch (e) {}

        if (needsPushBack) {
          pushProgress(remoteResetAt, Math.max(remoteDailyResetAt, localDailyResetAt));
        }
      } else if (discoveredNrs.size > 0 || Object.keys(thoughtStatusByNr).length > 0) {
        knownDiscovered = new Set(discoveredNrs);
        await pushProgress();
      }

      // 5. Oberfläche aktualisieren
      if (typeof refreshAllViews === 'function') refreshAllViews();
      if (typeof populateAdminAppearanceForm === 'function') populateAdminAppearanceForm();
      const adminOverlay = document.getElementById('adminOverlay');
      if (adminOverlay && !adminOverlay.classList.contains('hidden') && typeof renderAdminTreeTable === 'function') {
        renderAdminTreeTable();
      }

      updateAdminSyncBar(`Synchronisiert (${nowTimeStr()})`, true);
    } catch (e) {
      console.warn('[Firebase Sync] Laden fehlgeschlagen (Offline-Modus aktiv):', e);
      const hint = e.message.includes('401') || e.message.includes('403')
        ? 'Zugriff verweigert — Regeln & geheimen Pfad prüfen'
        : `Offline / Fehler (${e.message})`;
      updateAdminSyncBar(hint, false);
    }
  }

  // --- TAGESLIMIT BEIM EINLÖSEN PRÜFEN ---

  // 1. Tab „Code einlösen“ (Formular-Submit vor der Verarbeitung abfangen)
  document.addEventListener('submit', function (e) {
    const codeInput = document.getElementById('codeInput');
    if (!codeInput || !e.target || !e.target.contains(codeInput)) return;
    if (isDailyLimitReachedForCode(codeInput.value)) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      showDailyLimitModal();
    }
  }, true);

  // 2. Tab „Baum gefunden“ -> Button „Direkt einlösen →“ abfangen
  if (typeof window.redeemGeneratedCodeDirectly === 'function') {
    const origRedeemDirect = window.redeemGeneratedCodeDirectly;
    window.redeemGeneratedCodeDirectly = function (...args) {
      const code = (typeof lastGeneratedCode !== 'undefined' && lastGeneratedCode)
        ? lastGeneratedCode
        : (document.getElementById('generatedCodeDisplay')?.textContent || '');
      if (isDailyLimitReachedForCode(code)) {
        showDailyLimitModal();
        return;
      }
      return origRedeemDirect.apply(this, args);
    };
  }

  // --- BESTEHENDE FUNKTIONEN AUS index.html EINKLINKEN ---

  if (typeof window.saveProgress === 'function') {
    const origSaveProgress = window.saveProgress;
    window.saveProgress = function (...args) {
      const res = origSaveProgress.apply(this, args);
      if (!isResettingProgress) {
        const newlyAdded = [...discoveredNrs].filter(nr => !knownDiscovered.has(nr));
        if (newlyAdded.length) {
          recordNewDiscoveriesToday(newlyAdded);
          knownDiscovered = new Set(discoveredNrs);
        }
        pushProgress();
      }
      return res;
    };
  }

  if (typeof window.saveCustomTreeConfig === 'function') {
    const origSaveCustom = window.saveCustomTreeConfig;
    window.saveCustomTreeConfig = function (...args) {
      const res = origSaveCustom.apply(this, args);
      pushTrees();
      return res;
    };
  }

  if (typeof window.saveAppearanceLocal === 'function') {
    const origSaveApp = window.save      }

        try {
          localStorage.setItem(LS_DISCOVERED, JSON.stringify([...discoveredNrs]));
          localStorage.setItem(LS_THOUGHTS, JSON.stringify(thoughtStatusByNr));
        } catch (e) {}
      } else if (discoveredNrs.size > 0 || Object.keys(thoughtStatusByNr).length > 0) {
        // Bestehende Funde aus Lauras Browser einmalig nach Firebase übernehmen
        await pushProgress();
      }

      // 5. Oberfläche aktualisieren
      if (typeof refreshAllViews === 'function') refreshAllViews();
      if (typeof populateAdminAppearanceForm === 'function') populateAdminAppearanceForm();
      const adminOverlay = document.getElementById('adminOverlay');
      if (adminOverlay && !adminOverlay.classList.contains('hidden') && typeof renderAdminTreeTable === 'function') {
        renderAdminTreeTable();
      }

      updateAdminSyncBar(`Synchronisiert (${nowTimeStr()})`, true);
    } catch (e) {
      console.warn('[Firebase Sync] Laden fehlgeschlagen (Offline-Modus aktiv):', e);
      const hint = e.message.includes('401') || e.message.includes('403')
        ? 'Zugriff verweigert — Regeln & geheimen Pfad prüfen'
        : `Offline / Fehler (${e.message})`;
      updateAdminSyncBar(hint, false);
    }
  }

  // --- BESTEHENDE FUNKTIONEN AUS index.html EINKLINKEN ---

  if (typeof window.saveProgress === 'function') {
    const origSaveProgress = window.saveProgress;
    window.saveProgress = function (...args) {
      const res = origSaveProgress.apply(this, args);
      if (!isResettingProgress) pushProgress();
      return res;
    };
  }

  if (typeof window.saveCustomTreeConfig === 'function') {
    const origSaveCustom = window.saveCustomTreeConfig;
    window.saveCustomTreeConfig = function (...args) {
      const res = origSaveCustom.apply(this, args);
      pushTrees();
      return res;
    };
  }

  if (typeof window.saveAppearanceLocal === 'function') {
    const origSaveApp = window.saveAppearanceLocal;
    window.saveAppearanceLocal = function (...args) {
      const res = origSaveApp.apply(this, args);
      pushAppearanceDebounced();
      return res;
    };
  }

  if (typeof window.saveNewAdminPin === 'function') {
    const origSavePin = window.saveNewAdminPin;
    window.saveNewAdminPin = function (...args) {
      const res = origSavePin.apply(this, args);
      pushAdminPin();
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
        const resetTs = Date.now();
        try { localStorage.setItem(LS_FB_RESET_AT, String(resetTs)); } catch (e) {}
        pushProgress(resetTs);
      }
      return res;
    };
  }

  if (typeof window.resetCustomTreeConfig === 'function') {
    const origResetCustom = window.resetCustomTreeConfig;
    window.resetCustomTreeConfig = function (...args) {
      const res = origResetCustom.apply(this, args);
      if (!localStorage.getItem(LS_CUSTOM_CFG) && isConfigured()) {
        if (confirm('Möchtest du auch die in Firebase gespeicherten Texte zurücksetzen?')) {
          fbRequest('trees', 'DELETE').then(() => {
            updateAdminSyncBar(`Firebase-Texte zurückgesetzt (${nowTimeStr()})`, true);
          }).catch(() => {});
        }
      }
      return res;
    };
  }

  if (typeof window.openAdminOverlay === 'function') {
    const origOpenAdmin = window.openAdminOverlay;
    window.openAdminOverlay = function (...args) {
      const res = origOpenAdmin.apply(this, args);
      injectAdminSyncBar();
      syncFromFirebase(false);
      return res;
    };
  }

  window.addEventListener('DOMContentLoaded', () => {
    injectAdminSyncBar();
    // Kurz nach loadAllData() aus index.html synchronisieren
    setTimeout(() => syncFromFirebase(false), 60);
  });
})();
