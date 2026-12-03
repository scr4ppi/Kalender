(function () {
  /* KONFIGURATION */
  const FIREBASE_DB_URL = 'https://kalender-d6d2c-default-rtdb.europe-west1.firebasedatabase.app';
  const SECRET_PATH     = 'laura_geheim_7x9k2m';
  const MAX_PER_DAY     = 10;

  const LS_FB_DAILY          = 'laura100_fb_daily_map_v2';
  const LS_FB_DAILY_RESET_AT = 'laura100_fb_daily_reset_at';

  let isResettingProgress = false;
  let appearanceTimer = null;
  let lastSyncText = 'Noch nicht synchronisiert';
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
    const opts = { method: method, headers: { 'Content-Type': 'application/json' }, cache: 'no-store' };
    if (body !== null) opts.body = JSON.stringify(body);
    const res = await fetch(buildUrl(subPath), opts);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return res.json();
  }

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
      rawDay.forEach(function (val) {
        const n = Number(val);
        if (Number.isFinite(n) && n > 0) {
          out['nr_' + n] = true;
        }
      });
    } else if (typeof rawDay === 'object') {
      Object.keys(rawDay).forEach(function (k) {
        if (!rawDay[k]) return;
        if (k.indexOf('nr_') === 0 || k.indexOf('lock_') === 0) {
          out[k] = true;
        } else {
          const n = Number(rawDay[k]);
          if (Number.isFinite(n) && n > 0) {
            out['nr_' + n] = true;
          }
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
        Object.keys(parsed).forEach(function (day) {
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

  function recordNewDiscoveriesToday(newNrs) {
    if (!newNrs || !newNrs.length) return {};
    const key = getTodayKey();
    if (!dailyMap[key]) dailyMap[key] = {};
    const patch = {};
    newNrs.forEach(function (nr) {
      dailyMap[key]['nr_' + nr] = true;
      patch['nr_' + nr] = true;
    });
    saveLocalDaily();
    updateLimitBanner();
    return patch;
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
    return BAUM_DATEN.find(function (b) {
      return b && String(b.code || '').trim().toUpperCase() === clean;
    }) || null;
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
    return disp ? String(disp.textContent || '').trim().toUpperCase() : '';
  }

  function updateLimitBanner() {
    let banner = document.getElementById('fbDailyLimitBanner');
    if (isLimitReached()) {
      if (!banner) {
        const nav = document.querySelector('nav');
        if (nav && nav.parentNode) {
          banner = document.createElement('div');
          banner.id = 'fbDailyLimitBanner';
          banner.setAttribute('style', 'margin-bottom:16px;padding:14px 18px;border-radius:16px;background:rgba(120,40,55,0.45);border:1px solid rgba(217,181,116,0.55);color:#f7f1e3;text-align:center;font-size:13px;line-height:1.5;');
          nav.parentNode.insertBefore(banner, nav);
        }
      }
      if (banner) {
        banner.style.display = 'block';
        banner.innerHTML = `<strong>🎄 Tageslimit erreicht (${getTodayCount()} / ${MAX_PER_DAY} heute):</strong> Morgen ab 00:00 Uhr kannst du wieder neue Bäume öffnen. Bereits entdeckte Bäume bleiben jederzeit sichtbar.`;
      }
    } else if (banner) {
      banner.style.display = 'none';
    }
  }

  function showDailyLimitModal() {
    const errEl = document.getElementById('redeemError');
    if (errEl) errEl.classList.add('hidden');

    let modal = document.getElementById('fbDailyLimitModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'fbDailyLimitModal';
      modal.setAttribute('style', 'position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,0.82);backdrop-filter:blur(4px);');
      modal.innerHTML =
        '<div style="max-width:420px;width:100%;border-radius:24px;padding:28px 24px;background:#0f261c;border:1.5px solid rgba(217,181,116,0.6);box-shadow:0 24px 60px rgba(0,0,0,0.75);text-align:center;color:#f7f1e3;">' +
        '<div style="font-size:38px;margin-bottom:10px;">🎄✨</div>' +
        '<h3 style="font-family:Georgia,serif;font-size:26px;font-weight:600;color:#f3dfb6;margin:0 0 12px 0;">Für heute genug gezaubert</h3>' +
        '<p id="fbDailyLimitMsg" style="font-size:15px;line-height:1.55;margin:0 0 10px 0;color:rgba(247,241,227,0.9);"></p>' +
        '<p style="font-size:12px;margin:0 0 20px 0;color:rgba(243,223,182,0.72);">Deine bereits entdeckten Bäume kannst du dir natürlich jederzeit weiter ansehen.</p>' +
        '<button id="fbDailyLimitCloseBtn" type="button" style="width:100%;padding:12px 18px;border:none;border-radius:12px;font-weight:600;font-size:14px;color:#0a1c14;background:linear-gradient(90deg,#f3dfb6,#d9b574);cursor:pointer;">Bis morgen!</button>' +
        '</div>';
      modal.addEventListener('click', function (e) {
        if (e.target === modal) modal.style.display = 'none';
      });
      document.body.appendChild(modal);
      document.getElementById('fbDailyLimitCloseBtn').addEventListener('click', function () {
        modal.style.display = 'none';
      });
    }

    const msgEl = document.getElementById('fbDailyLimitMsg');
    if (msgEl) {
      msgEl.textContent = `Du hast heute schon ${MAX_PER_DAY} von ${MAX_PER_DAY} Weihnachtsbäumen eingelöst. Damit die Vorfreude noch ein bisschen länger anhält, warten die nächsten Bäume ab morgen auf dich.`;
    }
    modal.style.display = 'flex';
  }

  function packTrees(arr) {
    const out = {};
    arr.forEach(function (b) { out['nr_' + b.nr] = { ...b }; });
    return out;
  }

  function unpackTrees(raw) {
    const map = {};
    if (!raw || typeof raw !== 'object') return map;
    Object.keys(raw).forEach(function (k) {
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
      progress.discovered.forEach(function (n) {
        const num = Number(n);
        if (Number.isFinite(num) && num >= 1 && num <= 100) set.add(num);
      });
    }
    if (progress.discoveredMap && typeof progress.discoveredMap === 'object') {
      Object.keys(progress.discoveredMap).forEach(function (k) {
        if (!progress.discoveredMap[k]) return;
        const clean = k.indexOf('nr_') === 0 ? k.slice(3) : k;
        const num = Number(clean);
        if (Number.isFinite(num) && num >= 1 && num <= 100) set.add(num);
      });
    }
    return set;
  }

  function packThoughts(obj) {
    const out = {};
    Object.keys(obj || {}).forEach(function (k) { out['t_' + k] = obj[k]; });
    return out;
  }

  function unpackThoughts(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    Object.keys(raw).forEach(function (k) {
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
    bar.innerHTML =
      '<div class="text-xs text-cream/90"><span id="fbSyncStatusText" class="font-medium text-emerald-200">⚪ Firebase wird verbunden …</span></div>' +
      '<div class="flex flex-wrap gap-2">' +
      '<button id="fbReloadBtn" type="button" class="px-3 py-1.5 rounded-lg bg-spruce-800 border border-champagne-400/35 text-champagne-200 hover:bg-spruce-700 text-xs font-medium cursor-pointer">🔄 Stand laden</button>' +
      '<button id="fbAddTreesBtn" type="button" class="px-3 py-1.5 rounded-lg bg-spruce-800 border border-champagne-400/35 text-champagne-200 hover:bg-spruce-700 text-xs font-medium cursor-pointer">➕ Nummern nachtragen</button>' +
      '<button id="fbLockTodayBtn" type="button" class="px-3 py-1.5 rounded-lg bg-wine-700 border border-rose-300/35 text-rose-100 hover:bg-wine-600 text-xs font-medium cursor-pointer">🚫 Heute sperren</button>' +
      '<button id="fbResetDailyBtn" type="button" class="px-3 py-1.5 rounded-lg bg-spruce-800 border border-champagne-400/35 text-champagne-200 hover:bg-spruce-700 text-xs font-medium cursor-pointer">🔓 Heute freigeben</button>' +
      '<button id="fbPushAllBtn" type="button" class="px-3 py-1.5 rounded-lg bg-emerald-800 hover:bg-emerald-700 text-cream text-xs font-semibold cursor-pointer">☁️ Alle Texte hochladen</button>' +
      '</div>';
    panel.prepend(bar);

    document.getElementById('fbReloadBtn').addEventListener('click', function () {
      syncFromFirebase(true);
    });

    document.getElementById('fbAddTreesBtn').addEventListener('click', async function () {
      const input = prompt('Welche Baum-Nummern (1–100) sollen als entdeckt nachgetragen werden? Mit Komma trennen (z. B. 1, 5, 12, 23):');
      if (!input) return;
      const parts = input.split(/[^0-9]+/).map(Number).filter(function (n) { return Number.isFinite(n) && n >= 1 && n <= 100; });
      const unique = [...new Set(parts)];
      if (!unique.length) return;
      const patch = {};
      unique.forEach(function (nr) {
        discoveredNrs.add(nr);
        knownDiscovered.add(nr);
        patch['nr_' + nr] = true;
      });
      try { localStorage.setItem(LS_DISCOVERED, JSON.stringify([...discoveredNrs])); } catch (e) {}
      try {
        await fbRequest('progress/discoveredMap', 'PATCH', patch);
        if (typeof refreshAllViews === 'function') refreshAllViews();
        if (typeof renderAdminTreeTable === 'function') renderAdminTreeTable();
        updateAdminSyncBar(`${unique.length} Bäume nachgetragen (${nowTimeStr()})`, true);
      } catch (e) {
        updateAdminSyncBar(`Nachtragen fehlgeschlagen (${e.message})`, false);
      }
    });

    document.getElementById('fbLockTodayBtn').addEventListener('click', async function () {
      const key = getTodayKey();
      if (!dailyMap[key]) dailyMap[key] = {};
      const patch = {};
      let idx = 1;
      while (Object.keys(dailyMap[key]).length < MAX_PER_DAY) {
        const lockKey = 'lock_' + idx++;
        dailyMap[key][lockKey] = true;
        patch[lockKey] = true;
      }
      saveLocalDaily();
      updateLimitBanner();
      try {
        if (Object.keys(patch).length) {
          await fbRequest('progress/dailyMap/' + key, 'PATCH', patch);
        }
        updateAdminSyncBar(`Heute sofort gesperrt (${getTodayCount()} / ${MAX_PER_DAY})`, true);
      } catch (e) {
        updateAdminSyncBar(`Sperren fehlgeschlagen (${e.message})`, false);
      }
    });

    document.getElementById('fbResetDailyBtn').addEventListener('click', async function () {
      const key = getTodayKey();
      delete dailyMap[key];
      saveLocalDaily();
      updateLimitBanner();
      const dailyResetTs = Date.now();
      try { localStorage.setItem(LS_FB_DAILY_RESET_AT, String(dailyResetTs)); } catch (e) {}
      try {
        await fbRequest('progress/dailyMap/' + key, 'DELETE');
        await fbRequest('progress/dailyRedemptions/' + key, 'DELETE');
        await fbRequest('progress', 'PATCH', { dailyResetAt: dailyResetTs });
        updateAdminSyncBar(`Tageslimit für heute freigegeben (${nowTimeStr()})`, true);
      } catch (e) {
        updateAdminSyncBar(`Freigeben fehlgeschlagen (${e.message})`, false);
      }
    });

    document.getElementById('fbPushAllBtn').addEventListener('click', async function () {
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

  /* NUR ATOMARES PATCHEN — ÜBERSCHREIBT NIEMALS ANDERE GERÄTE */
  async function patchProgressDelta(newNrs, dailyPatch) {
    if (!isConfigured()) return;
    try {
      const discPatch = {};
      (newNrs && newNrs.length ? newNrs : [...discoveredNrs]).forEach(function (nr) {
        discPatch['nr_' + nr] = true;
      });
      if (Object.keys(discPatch).length) {
        await fbRequest('progress/discoveredMap', 'PATCH', discPatch);
      }
      const thoughtsPatch = packThoughts(thoughtStatusByNr);
      if (Object.keys(thoughtsPatch).length) {
        await fbRequest('progress/thoughts', 'PATCH', thoughtsPatch);
      }
      if (dailyPatch && Object.keys(dailyPatch).length) {
        await fbRequest('progress/dailyMap/' + getTodayKey(), 'PATCH', dailyPatch);
      }
      updateAdminSyncBar(`Synchronisiert (${nowTimeStr()})`, true);
    } catch (e) {
      console.warn('[Firebase Sync] Fortschritt-Sync fehlgeschlagen:', e);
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
    appearanceTimer = setTimeout(async function () {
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
          await patchProgressDelta([...discoveredNrs], dailyMap[getTodayKey()]);
        }
        updateLimitBanner();
        updateAdminSyncBar('Verbunden (noch leer — klicke auf „Alle Texte hochladen“)', true);
        return;
      }

      if (data.trees) {
        const treeMap = unpackTrees(data.trees);
        BAUM_DATEN.forEach(function (b) {
          if (treeMap[b.nr]) Object.assign(b, treeMap[b.nr]);
        });
        try { localStorage.setItem(LS_CUSTOM_CFG, JSON.stringify(treeMap)); } catch (e) {}
      }

      if (data.appearance && typeof data.appearance === 'object') {
        activeAppearance = { ...activeAppearance, ...data.appearance };
        try { localStorage.setItem(LS_APPEARANCE, JSON.stringify(activeAppearance)); } catch (e) {}
        if (typeof applyAppearanceSettings === 'function') applyAppearanceSettings();
      }

      if (typeof data.adminPin === 'string' && data.adminPin.trim()) {
        activeAdminPin = data.adminPin.trim();
        try { localStorage.setItem(LS_ADMIN_PIN, activeAdminPin); } catch (e) {}
      }

      /* FORTSCHRITT IMMER ZUSAMMENFÜHREN (NIEMALS LÖSCHEN) */
      const progress = (data.progress && typeof data.progress === 'object') ? data.progress : {};
      const remoteDiscSet = unpackDiscovered(progress);
      const remoteMapOnly = (progress.discoveredMap && typeof progress.discoveredMap === 'object') ? progress.discoveredMap : {};
      const remoteThoughts = unpackThoughts(progress.thoughts);

      const mergedDisc = new Set([...discoveredNrs, ...remoteDiscSet]);
      const mergedThoughts = { ...remoteThoughts, ...thoughtStatusByNr };

      const missingRemoteDisc = {};
      mergedDisc.forEach(function (nr) {
        if (!remoteMapOnly['nr_' + nr]) missingRemoteDisc['nr_' + nr] = true;
      });

      const missingRemoteThoughts = {};
      Obj
