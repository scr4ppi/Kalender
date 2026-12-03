(function () {
  const FB_URL = 'https://kalender-d6d2c-default-rtdb.europe-west1.firebasedatabase.app';
  const SECRET = 'laura_geheim_7x9k2m';
  const MAX_DAY = 10;

  const LS_DAILY = 'laura100_fb_daily_map_v2';
  const LS_DAILY_RST = 'laura100_fb_daily_reset_at';

  let resetting = false;
  let appTimer = null;
  let syncMsg = 'Verbinde …';
  let syncOk = null;
  let dailyMap = {};
  let knownDisc = new Set();

  function api(sub, method, body) {
    const url = FB_URL + '/' + SECRET + (sub ? '/' + sub : '') + '.json';
    const opts = { method: method || 'GET', headers: { 'Content-Type': 'application/json' }, cache: 'no-store' };
    if (body !== undefined) opts.body = JSON.stringify(body);
    return fetch(url, opts).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  function todayKey() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function normDay(raw) {
    const out = {};
    if (!raw) return out;
    if (Array.isArray(raw)) {
      raw.forEach(function (v) { if (Number(v) > 0) out['nr_' + Number(v)] = true; });
    } else if (typeof raw === 'object') {
      Object.keys(raw).forEach(function (k) {
        if (!raw[k]) return;
        if (k.indexOf('nr_') === 0 || k.indexOf('lock_') === 0) out[k] = true;
        else if (Number(raw[k]) > 0) out['nr_' + Number(raw[k])] = true;
      });
    }
    return out;
  }

  function loadDaily() {
    try {
      const p = JSON.parse(localStorage.getItem(LS_DAILY) || '{}');
      dailyMap = {};
      if (p && typeof p === 'object') {
        Object.keys(p).forEach(function (d) {
          const n = normDay(p[d]);
          if (Object.keys(n).length) dailyMap[d] = n;
        });
      }
    } catch (e) { dailyMap = {}; }
  }

  function saveDaily() {
    try { localStorage.setItem(LS_DAILY, JSON.stringify(dailyMap)); } catch (e) {}
  }

  function todayCount() {
    const o = dailyMap[todayKey()];
    return o ? Object.keys(o).length : 0;
  }

  function limitHit() {
    return MAX_DAY > 0 && todayCount() >= MAX_DAY;
  }

  function cleanCode(raw) {
    if (!raw) return '';
    if (typeof raw === 'object' && raw.code) return String(raw.code).trim().toUpperCase();
    return String(raw).trim().toUpperCase();
  }

  function shouldBlock(rawCode) {
    if (!limitHit()) return false;
    const c = cleanCode(rawCode);
    if (c && typeof BAUM_DATEN !== 'undefined' && Array.isArray(BAUM_DATEN)) {
      const entry = BAUM_DATEN.find(function (b) { return b && cleanCode(b.code) === c; });
      if (entry && typeof discoveredNrs !== 'undefined' && discoveredNrs.has(entry.nr)) return false;
    }
    return true;
  }

  function decoderCode() {
    if (typeof lastGeneratedCode !== 'undefined' && lastGeneratedCode) {
      const c = cleanCode(lastGeneratedCode);
      if (c && c !== '[OBJECT OBJECT]') return c;
    }
    const el = document.getElementById('generatedCodeDisplay');
    return el ? cleanCode(el.textContent) : '';
  }

  function updateBanner() {
    let b = document.getElementById('fbDailyLimitBanner');
    if (limitHit()) {
      if (!b) {
        const nav = document.querySelector('nav');
        if (nav && nav.parentNode) {
          b = document.createElement('div');
          b.id = 'fbDailyLimitBanner';
          b.setAttribute('style', 'margin-bottom:16px;padding:14px 18px;border-radius:16px;background:rgba(120,40,55,0.45);border:1px solid rgba(217,181,116,0.55);color:#f7f1e3;text-align:center;font-size:13px;line-height:1.5;');
          nav.parentNode.insertBefore(b, nav);
        }
      }
      if (b) {
        b.style.display = 'block';
        b.innerHTML = '<strong>🎄 Tageslimit erreicht (' + todayCount() + ' / ' + MAX_DAY + ' heute):</strong> Morgen ab 00:00 Uhr kannst du wieder neue Bäume öffnen. Bereits entdeckte Bäume bleiben jederzeit sichtbar.';
      }
    } else if (b) {
      b.style.display = 'none';
    }
  }

  function showLimitModal() {
    const err = document.getElementById('redeemError');
    if (err) err.classList.add('hidden');
    let m = document.getElementById('fbDailyLimitModal');
    if (!m) {
      m = document.createElement('div');
      m.id = 'fbDailyLimitModal';
      m.setAttribute('style', 'position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,0.82);backdrop-filter:blur(4px);');
      m.innerHTML = '<div style="max-width:420px;width:100%;border-radius:24px;padding:28px 24px;background:#0f261c;border:1.5px solid rgba(217,181,116,0.6);box-shadow:0 24px 60px rgba(0,0,0,0.75);text-align:center;color:#f7f1e3;"><div style="font-size:38px;margin-bottom:10px;">🎄✨</div><h3 style="font-family:Georgia,serif;font-size:26px;font-weight:600;color:#f3dfb6;margin:0 0 12px 0;">Für heute genug gezaubert</h3><p style="font-size:15px;line-height:1.55;margin:0 0 10px 0;color:rgba(247,241,227,0.9);">Du hast heute schon ' + MAX_DAY + ' von ' + MAX_DAY + ' Weihnachtsbäumen eingelöst. Damit die Vorfreude noch ein bisschen länger anhält, warten die nächsten Bäume ab morgen auf dich.</p><p style="font-size:12px;margin:0 0 20px 0;color:rgba(243,223,182,0.72);">Deine bereits entdeckten Bäume kannst du dir natürlich jederzeit weiter ansehen.</p><button id="fbLimitOk" type="button" style="width:100%;padding:12px 18px;border:none;border-radius:12px;font-weight:600;font-size:14px;color:#0a1c14;background:linear-gradient(90deg,#f3dfb6,#d9b574);cursor:pointer;">Bis morgen!</button></div>';
      m.addEventListener('click', function (e) { if (e.target === m) m.style.display = 'none'; });
      document.body.appendChild(m);
      document.getElementById('fbLimitOk').addEventListener('click', function () { m.style.display = 'none'; });
    }
    m.style.display = 'flex';
  }

  function nowStr() {
    return new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function setStatus(msg, ok) {
    if (msg) syncMsg = msg;
    if (typeof ok === 'boolean') syncOk = ok;
    const el = document.getElementById('fbSyncStatusText');
    if (!el) return;
    const cnt = (typeof discoveredNrs !== 'undefined' && discoveredNrs) ? discoveredNrs.size : 0;
    const dot = syncOk === true ? '🟢' : (syncOk === false ? '🔴' : '⚪');
    el.textContent = dot + ' Firebase: ' + syncMsg + ' · Entdeckt: ' + cnt + ' / 100 · Heute: ' + todayCount() + ' / ' + MAX_DAY;
  }

  function packTrees() {
    const out = {};
    BAUM_DATEN.forEach(function (b) { out['nr_' + b.nr] = Object.assign({}, b); });
    return out;
  }

  function injectBar() {
    if (document.getElementById('fbSyncAdminBar')) return;
    const panel = document.getElementById('adminPanelList');
    if (!panel) return;
    const bar = document.createElement('div');
    bar.id = 'fbSyncAdminBar';
    bar.className = 'p-3.5 rounded-2xl bg-spruce-950/90 border border-emerald-400/35 flex flex-wrap items-center justify-between gap-2.5';
    bar.innerHTML = '<div class="text-xs text-cream/90"><span id="fbSyncStatusText" class="font-medium text-emerald-200">⚪ Verbinde …</span></div><div class="flex flex-wrap gap-2"><button id="fbReloadBtn" type="button" class="px-3 py-1.5 rounded-lg bg-spruce-800 border border-champagne-400/35 text-champagne-200 text-xs cursor-pointer">🔄 Stand laden</button><button id="fbAddBtn" type="button" class="px-3 py-1.5 rounded-lg bg-spruce-800 border border-champagne-400/35 text-champagne-200 text-xs cursor-pointer">➕ Nummern nachtragen</button><button id="fbLockBtn" type="button" class="px-3 py-1.5 rounded-lg bg-wine-700 border border-rose-300/35 text-rose-100 text-xs cursor-pointer">🚫 Heute sperren</button><button id="fbUnlockBtn" type="button" class="px-3 py-1.5 rounded-lg bg-spruce-800 border border-champagne-400/35 text-champagne-200 text-xs cursor-pointer">🔓 Heute freigeben</button><button id="fbPushBtn" type="button" class="px-3 py-1.5 rounded-lg bg-emerald-800 text-cream text-xs font-semibold cursor-pointer">☁️ Alle Texte hochladen</button></div>';
    panel.prepend(bar);

    document.getElementById('fbReloadBtn').addEventListener('click', function () { sync(true); });

    document.getElementById('fbAddBtn').addEventListener('click', function () {
      const inp = prompt('Baum-Nummern (1–100) mit Komma getrennt eingeben (z. B. 1, 5, 12):');
      if (!inp) return;
      const nums = [...new Set(inp.split(/[^0-9]+/).map(Number).filter(function (n) { return n >= 1 && n <= 100; }))];
      if (!nums.length) return;
      const patch = {};
      nums.forEach(function (n) { discoveredNrs.add(n); knownDisc.add(n); patch['nr_' + n] = true; });
      try { localStorage.setItem(LS_DISCOVERED, JSON.stringify([...discoveredNrs])); } catch (e) {}
      api('progress/discoveredMap', 'PATCH', patch).then(function () {
        if (typeof refreshAllViews === 'function') refreshAllViews();
        if (typeof renderAdminTreeTable === 'function') renderAdminTreeTable();
        setStatus(nums.length + ' Bäume nachgetragen (' + nowStr() + ')', true);
      }).catch(function (e) { setStatus('Fehler (' + e.message + ')', false); });
    });

    document.getElementById('fbLockBtn').addEventListener('click', function () {
      const k = todayKey();
      if (!dailyMap[k]) dailyMap[k] = {};
      const patch = {};
      let i = 1;
      while (Object.keys(dailyMap[k]).length < MAX_DAY) {
        const lk = 'lock_' + (i++);
        dailyMap[k][lk] = true;
        patch[lk] = true;
      }
      saveDaily();
      updateBanner();
      api('progress/dailyMap/' + k, 'PATCH', patch).then(function () {
        setStatus('Heute gesperrt (' + nowStr() + ')', true);
      }).catch(function (e) { setStatus('Fehler (' + e.message + ')', false); });
    });

    document.getElementById('fbUnlockBtn').addEventListener('click', function () {
      const k = todayKey();
      delete dailyMap[k];
      saveDaily();
      updateBanner();
      const ts = Date.now();
      try { localStorage.setItem(LS_DAILY_RST, String(ts)); } catch (e) {}
      Promise.all([
        api('progress/dailyMap/' + k, 'DELETE'),
        api('progress/dailyRedemptions/' + k, 'DELETE'),
        api('progress', 'PATCH', { dailyResetAt: ts })
      ]).then(function () {
        setStatus('Heute freigegeben (' + nowStr() + ')', true);
      }).catch(function (e) { setStatus('Fehler (' + e.message + ')', false); });
    });

    document.getElementById('fbPushBtn').addEventListener('click', function () {
      setStatus('Lade Texte hoch …', null);
      Promise.all([
        api('trees', 'PUT', packTrees()),
        api('appearance', 'PUT', activeAppearance),
        api('adminPin', 'PUT', activeAdminPin)
      ]).then(function () {
        setStatus('Alle 100 Texte gespeichert (' + nowStr() + ')', true);
      }).catch(function (e) { setStatus('Fehler (' + e.message + ')', false); });
    });

    setStatus();
  }

  function sync(manual) {
    if (manual) setStatus('Lade Stand …', null);
    api('', 'GET').then(function (data) {
      if (!data || typeof data !== 'object') {
        updateBanner();
        setStatus('Verbunden (noch leer)', true);
        return;
      }
      if (data.trees && typeof data.trees === 'object') {
        const map = {};
        Object.keys(data.trees).forEach(function (k) {
          const it = data.trees[k];
          if (it && typeof it === 'object' && it.nr != null) map[it.nr] = it;
        });
        BAUM_DATEN.forEach(function (b) { if (map[b.nr]) Object.assign(b, map[b.nr]); });
        try { localStorage.setItem(LS_CUSTOM_CFG, JSON.stringify(map)); } catch (e) {}
      }
      if (data.appearance && typeof data.appearance === 'object') {
        Object.assign(activeAppearance, data.appearance);
        try { localStorage.setItem(LS_APPEARANCE, JSON.stringify(activeAppearance)); } catch (e) {}
        if (typeof applyAppearanceSettings === 'function') applyAppearanceSettings();
      }
      if (typeof data.adminPin === 'string' && data.adminPin.trim()) {
        activeAdminPin = data.adminPin.trim();
        try { localStorage.setItem(LS_ADMIN_PIN, activeAdminPin); } catch (e) {}
      }

      const prog = (data.progress && typeof data.progress === 'object') ? data.progress : {};
      const rMap = (prog.discoveredMap && typeof prog.discoveredMap === 'object') ? prog.discoveredMap : {};
      const mergedDisc = new Set(discoveredNrs);
      if (Array.isArray(prog.discovered)) {
        prog.discovered.forEach(function (n) { if (Number(n) >= 1 && Number(n) <= 100) mergedDisc.add(Number(n)); });
      }
      Object.keys(rMap).forEach(function (k) {
        if (!rMap[k]) return;
        const n = Number(k.indexOf('nr_') === 0 ? k.slice(3) : k);
        if (n >= 1 && n <= 100) mergedDisc.add(n);
      });

      const rThoughts = {};
      if (prog.thoughts && typeof prog.thoughts === 'object') {
        Object.keys(prog.thoughts).forEach(function (k) {
          if (prog.thoughts[k] != null) rThoughts[k.indexOf('t_') === 0 ? k.slice(2) : k] = prog.thoughts[k];
        });
      }
      const mergedThoughts = Object.assign({}, rThoughts, thoughtStatusByNr);

      const missDisc = {};
      mergedDisc.forEach(function (n) { if (!rMap['nr_' + n]) missDisc['nr_' + n] = true; });
      const missTh = {};
      Object.keys(mergedThoughts).forEach(function (k) { if (rThoughts[k] !== mergedThoughts[k]) missTh['t_' + k] = mergedThoughts[k]; });

      discoveredNrs = mergedDisc;
      thoughtStatusByNr = mergedThoughts;
      knownDisc = new Set(discoveredNrs);

      if (discoveredNrs.size > 0 && typeof LS_INTRO_SEEN !== 'undefined') {
        try { localStorage.setItem(LS_INTRO_SEEN, '1'); } catch (e) {}
        const introEl = document.getElementById('introParchmentOverlay');
        if (introEl && !introEl.classList.contains('hidden') && typeof closeIntroParchment === 'function') {
          closeIntroParchment();
        }
      }

      const rDailyAll = {};
      ['dailyRedemptions', 'dailyMap'].forEach(function (field) {
        if (prog[field] && typeof prog[field] === 'object') {
          Object.keys(prog[field]).forEach(function (d) {
            rDailyAll[d] = Object.assign({}, rDailyAll[d] || {}, normDay(prog[field][d]));
          });
        }
      });

      const rRst = Number(prog.dailyResetAt || 0);
      const lRst = Number(localStorage.getItem(LS_DAILY_RST) || 0);
      const tk = todayKey();
      const missToday = {};

      if (rRst > lRst) {
        dailyMap = rDailyAll;
        try { localStorage.setItem(LS_DAILY_RST, String(rRst)); } catch (e) {}
      } else {
        const days = new Set(Object.keys(rDailyAll).concat(Object.keys(dailyMap)));
        const nextDaily = {};
        days.forEach(function (d) {
          const comb = Object.assign({}, rDailyAll[d] || {}, dailyMap[d] || {});
          if (Object.keys(comb).length) nextDaily[d] = comb;
          if (d === tk) {
            Object.keys(comb).forEach(function (k) { if (!(rDailyAll[d] || {})[k]) missToday[k] = true; });
          }
        });
        dailyMap = nextDaily;
      }

      saveDaily();
      try {
        localStorage.setItem(LS_DISCOVERED, JSON.stringify([...discoveredNrs]));
        localStorage.setItem(LS_THOUGHTS, JSON.stringify(thoughtStatusByNr));
      } catch (e) {}

      if (Object.keys(missDisc).length) api('progress/discoveredMap', 'PATCH', missDisc).catch(function () {});
      if (Object.keys(missTh).length) api('progress/thoughts', 'PATCH', missTh).catch(function () {});
      if (Object.keys(missToday).length) api('progress/dailyMap/' + tk, 'PATCH', missToday).catch(function () {});

      if (typeof refreshAllViews === 'function') refreshAllViews();
      if (typeof populateAdminAppearanceForm === 'function') populateAdminAppearanceForm();
      const ov = document.getElementById('adminOverlay');
      if (ov && !ov.classList.contains('hidden') && typeof renderAdminTreeTable === 'function') renderAdminTreeTable();

      updateBanner();
      setStatus('Synchronisiert (' + nowStr() + ')', true);
    }).catch(function (e) {
      setStatus('Fehler (' + e.message + ')', false);
    });
  }

  document.addEventListener('click', function (e) {
    if (!limitHit()) return;
    const btn = e.target && e.target.closest ? e.target.closest('button') : null;
    if (!btn) return;
    const oc = btn.getAttribute('onclick') || '';
    if (oc.indexOf('redeemGeneratedCodeDirectly') !== -1 && shouldBlock(decoderCode())) {
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); showLimitModal();
      return;
    }
    const ci = document.getElementById('codeInput');
    if (ci && btn.type === 'submit' && btn.form && btn.form.contains(ci) && shouldBlock(ci.value)) {
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); showLimitModal();
    }
  }, true);

  document.addEventListener('submit', function (e) {
    const ci = document.getElementById('codeInput');
    if (ci && e.target && e.target.contains(ci) && shouldBlock(ci.value)) {
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); showLimitModal();
    }
  }, true);

  if (typeof window.redeemGeneratedCodeDirectly === 'function') {
    const orig = window.redeemGeneratedCodeDirectly;
    window.redeemGeneratedCodeDirectly = function () {
      if (shouldBlock(decoderCode())) { showLimitModal(); return; }
      return orig.apply(this, arguments);
    };
  }

  if (typeof window.saveProgress === 'function') {
    const orig = window.saveProgress;
    window.saveProgress = function () {
      const r = orig.apply(this, arguments);
      if (!resetting) {
        const added = [...discoveredNrs].filter(function (n) { return !knownDisc.has(n); });
        const dPatch = {};
        if (added.length) {
          const tk = todayKey();
          if (!dailyMap[tk]) dailyMap[tk] = {};
          added.forEach(function (n) { dailyMap[tk]['nr_' + n] = true; dPatch['nr_' + n] = true; knownDisc.add(n); });
          saveDaily();
          updateBanner();
        }
        const pDisc = {};
        (added.length ? added : [...discoveredNrs]).forEach(function (n) { pDisc['nr_' + n] = true; });
        if (Object.keys(pDisc).length) api('progress/discoveredMap', 'PATCH', pDisc).then(function () { setStatus('Synchronisiert (' + nowStr() + ')', true); }).catch(function () {});
        const pTh = {};
        Object.keys(thoughtStatusByNr).forEach(function (k) { pTh['t_' + k] = thoughtStatusByNr[k]; });
        if (Object.keys(pTh).length) api('progress/thoughts', 'PATCH', pTh).catch(function () {});
        if (Object.keys(dPatch).length) api('progress/dailyMap/' + todayKey(), 'PATCH', dPatch).catch(function () {});
      }
      return r;
    };
  }

  if (typeof window.saveCustomTreeConfig === 'function') {
    const orig = window.saveCustomTreeConfig;
    window.saveCustomTreeConfig = function () {
      const r = orig.apply(this, arguments);
      api('trees', 'PUT', packTrees()).then(function () { setStatus('Texte gespeichert (' + nowStr() + ')', true); }).catch(function () {});
      return r;
    };
  }

  if (typeof window.saveAppearanceLocal === 'function') {
    const orig = window.saveAppearanceLocal;
    window.saveAppearanceLocal = function () {
      const r = orig.apply(this, arguments);
      clearTimeout(appTimer);
      appTimer = setTimeout(function () { api('appearance', 'PUT', activeAppearance).catch(function () {}); }, 900);
      return r;
    };
  }

  if (typeof window.saveNewAdminPin === 'function') {
    const orig = window.saveNewAdminPin;
    window.saveNewAdminPin = function () {
      const r = orig.apply(this, arguments);
      api('adminPin', 'PUT', activeAdminPin).catch(function () {});
      return r;
    };
  }

  if (typeof window.resetUserProgress === 'function') {
    const orig = window.resetUserProgress;
    window.resetUserProgress = function () {
      resetting = true;
      let r;
      try { r = orig.apply(this, arguments); } finally { resetting = false; }
      if (discoveredNrs.size === 0 && Object.keys(thoughtStatusByNr).length === 0) {
        dailyMap = {}; knownDisc = new Set(); saveDaily(); updateBanner();
        if (confirm('Soll der Fortschritt auch in Firebase komplett gelöscht werden?')) {
          api('progress', 'DELETE').then(function () { setStatus('Firebase-Fortschritt gelöscht (' + nowStr() + ')', true); }).catch(function () {});
        }
      }
      return r;
    };
  }

  if (typeof window.resetCustomTreeConfig === 'function') {
    const orig = window.resetCustomTreeConfig;
    window.resetCustomTreeConfig = function () {
      const r = orig.apply(this, arguments);
      if (!localStorage.getItem(LS_CUSTOM_CFG) && confirm('Auch gespeicherte Texte in Firebase löschen?')) {
        api('trees', 'DELETE').catch(function () {});
      }
      return r;
    };
  }

  if (typeof window.openAdminOverlay === 'function') {
    const orig = window.openAdminOverlay;
    window.openAdminOverlay = function () {
      const r = orig.apply(this, arguments);
      injectBar();
      sync(false);
      return r;
    };
  }

  document.addEventListener('visibilitychange', function () { if (!document.hidden) sync(false); });

  function init() {
    loadDaily();
    if (typeof discoveredNrs !== 'undefined' && discoveredNrs) knownDisc = new Set(discoveredNrs);
    injectBar();
    updateBanner();
    setTimeout(function () { sync(false); }, 60);
  }

  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', init);
  else init();
})();