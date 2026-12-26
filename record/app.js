'use strict';
const $ = (id) => document.getElementById(id);
const SR = 16000;                       // fréquence attendue par Whisper
const CFG = window.MSR || {};
const say = (m) => { $('statusText').textContent = m; };
const IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const INSTALLED = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

const store = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} },
};

/* ---------- Statistiques anonymes (GA4) : jamais d'audio, de texte ni de titre ---------- */
window.dataLayer = window.dataLayer || [];
function gtag() { dataLayer.push(arguments); }
let statsLoaded = false, statsConfigured = false;
const statsOn = () => store.get('stats') !== '0';
function startStats() {
  if (!CFG.GA_ID) return;
  window['ga-disable-' + CFG.GA_ID] = !statsOn();
  if (!statsOn()) return;
  if (!statsConfigured) {
    statsConfigured = true;
    gtag('js', new Date());
    gtag('config', CFG.GA_ID, { anonymize_ip: true, send_page_view: false, page_title: 'Medscroll Record' });
  }
  if (statsLoaded || !navigator.onLine) return;
  statsLoaded = true;
  const s = document.createElement('script');
  s.async = true;
  s.src = 'https://www.googletagmanager.com/gtag/js?id=' + CFG.GA_ID;
  s.onerror = () => { statsLoaded = false; };
  document.head.append(s);
}
function suivre(nom, params) {
  try {
    if (!CFG.GA_ID || !statsOn()) return;
    const p = {};
    Object.entries(params || {}).forEach(([k, v]) => {
      if (typeof v === 'number' && isFinite(v)) p[k] = Math.round(v * 10) / 10;
      else if (typeof v === 'string') p[k] = v.slice(0, 60);
    });
    startStats();
    gtag('event', ((CFG.PREFIX || '') + nom).slice(0, 40), p);
  } catch (e) {}
}
addEventListener('online', startStats);

/* ---------- Messages, feuille de dialogue ---------- */
let toastTimer;
function toast(msg, ms = 4200) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

// Feuille en bas de l'écran (remplace confirm). Renvoie l'id du bouton choisi, ou null si on la ferme.
function ask({ titre, texte, body, boutons }) {
  return new Promise((resolve) => {
    const d = $('sheet');
    if (d.open) d.close();
    $('shTitle').textContent = titre || '';
    $('shText').textContent = texte || '';
    $('shText').hidden = !texte;
    $('shBody').textContent = '';
    if (body) $('shBody').append(body);
    const row = $('shBtns');
    row.textContent = '';
    let result = null;
    boutons.forEach((b) => {
      const el = document.createElement('button');
      el.className = 'btn' + (b.pri ? ' pri' : '') + (b.danger ? ' danger' : '');
      el.textContent = b.label;
      el.onclick = () => { result = b.id; d.close(); };
      row.append(el);
    });
    d.onclose = () => resolve(result);
    d.onclick = (e) => { if (e.target === d) d.close(); };
    d.showModal();
  });
}
const confirmer = async (titre, texte, ok = 'Confirmer', danger = false) =>
  (await ask({ titre, texte, boutons: [{ id: 'ok', label: ok, pri: !danger, danger }, { id: 'no', label: 'Annuler' }] })) === 'ok';

/* ---------- Stockage local (rien ne se perd si l'application se ferme) ---------- */
let db;
const openDB = () => new Promise((resolve, reject) => {
  const r = indexedDB.open('coursnote', 2);
  r.onupgradeneeded = (e) => {
    const d = r.result;
    if (e.oldVersion < 1) {
      d.createObjectStore('recordings', { keyPath: 'id' });
      d.createObjectStore('chunks', { keyPath: ['recId', 'n'] });
      d.createObjectStore('queue', { keyPath: 'qid', autoIncrement: true });
      d.createObjectStore('kv');
    }
    if (e.oldVersion < 2) d.createObjectStore('courses', { keyPath: 'id' });
  };
  r.onblocked = () => toast('Fermez les autres onglets de l\'application pour terminer la mise à jour.');
  r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); resolve(r.result); };
  r.onerror = () => reject(r.error);
});
const tx = (name, mode, fn) => new Promise((resolve, reject) => {
  const t = db.transaction(name, mode);
  const req = fn(t.objectStore(name));
  t.oncomplete = () => resolve(req && req.result);
  t.onabort = () => reject(t.error);
});
const chunksOf = (id) => IDBKeyRange.bound([id, 0], [id, Infinity]);

let saveTimer;
function save() {
  clearTimeout(saveTimer);
  return tx('kv', 'readwrite', (s) => s.put({
    title: $('courseTitle').value, subject: $('courseSubject').value,
    text: $('transcriptArea').value, summary: $('summaryArea').value,
  }, 'state')).catch(() => say('Stockage plein : exportez le texte et supprimez des enregistrements.'));
}
const saveSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(save, 600); };

function updateSize() {
  const v = $('transcriptArea').value;
  const lines = v ? v.split('\n').length : 0;
  $('sizeInfo').textContent = `${lines} lignes · ${(new Blob([v]).size / 1024).toFixed(1)} Ko`;
}

function appendText(piece) {
  if (!piece) return;
  const a = $('transcriptArea');
  const atEnd = a.scrollHeight - a.scrollTop - a.clientHeight < 40;
  const { selectionStart, selectionEnd } = a;
  a.value += (a.value && !a.value.endsWith('\n') ? '\n' : '') + piece + '\n';
  if (document.activeElement === a) a.setSelectionRange(selectionStart, selectionEnd);
  if (atEnd) a.scrollTop = a.scrollHeight;
  updateSize();
}

/* ---------- Onglets ---------- */
const TABS = ['rec', 'txt', 'crs', 'set'];
const TITLES = { rec: 'Enregistrer', txt: 'Texte du cours', crs: 'Cours', set: 'Réglages' };
function showTab(name, user = true) {
  TABS.forEach((t) => {
    $('v-' + t).hidden = t !== name;
    $('tab-' + t).setAttribute('aria-selected', String(t === name));
  });
  $('topTitle').textContent = TITLES[name];
  $('main').scrollTop = 0;
  if (name === 'crs') renderCourses();
  if (name === 'set') renderSettings();
  if (user) suivre('onglet', { nom: name });
}
TABS.forEach((t) => { $('tab-' + t).onclick = () => showTab(t); });

/* ---------- Écran allumé pendant le travail ---------- */
let wakeLock = null, recording = false, busy = false;
async function keepAwake() {
  const needed = recording || busy;
  try {
    if (needed && !wakeLock && navigator.wakeLock && !document.hidden) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!needed && wakeLock) {
      await wakeLock.release();
    }
  } catch (e) {}
}
document.addEventListener('visibilitychange', keepAwake);

/* ---------- Appareil et choix des modèles ---------- */
const MOBILE = IOS || (navigator.userAgentData && typeof navigator.userAgentData.mobile === 'boolean'
  ? navigator.userAgentData.mobile : /Android|Mobile/i.test(navigator.userAgent));
// L'identifiant est le dépôt de la version « processeur » : les choix déjà enregistrés restent valables.
// gpu = version pour carte graphique (WebGPU), plus lourde à télécharger, expérimentale.
const MODELS = [
  { id: 'parakeet', nom: 'Parakeet (rapide)', taille: '≈ 700 Mo', niveau: 2, para: true,
    desc: 'Conseillé pour les cours en français (8 Go ou ordinateur). Ne comprend ni le lingala ni le swahili : les passages douteux sont signalés.' },
  { id: 'Xenova/whisper-tiny', nom: 'Léger', taille: '≈ 45 Mo', niveau: 0,
    desc: 'Rapide, mais beaucoup d\'erreurs en français. À garder pour dépanner.' },
  { id: 'Xenova/whisper-base', nom: 'Moyen', taille: '≈ 80 Mo', niveau: 1,
    gpu: { repo: 'onnx-community/whisper-base', taille: '≈ 210 Mo' },
    desc: 'Plus fiable que Léger, mais encore des erreurs en français.' },
  { id: 'Xenova/whisper-small', nom: 'Précis', taille: '≈ 250 Mo', niveau: 2,
    gpu: { repo: 'onnx-community/whisper-small', taille: '≈ 590 Mo' },
    desc: 'Le minimum correct pour le français. Plus lent : demande un téléphone récent.' },
  { id: 'onnx-community/whisper-large-v3-turbo', nom: 'Maximum (Turbo)', taille: 'plus de 600 Mo', niveau: 2, gpuOnly: true, pc: true,
    desc: 'Meilleure qualité. Prévu pour un ordinateur avec carte graphique : sur téléphone, l\'application risque de s\'arrêter.' },
];
const modelInfo = (id) => MODELS.find((m) => m.id === id);
const LEVELS = ['Léger', 'Moyen', 'Élevé'];

// navigator.deviceMemory n'existe que sur Chrome, Edge, Opera et Samsung Internet (valeurs 0,25 à 8).
// Ailleurs on suppose un appareil moyen, et le garde-fou ci-dessous rattrape les plantages.
const device = { mem: navigator.deviceMemory, cores: navigator.hardwareConcurrency || 0, gpu: false, level: 1 };
function computeLevel() {
  if (device.mem !== undefined) device.level = device.mem <= 2 ? 0 : device.mem <= 4 ? 1 : 2;
  else device.level = device.cores && device.cores <= 2 ? 0 : 1;
}
const allowed = (m) => m.niveau <= device.level && (!m.gpuOnly || device.gpu);
const pcOnly = (m) => !!m.pc && MOBILE;     // Turbo : jamais conseillé sur téléphone

const listOf = (k) => { try { const l = JSON.parse(store.get(k, '[]')); return Array.isArray(l) ? l : []; } catch (e) { return []; } };
const failedList = () => listOf('model.failed');          // modèles qui n'ont pas pu démarrer ici
const gpuFailedList = () => listOf('gpu.failed');         // modèles dont le mode carte graphique a échoué ici
function addTo(key, id) { const l = listOf(key); if (!l.includes(id)) store.set(key, JSON.stringify([...l, id])); }
const markFailed = (id) => addTo('model.failed', id);
const markGpuFailed = (id) => addTo('gpu.failed', id);
function clearFailed(id, gpuMode) {
  const key = gpuMode ? 'gpu.failed' : 'model.failed';
  store.set(key, JSON.stringify(listOf(key).filter((x) => x !== id)));
}

// Le modèle le plus capable que l'appareil peut porter
function recommended() {
  const order = [...(['lingala', 'swahili'].includes($('langSelect').value) ? [] : ['parakeet']), 'onnx-community/whisper-large-v3-turbo', 'Xenova/whisper-small', 'Xenova/whisper-base', 'Xenova/whisper-tiny'];
  const failed = failedList();
  return order.find((id) => { const m = modelInfo(id); return allowed(m) && !pcOnly(m) && !failed.includes(id); }) || 'Xenova/whisper-tiny';
}

/* Interrupteurs expérimentaux (éteints par défaut) */
const gpuWanted = () => device.gpu && store.get('gpu') === '1';
const mtWanted = () => store.get('mt') === '1';
function threadsWanted() {
  if (!mtWanted() || !window.crossOriginIsolated) return 1;
  const t = Math.min(4, device.cores >> 1);
  return t >= 2 ? t : 1;
}
// Annonce le choix « multi-cœurs » au service worker (qui ajoute alors les en-têtes d'isolation au prochain chargement)
async function pushMt(on) {
  try {
    if ('caches' in window) {
      if (on) await (await caches.open('flag-mt')).put('on', new Response('1'));
      else await caches.delete('flag-mt');
    }
  } catch (e) {}
  try {
    const sw = navigator.serviceWorker && navigator.serviceWorker.controller;
    if (sw) sw.postMessage({ type: 'mt', on: !!on });
  } catch (e) {}
}

// Version téléchargée d'un modèle : dépôt, moteur et précision des fichiers
const SPECS = {
  cpu: (m) => ({ repo: m.id, device: 'wasm', dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' }, mode: 'cpu', taille: m.taille }),
  gpu: (m) => (m.gpuOnly
    ? { repo: m.id, device: 'webgpu', dtype: { encoder_model: 'q4', decoder_model_merged: 'q4' }, mode: 'gpu', taille: m.taille }
    : { repo: m.gpu.repo, device: 'webgpu', dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' }, mode: 'gpu', taille: m.gpu.taille }),
};
function spec(m) {            // version utilisée en ce moment
  if (m.para) {
    const gpu = !MOBILE && device.gpu && !gpuFailedList().includes(m.id);
    return { repo: m.id, para: true, device: gpu ? 'webgpu' : 'wasm', dtype: {}, mode: gpu ? 'gpu' : 'cpu', taille: gpu ? '≈ 1,3 Go' : m.taille };
  }
  if (m.gpuOnly) return SPECS.gpu(m);
  if (m.gpu && gpuWanted() && !gpuFailedList().includes(m.id)) return SPECS.gpu(m);
  return SPECS.cpu(m);
}
const variants = (m) => (m.para ? [spec(m)] : m.gpuOnly ? [SPECS.gpu(m)] : m.gpu ? [SPECS.cpu(m), SPECS.gpu(m)] : [SPECS.cpu(m)]);
const SUFFIX = { fp32: '', q8: '_quantized', q4: '_q4' };

function buildModelSelect(prefer) {
  const sel = $('modelSelect'), all = $('showAll').checked;
  const keep = prefer || sel.value || store.get('model');
  const failed = failedList(), rec = recommended();
  sel.textContent = '';
  MODELS.forEach((m) => {
    const bad = failed.includes(m.id), heavy = !allowed(m), pc = pcOnly(m);
    const o = document.createElement('option');
    o.value = m.id;
    o.textContent = `${m.nom} · ${spec(m).taille}` + (m.id === rec ? ' · conseillé' : '')
      + (bad ? ' · a échoué ici' : pc ? ' · ordinateur seulement' : heavy ? ' · trop lourd' : '');
    o.disabled = (m.gpuOnly && !device.gpu) || ((heavy || bad || pc) && !all);
    sel.append(o);
  });
  const pick = [...sel.options].find((o) => o.value === keep && !o.disabled) || [...sel.options].find((o) => o.value === rec);
  sel.value = pick.value;
}

/* Vitesse mesurée sur cet appareil : secondes de calcul pour 1 minute d'audio, par modèle, mode et nombre de cœurs */
const speedKey = (id, mode, t) => `${id}|${mode}|${t}`;
function speedStore() { try { return JSON.parse(store.get('speed', '{}')) || {}; } catch (e) { return {}; } }
function recordSpeed(id, mode, threads, audio, calc) {
  if (audio < 10 || calc <= 0) return;        // les passages très courts faussent la mesure
  const all = speedStore(), k = speedKey(id, mode, threads);
  const s = all[k] || { a: 0, c: 0 };
  s.a += audio; s.c += calc;
  if (s.a > 1200) { s.a *= 0.5; s.c *= 0.5; } // on garde surtout les mesures récentes
  all[k] = s;
  store.set('speed', JSON.stringify(all));
}
function fmtDur(s) {
  if (s < 1) return 'moins de 1 s';
  const t = Math.round(s);
  if (t < 60) return `${t} s`;
  const m = Math.floor(t / 60), r = t % 60;
  return r ? `${m} min ${String(r).padStart(2, '0')} s` : `${m} min`;
}
function speedText(id, mode) {
  const all = speedStore(), out = [];
  Object.keys(all).filter((k) => k.startsWith(`${id}|${mode}|`)).sort().forEach((k) => {
    const s = all[k], t = Number(k.split('|')[2]);
    if (s.a < 10) return;
    const who = mode === 'gpu' ? '' : t > 1 ? `${t} cœurs : ` : '1 cœur : ';
    out.push(`${who}1 min d'audio → ${fmtDur((s.c / s.a) * 60)}`);
  });
  return out.join(' · ');
}

/* Garde-fou mémoire : sur un téléphone faible, l'onglet est tué sans message d'erreur.
   Le repère est effacé à la fermeture normale ; s'il est encore là au démarrage, le modèle a planté.
   Il retient aussi le mode (carte graphique, multi-cœurs) pour désactiver le bon responsable. */
let guard = null, runCfg = { mode: 'cpu', mt: false };
function syncGuard() { if (guard && !document.hidden) store.set('model.guard', JSON.stringify(guard)); else store.del('model.guard'); }
function setGuard(phase, model) { guard = phase ? { phase, model, mode: runCfg.mode, mt: runCfg.mt } : null; syncGuard(); }
document.addEventListener('visibilitychange', syncGuard);
addEventListener('pagehide', () => store.del('model.guard'));
function checkCrash() {
  const g = store.get('model.guard');
  store.del('model.guard');
  if (!g) return;
  try {
    const { model, phase, mode, mt } = JSON.parse(g);
    const m = modelInfo(model);
    if (!m) return;
    let msg;
    if (mode === 'gpu' && !m.gpuOnly) {
      markGpuFailed(model);
      msg = `L'application s'est arrêtée avec le mode carte graphique (« ${m.nom} »). Ce mode est désactivé pour ce modèle : retour au mode normal.`;
    } else if (mt) {
      store.set('mt', '0');
      pushMt(false);
      msg = 'L\'application s\'est arrêtée pendant un calcul sur plusieurs cœurs. Cette option est désactivée.';
    } else {
      markFailed(model);
      msg = `L'application s'est arrêtée avec le modèle « ${m.nom} » (mémoire insuffisante probable). Il est désactivé : essayez un modèle plus léger.`;
    }
    suivre('modele_plantage', { modele: m.nom, phase, mode: mt ? mode + '+mt' : mode || 'cpu' });
    setTimeout(() => toast(msg, 9000), 600);
  } catch (e) {}
}

/* ---------- Modèle de transcription ---------- */
let worker = null, modelState = 'none', nextId = 0, currentModel = null, currentThreads = 1, dlStart = 0;
const waiting = new Map();
let stat = { audio: 0, calcul: 0 };

async function isCached(sp) {
  if (sp.para) return store.get('para.' + sp.device) === '1';
  if (!('caches' in window)) return false;
  const keys = await (await caches.open('transformers-cache')).keys();
  return Object.entries(sp.dtype).every(([file, d]) => keys.some((k) =>
    k.url.includes('/' + sp.repo + '/') && k.url.endsWith('/' + file + SUFFIX[d] + '.onnx')));
}

async function deleteVariant(m, sp) {
  if (currentModel === m.id && runCfg.mode === sp.mode && worker) dropWorker('changement de modèle');
  if (sp.para) {
    store.del('para.wasm'); store.del('para.webgpu');
    for (const d of (indexedDB.databases ? await indexedDB.databases() : [])) if (/parakeet/i.test(d.name)) indexedDB.deleteDatabase(d.name);
  }
  if ('caches' in window) {
    const c = await caches.open('transformers-cache');
    for (const k of await c.keys()) if (k.url.includes('/' + sp.repo + '/')) await c.delete(k);
  }
  clearFailed(m.id, sp.mode === 'gpu' && !m.gpuOnly);     // un nouvel essai est permis après un nouveau téléchargement
  if (store.get('model') === m.id && spec(m).repo === sp.repo) store.del('model');
}

// Vieux fichiers du modèle lingala (retiré) : libère la place
async function purgeOld() {
  try { if ('caches' in window) await caches.delete('asr-models'); } catch (e) {}
}

function updateNotice() {
  const n = $('modelNotice'), go = $('btnNoticeGo');
  go.hidden = false;
  if (modelState === 'ready') { n.hidden = true; return; }
  n.hidden = false;
  if (modelState === 'loading') { $('modelNoticeText').textContent = 'Chargement du modèle de transcription…'; go.hidden = true; return; }
  $('modelNoticeText').textContent = noticeCached
    ? 'Modèle de transcription non chargé. Les enregistrements attendent.'
    : 'Aucun modèle de transcription sur ce téléphone. Vos enregistrements sont gardés et seront transcrits dès qu\'un modèle sera prêt.';
  go.textContent = noticeCached ? 'Charger' : 'Réglages';
}
let noticeCached = false;

async function refreshModelButton() {
  const m = modelInfo($('modelSelect').value), sp = spec(m);
  const sp_text = speedText(m.id, sp.mode);
  $('modelDesc').textContent = m.desc
    + (sp.mode === 'gpu' && !m.gpuOnly ? ' Mode carte graphique (expérimental).' : '')
    + (sp_text ? ` Vitesse mesurée ici — ${sp_text}.` : '');
  const cached = await isCached(sp).catch(() => false);
  noticeCached = cached;
  if (modelState === 'none') {
    $('btnModel').disabled = false;
    $('btnModel').textContent = cached ? 'Charger le modèle (déjà sur le téléphone)' : `Télécharger le modèle (${sp.taille})`;
  }
  updateNotice();
  return cached;
}

function dropWorker(message) {
  if (worker) worker.terminate();
  worker = null;
  modelState = 'none';
  currentModel = null;
  setGuard(null);
  waiting.forEach((p) => p.reject(new Error(message)));
  waiting.clear();
}

// Erreurs de réseau (à distinguer des erreurs du moteur de calcul)
const NETWORK = /failed to fetch|fetch failed|networkerror|network error|load failed|could not locate file|timed? ?out|offline|dynamically imported module|réseau/i;

async function loadModel() {
  if (!window.isSecureContext) {
    $('modelStatus').textContent = 'Ouvrez l\'application en https:// (pas depuis un fichier).';
    return;
  }
  dropWorker('changement de modèle');
  modelState = 'loading';
  $('btnModel').disabled = true;
  $('modelBar').hidden = false;
  $('modelFill').style.width = '0';
  $('modelStatus').textContent = 'Préparation…';
  updateNotice();
  // Demande au navigateur de ne pas effacer le modèle quand la mémoire manque
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  // Attend le service worker pour que le moteur soit aussi gardé hors ligne
  if (navigator.serviceWorker && !navigator.serviceWorker.controller) {
    await new Promise((r) => {
      navigator.serviceWorker.addEventListener('controllerchange', r, { once: true });
      setTimeout(r, 3000);
    });
  }
  import(BUNNY).catch(() => {});      // gardé par le service worker pour le hors ligne
  const model = $('modelSelect').value, info = modelInfo(model), sp = spec(info);
  const threads = sp.mode === 'cpu' ? threadsWanted() : 1;
  runCfg = { mode: sp.mode, mt: threads > 1 };
  const wasCached = await isCached(sp).catch(() => false);
  dlStart = performance.now();
  setGuard('load', model);
  suivre(wasCached ? 'modele_charge' : 'modele_telecharge', { modele: info.nom, mode: sp.mode });
  const fail = (message, force) => {
    dropWorker(message);
    $('modelBar').hidden = true;
    const net = NETWORK.test(message), mem = /memory|mémoire|alloc|out of/i.test(message);
    const gpuMode = sp.mode === 'gpu' && !info.gpuOnly;
    const short = String(message).replace(/\s+/g, ' ').slice(0, 150);
    suivre('modele_echec', { modele: info.nom, mode: sp.mode, raison: net ? 'reseau' : String(message).slice(0, 40) });
    if (net) {
      $('modelStatus').textContent = `Échec du téléchargement : ${short}. Vérifiez la connexion puis réessayez.`;
    } else if (gpuMode) {
      markGpuFailed(model);
      buildModelSelect(model);
      toast(`Le mode carte graphique a échoué pour « ${info.nom} ». Retour au mode normal.`, 8000);
      $('modelStatus').textContent = `Le mode carte graphique n'a pas démarré (${short}). Retour au mode normal.`;
    } else {
      markFailed(model);
      buildModelSelect(recommended());
      if (force || mem) toast(`Le modèle « ${info.nom} » est trop lourd pour ce téléphone. Essayez un modèle plus léger.`, 8000);
      $('modelStatus').textContent = mem
        ? 'Mémoire insuffisante pour ce modèle. Essayez un modèle plus léger.'
        : `Le moteur n'a pas pu démarrer ce modèle (${short}). Ce n'est pas un problème de connexion : choisissez un autre modèle.`;
    }
    // Retour au mode normal : on recharge tout de suite si ce mode est déjà sur le téléphone
    refreshModelButton().then((cached) => { if (!net && gpuMode && cached) loadModel(); });
  };
  worker = new Worker('worker.js');
  worker.onerror = (e) => fail(e.message || 'mémoire insuffisante (essayez un modèle plus léger)', !e.message);
  worker.onmessage = ({ data }) => {
    if (data.type === 'progress') {
      $('modelFill').style.width = `${(100 * data.loaded) / data.total}%`;
      $('modelStatus').textContent = `Chargement : ${(data.loaded / 1e6).toFixed(0)} / ${(data.total / 1e6).toFixed(0)} Mo`;
    } else if (data.type === 'ready') {
      modelState = 'ready';
      currentModel = model;
      currentThreads = data.threads || 1;
      runCfg = { mode: sp.mode, mt: currentThreads > 1 };
      setGuard(null);
      $('modelBar').hidden = true;
      $('btnModel').textContent = 'Modèle prêt';
      $('modelStatus').textContent = 'Modèle prêt. La transcription fonctionne hors ligne.'
        + (sp.mode === 'gpu' ? ' Mode carte graphique.' : currentThreads > 1 ? ` ${currentThreads} cœurs utilisés.` : '')
        + (data.vad ? '' : ' Détection de voix indisponible.');
      store.set('model', model);
      if (sp.para) store.set('para.' + sp.device, '1');
      suivre('modele_pret', { modele: info.nom, mode: sp.mode, coeurs: currentThreads, secondes: (performance.now() - dlStart) / 1000, deja: wasCached ? 1 : 0 });
      updateNotice();
      renderModelList();
      renderMt();
      pump();
    } else if (data.type === 'loaderror') {
      fail(data.message);
    } else {
      const p = waiting.get(data.id);
      if (!p) return;
      waiting.delete(data.id);
      if (data.type === 'result') p.resolve(data.text); else p.reject(new Error(data.message));
    }
  };
  worker.postMessage({ type: 'load', engine: sp.para ? 'parakeet' : 'whisper', model: sp.repo, device: sp.device, dtype: sp.dtype, threads });
}

const transcribe = (audio) => new Promise((resolve, reject) => {
  const id = ++nextId;
  waiting.set(id, { resolve, reject });
  worker.postMessage({ type: 'run', id, audio, language: $('langSelect').value, vad: $('vad').checked }, [audio.buffer]);
});

/* ---------- Préparation de l'audio ---------- */
async function decodeAudio(blob) {
  const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const buffer = await new Ctx(1, 1, SR).decodeAudioData(await blob.arrayBuffer());
  const out = buffer.getChannelData(0);   // on mélange sur place pour économiser la mémoire
  if (buffer.numberOfChannels > 1) {
    const right = buffer.getChannelData(1);
    for (let i = 0; i < out.length; i++) out[i] = (out[i] + right[i]) / 2;
  }
  return out;
}

// Passe-haut 80 Hz : retire les vibrations et bruits sourds
function highPass(audio, cutoff = 80) {
  const w = (2 * Math.PI * cutoff) / SR, cos = Math.cos(w), alpha = Math.sin(w) / (2 * Math.SQRT1_2);
  const a0 = 1 + alpha, b0 = (1 + cos) / 2 / a0, b1 = -(1 + cos) / a0, a1 = (-2 * cos) / a0, a2 = (1 - alpha) / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < audio.length; i++) {
    const x = audio[i], y = b0 * x + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    audio[i] = y;
  }
}

// Filtre, ignore le silence et remonte les voix lointaines
function prepare(audio) {
  highPass(audio);
  let sum = 0;
  const levels = new Uint32Array(1001);
  for (let i = 0; i < audio.length; i++) {
    sum += audio[i] * audio[i];
    levels[Math.min(1000, Math.floor(Math.abs(audio[i]) * 1000))]++;
  }
  if (audio.length < SR / 2 || Math.sqrt(sum / audio.length) < 0.002) return false;
  // niveau atteint par 99,9 % du son : un choc isolé ne bloque pas l'amplification
  let top = 1000, above = 0;
  while (top > 0 && above + levels[top] <= audio.length * 0.001) above += levels[top--];
  const gain = Math.min(15, 0.9 / ((top + 1) / 1000));
  if (gain > 1) for (let i = 0; i < audio.length; i++) audio[i] = Math.max(-1, Math.min(1, audio[i] * gain));
  return true;
}

// Phrases que Whisper invente souvent sur du bruit
const GHOSTS = /(sous-titr|amara\.org|merci d'avoir regardé|abonnez-vous)[^.!?\n]*[.!?]?/gi;

/* ---------- File de transcription ---------- */
let again = false;
let qPaused = store.get('qPaused') === '1';
async function updateQueueInfo() {
  const n = await tx('queue', 'readonly', (s) => s.count());
  const sd = modelState === 'ready' && currentModel ? speedStore()[speedKey(currentModel, runCfg.mode, currentThreads)] : null;
  const rate = sd && sd.a >= 10 ? ` (1 min d'audio ≈ ${fmtDur((sd.c / sd.a) * 60)})` : '';
  const text = qPaused ? `En pause : ${n} passage(s) en attente.` : modelState === 'ready'
    ? `Transcription : ${n} passage(s) restant(s)…${rate}`
    : `${n} passage(s) en attente : chargez un modèle dans Réglages.`;
  ['queueInfo', 'queueInfo2'].forEach((id) => { $(id).hidden = !n; $(id).textContent = text; });
  $('btnClearQueue').hidden = $('btnQueuePause').hidden = !n;
  $('btnQueuePause').textContent = qPaused ? 'Reprendre' : 'Mettre en pause';
}

async function pump() {
  if (busy) { again = true; return; }
  if (modelState !== 'ready') return updateQueueInfo();
  busy = true;
  keepAwake();
  try {
    while (!qPaused && modelState === 'ready' && !(recording && !$('live').checked)) {
      const [item] = await tx('queue', 'readonly', (s) => s.getAll(null, 1));
      if (!item) break;
      await updateQueueInfo();
      if (item.marker) {
        appendText(`— ${item.marker} —`);
      } else {
        let audio = null;
        try {
          audio = item.pcm ? Float32Array.from(item.pcm, (v) => v / 32767) : await decodeAudio(item.blob);
        } catch (e) { appendText('[passage audio illisible]'); }
        if (audio && prepare(audio)) {
          const seconds = audio.length / SR, t0 = performance.now();
          setGuard('run', currentModel);
          const text = await transcribe(audio);
          setGuard(null);
          const dt = (performance.now() - t0) / 1000;
          stat.audio += seconds;
          stat.calcul += dt;
          recordSpeed(currentModel, runCfg.mode, currentThreads, seconds, dt);
          // Annulé pendant le calcul : on n'écrit rien
          if (!(await tx('queue', 'readonly', (s) => s.count(item.qid)))) continue;
          appendText(text.replace(GHOSTS, '').trim());
        }
      }
      await save();
      await tx('queue', 'readwrite', (s) => s.delete(item.qid));
    }
    if (stat.audio > 0 && !(await tx('queue', 'readonly', (s) => s.count()))) {
      const info = modelInfo(currentModel);
      suivre('transcription_fin', { modele: info ? info.nom : '?', mode: runCfg.mode + (currentThreads > 1 ? '+mt' : ''), audio_s: stat.audio, calcul_s: stat.calcul });
      stat = { audio: 0, calcul: 0 };
    }
  } catch (e) {
    setGuard(null);
    if (e.message !== 'changement de modèle') {
      const cur = modelInfo(currentModel), gpuRun = cur && !cur.gpuOnly && runCfg.mode === 'gpu';
      say(`Transcription interrompue : ${e.message}. Rechargez le modèle pour reprendre.`);
      if (gpuRun) {
        markGpuFailed(cur.id);
        buildModelSelect(cur.id);
        toast('Le mode carte graphique a échoué : retour au mode normal. Rechargez le modèle dans Réglages.', 8000);
      } else {
        toast('Transcription interrompue. Rechargez le modèle dans Réglages.');
      }
      dropWorker(e.message);
      refreshModelButton();
    }
  } finally {
    busy = false;
    keepAwake();
    await updateQueueInfo();
    if (again) { again = false; pump(); }
  }
}

const enqueue = async (items) => {
  await tx('queue', 'readwrite', (s) => { items.forEach((i) => s.add(i)); });
  await updateQueueInfo();
  pump();
};

/* ---------- Import : découpe aux moments calmes pour ne pas couper les mots ---------- */
function quietestPoint(audio, from, to, win = SR / 5) {
  let best = to, min = Infinity;
  for (let i = from; i + win <= to; i += win) {
    let e = 0;
    for (let j = i; j < i + win; j++) e += audio[j] * audio[j];
    if (e < min) { min = e; best = i + win / 2; }
  }
  return best;
}

/* Longs fichiers (4 h) : décodage au fil de l'eau, moins d'une minute de son en mémoire à la fois */
const BUNNY = 'https://cdn.jsdelivr.net/npm/mediabunny@1.24.0/+esm';

async function to16k(samples, rate) {
  const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new Ctx(1, Math.max(1, Math.round((samples.length * SR) / rate)), SR);
  const buffer = ctx.createBuffer(1, samples.length, rate);
  buffer.copyToChannel(samples, 0);
  const src = ctx.createBufferSource();
  src.buffer = buffer; src.connect(ctx.destination); src.start();
  const out = (await ctx.startRendering()).getChannelData(0);
  return Int16Array.from(out, (v) => Math.max(-1, Math.min(1, v)) * 32767);
}

async function streamFile(blob, name, recId, state) {
  const { Input, ALL_FORMATS, BlobSource, AudioBufferSink } = await import(BUNNY);
  const track = await new Input({ source: new BlobSource(blob), formats: ALL_FORMATS }).getPrimaryAudioTrack();
  if (!track || !(await track.canDecode())) throw new Error('format');
  let acc, rate = 0, len = 0, seconds = 0;
  const emit = async (end) => {
    const pcm = await to16k(acc.slice(0, end), rate);
    acc.copyWithin(0, end, len); len -= end;
    if (!state.n) await enqueue([{ marker: name, recId }]);
    await enqueue([{ recId, pcm }]);
    state.n++; seconds += end / rate;
    say(`${name} : ${Math.round(seconds / 60)} min lues…`);
  };
  for await (const { buffer } of new AudioBufferSink(track).buffers()) {
    if (!rate) { rate = buffer.sampleRate; acc = new Float32Array(rate * 40); }
    const left = buffer.getChannelData(0);
    const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
    for (let i = 0; i < left.length;) {
      const n = Math.min(left.length - i, acc.length - len);
      for (let j = 0; j < n; j++) acc[len + j] = (left[i + j] + right[i + j]) / 2;
      len += n; i += n;
      while (len >= 30 * rate) await emit(quietestPoint(acc, 20 * rate, 29 * rate, Math.floor(rate / 5)));
    }
  }
  if (len) await emit(len);
  if (!state.n) throw new Error('vide');
  say(`${name} : ${Math.ceil(seconds / 60)} min d'audio à transcrire.`);
  suivre('import_audio', { minutes: seconds / 60 });
}

async function transcribeFile(blob, name, recId = null) {
  say('Lecture du fichier audio…');
  const state = { n: 0 };
  try {
    await streamFile(blob, name, recId, state);
  } catch (e) {
    if (state.n) say(`Lecture interrompue après ${state.n} passages : ${e.message}`);
    else await transcribeWhole(blob, name, recId);    // ancienne méthode, pour les fichiers courts
  }
}

async function transcribeWhole(blob, name, recId = null) {
  say('Lecture du fichier audio…');
  try {
    const audio = await decodeAudio(blob);
    const items = [{ marker: name, recId }];
    for (let i = 0; i < audio.length;) {
      const end = audio.length - i > 29 * SR ? quietestPoint(audio, i + 20 * SR, i + 29 * SR) : audio.length;
      items.push({ recId, pcm: Int16Array.from(audio.subarray(i, end), (v) => Math.max(-1, Math.min(1, v)) * 32767) });
      i = end;
    }
    say(`${name} : environ ${Math.ceil(audio.length / SR / 60)} min d'audio à transcrire.`);
    suivre('import_audio', { minutes: audio.length / SR / 60 });
    await enqueue(items);
  } catch (e) {
    suivre('erreur', { code: 'audio_illisible' });
    say('Impossible de lire ce fichier (format non pris en charge ou trop long : coupez-le en parties).');
  }
}
$('fileInput').onchange = (e) => {
  const f = e.target.files[0];
  if (f) transcribeFile(f, f.name);
  e.target.value = '';
};

/* ---------- Enregistrement ---------- */
const APPLE = /iPad|iPhone|iPod/.test(navigator.userAgent);
const MIME = (APPLE ? ['audio/mp4', 'audio/webm'] : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'])
  .find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
const OPTIONS = { audioBitsPerSecond: 32000, ...(MIME && { mimeType: MIME }) };   // ≈ 15 Mo par heure

let stream, fullRec, segRec, rec, audioCtx, analyser, ticker;
let stopping = false, full = false, chunkN = 0, elapsed = 0, segTime = 0, last = 0, average = 0, writes = [], enqueued = [];
const fmt = (ms) => new Date(ms).toISOString().slice(11, 19);

function setRecUI(on) {
  document.body.classList.toggle('is-rec', on);
  $('recDot').hidden = !on;
}

// Petits fichiers autonomes de 18 à 29 s : le texte apparaît pendant le cours
function startSegment() {
  const parts = [];
  const r = new MediaRecorder(stream, OPTIONS);
  const recId = rec.id;
  r.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
  r.done = new Promise((resolve) => {
    r.onstop = () => {
      if (parts.length) enqueued.push(enqueue([{ recId, blob: new Blob(parts, { type: r.mimeType }) }]));
      resolve();
    };
  });
  r.start();
  segRec = r;
  segTime = 0;
}

function tick() {
  const now = performance.now(), dt = now - last;
  last = now;
  if (fullRec.state !== 'recording') return;
  elapsed += dt;
  segTime += dt;
  const data = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(data);
  const rms = Math.sqrt(data.reduce((a, v) => a + v * v, 0) / data.length);
  average = average * 0.97 + rms * 0.03;
  $('level').style.width = `${Math.min(100, rms * 500)}%`;
  $('timer').textContent = fmt(elapsed);
  if (full) say('Stockage plein : arrêtez et exportez.');
  else if (elapsed > 8000 && average < 0.006) say('Son très faible : rapprochez le téléphone du baffle.');
  else say(IOS && !wakeLock
    ? 'Enregistrement en cours. L\'écran peut s\'éteindre : réglez Verrouillage auto sur « Jamais » (Réglages, Luminosité et affichage).'
    : 'Enregistrement en cours. Gardez l\'écran allumé et l\'application ouverte.');
  if (segTime > 29000 || (segTime > 18000 && rms < Math.max(0.004, average * 0.5))) {
    const old = segRec;
    startSegment();
    old.stop();
  }
}

async function start() {
  $('btnStart').disabled = true;
  try {
    if (!window.MediaRecorder) throw new Error('NotSupported');
    stream = await navigator.mediaDevices.getUserMedia({
      // Les filtres d'appel téléphonique effacent les voix lointaines : on les coupe
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true, channelCount: 1 },
    });
    rec = { id: Date.now(), title: $('courseTitle').value.trim() || 'Cours', subject: $('courseSubject').value.trim(), mime: MIME, duration: 0, size: 0 };
    await tx('recordings', 'readwrite', (s) => s.put(rec));
    full = false; chunkN = 0; elapsed = 0; average = 0.02; writes = []; enqueued = [];
    await enqueue([{ recId: rec.id, marker: `${rec.title}, ${new Date(rec.id).toLocaleString('fr-FR')}` }]);

    // Enregistrement complet, sauvegardé toutes les 5 s
    const current = rec;
    fullRec = new MediaRecorder(stream, OPTIONS);
    fullRec.ondataavailable = (e) => {
      if (!e.data.size) return;
      current.mime = fullRec.mimeType || current.mime;
      current.size += e.data.size;
      current.duration = elapsed;
      writes.push(tx('chunks', 'readwrite', (s) => s.put({ recId: current.id, n: chunkN++, blob: e.data }))
        .then(() => tx('recordings', 'readwrite', (s) => s.put(current)))
        .catch(() => { full = true; }));
    };
    fullRec.done = new Promise((r) => { fullRec.onstop = r; });
    fullRec.start(5000);
    startSegment();

    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    await audioCtx.resume();
    analyser = audioCtx.createAnalyser();
    audioCtx.createMediaStreamSource(stream).connect(analyser);

    recording = true;
    setRecUI(true);
    keepAwake();
    last = performance.now();
    ticker = setInterval(tick, 200);
    stream.getAudioTracks()[0].onended = () => { if (recording) stop(); };
    $('btnPause').disabled = $('btnStop').disabled = false;
    say('Enregistrement en cours.');
    suivre('enreg_debut', { modele_pret: modelState === 'ready' ? 1 : 0 });
  } catch (err) {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    $('btnStart').disabled = false;
    suivre('erreur', { code: 'micro_' + (err.name || 'inconnu') });
    say(err.name === 'NotAllowedError' ? 'Micro refusé : autorisez-le dans les réglages du navigateur.'
      : `Impossible d'enregistrer (${err.name || err.message}).`);
  }
}

function pause() {
  const resume = fullRec.state === 'paused';
  [fullRec, segRec].forEach((r) => (resume ? r.resume() : r.pause()));
  $('pauseLabel').textContent = resume ? 'Pause' : 'Reprendre';
  if (!resume) say('En pause.');
}

async function stop() {
  if (stopping) return;
  stopping = true;
  clearInterval(ticker);
  $('btnPause').disabled = $('btnStop').disabled = true;
  $('pauseLabel').textContent = 'Pause';
  if (segRec.state !== 'inactive') segRec.stop();
  if (fullRec.state !== 'inactive') fullRec.stop();
  await Promise.all([fullRec.done, segRec.done]);
  await Promise.all([...writes, ...enqueued]);
  stream.getTracks().forEach((t) => t.stop());
  audioCtx.close();
  recording = stopping = false;
  setRecUI(false);
  rec.duration = elapsed;
  await tx('recordings', 'readwrite', (s) => s.put(rec));
  suivre('enreg_fin', { minutes: elapsed / 60000 });
  $('btnStart').disabled = false;
  $('level').style.width = '0';
  say('Cours enregistré. Exportez l\'audio ou attendez la fin de la transcription.');
  keepAwake();
  renderList();
  pump();
}

/* ---------- Fichiers : export et partage ---------- */
const safeName = (s) => s.replace(/[^\p{L}\p{N} _-]/gu, ' ').replace(/\s+/g, ' ').trim() || 'cours';
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
/* ---------- Liste des enregistrements ---------- */
async function recordingBlob(r) {
  const chunks = await tx('chunks', 'readonly', (s) => s.getAll(chunksOf(r.id)));
  return new Blob(chunks.map((c) => c.blob), { type: r.mime || 'audio/webm' });
}
async function renderList() {
  const all = (await tx('recordings', 'readonly', (s) => s.getAll())).reverse();
  const list = $('recList');
  list.textContent = '';
  if (!all.length) {
    const p = document.createElement('p');
    p.className = 'small';
    p.style.padding = '6px 10px';
    p.textContent = 'Aucun enregistrement.';
    list.append(p);
  }
  for (const r of all) {
    const div = document.createElement('div');
    div.className = 'rec rec-row';
    const b = document.createElement('b');
    b.textContent = r.title;
    const meta = document.createElement('span');
    meta.textContent = `${r.subject ? r.subject + ' · ' : ''}${new Date(r.id).toLocaleDateString('fr-FR')} · ${fmt(r.duration)} · ${(r.size / 1e6).toFixed(1)} Mo`;
    div.append(b, meta);
    const row = document.createElement('div');
    row.className = 'row';
    const add = (label, action, cls = '') => {
      const btn = document.createElement('button');
      btn.className = 'btn sm ' + cls;
      btn.textContent = label;
      btn.onclick = action;
      row.append(btn);
    };
    const ext = /mp4/.test(r.mime) ? 'm4a' : /ogg/.test(r.mime) ? 'ogg' : 'webm';
    const name = `${safeName(r.title)} ${new Date(r.id).toISOString().slice(0, 10)}.${ext}`;
    add('Écouter', async () => {
      const p = $('audioPlayer');
      URL.revokeObjectURL(p.src);
      p.src = URL.createObjectURL(await recordingBlob(r));
      p.hidden = false;
      p.onloadedmetadata = () => {
        if (p.duration !== Infinity) return p.play().catch(() => {});
        p.ontimeupdate = () => { p.ontimeupdate = null; p.currentTime = 0; p.play().catch(() => {}); };
        p.currentTime = 1e101;
      };
    });
    add('Exporter', async () => { suivre('export_audio'); download(await recordingBlob(r), name); });
    add('Transcrire', async () => transcribeFile(await recordingBlob(r), r.title, r.id));
    add('Supprimer', async () => {
      if (recording && rec.id === r.id) return say('Arrêtez d\'abord l\'enregistrement.');
      if (!(await confirmer('Supprimer cet audio ?', `« ${r.title} » sera effacé définitivement.`, 'Supprimer', true))) return;
      await tx('chunks', 'readwrite', (s) => s.delete(chunksOf(r.id)));
      await tx('recordings', 'readwrite', (s) => s.delete(r.id));
      const queued = await tx('queue', 'readonly', (s) => s.getAll());
      await tx('queue', 'readwrite', (s) => { queued.filter((q) => q.recId === r.id).forEach((q) => s.delete(q.qid)); });
      renderList();
      updateQueueInfo();
    }, 'danger');
    div.append(row);
    list.append(div);
  }
}

/* ---------- Nettoyage des hésitations ---------- */
function cleanText(text) {
  return text
    // vraies hésitations
    .replace(/(^|[^\p{L}])(?:euh+|heu+|hum+|hmm+|bah)(?!\p{L}),?/giu, '$1')
    .replace(/,[ \t]*(?:bon|voilà|enfin bref|hein)[ \t]*(?=[.!?…])/giu, '')
    // « bon », « voilà »… seulement quand ils sont isolés par la ponctuation
    // (« un bon contrat » reste intact)
    .replace(/(^|[.,;!?…][ \t]*)(?:bon|bon ben|voilà|donc voilà|enfin bref|hein)[ \t]*[,.]/gimu, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([,.])/g, '$1')
    .replace(/,\s*([,.])/g, '$1')
    .replace(/^[ \t]+|[ \t]+$/gm, '')
    .replace(/(^|[.!?…][ \t]+)(\p{Ll})/gmu, (m, a, b) => a + b.toUpperCase());
}

/* ---------- Résumé hors ligne ---------- */
const STOP = new Set(('les des une est sont était ont avec pour dans sur sous par qui que quoi dont où mais donc car '
  + 'comme plus moins très bien aussi alors ainsi cette ces son ses leur leurs nous vous ils elles elle lui '
  + 'aux pas tout tous toute toutes être avoir fait faire peut peuvent quand parce entre après avant chez '
  + 'voilà bon euh cela ceci celui celle ceux notre votre même encore déjà deux dire dit soit sans vers '
  + 'the and that this with for are was have from you not can will which '
  + 'oyo mpe nde kaka yango bango biso bino wana mpo soki kasi kwa hii hiyo kama lakini').split(' '));
const CUES = /défini|on appelle|c'est-à-dire|à retenir|retenez|important|essentiel|examen|interrogation|en conclusion|en résumé|principe|théorème|article \d+|par conséquent/i;
const KEY = /on appelle|se définit|est défini|définition|à retenir|retenez|examen|interrogation/i;

function summarize(text, ratio) {
  const list = text.replace(/([.!?…])[ \t]+/g, '$1\n').split('\n')
    .map((s) => s.trim())
    .filter((s) => s && !/^(—.*—|\[.*\])$/.test(s))
    .flatMap((s) => {                              // texte sans ponctuation
      const w = s.split(/\s+/);
      if (w.length <= 60) return [s];
      const out = [];
      for (let i = 0; i < w.length; i += 30) out.push(w.slice(i, i + 30).join(' '));
      return out;
    });
  if (list.length < 8) return null;

  const tokens = list.map((s) => new Set((s.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []).filter((w) => !STOP.has(w))));
  const freq = new Map();
  tokens.forEach((t) => t.forEach((w) => freq.set(w, (freq.get(w) || 0) + 1)));
  const score = tokens.map((t, i) => {
    if (t.size < 4) return 0;
    let s = 0;
    t.forEach((w) => { s += Math.log(freq.get(w)); });
    return (s / Math.sqrt(t.size)) * (CUES.test(list[i]) ? 1.5 : 1);
  });

  // On choisit dans chaque partie du cours pour couvrir tout le contenu
  const total = Math.min(500, Math.max(5, Math.round(list.length * ratio)));
  const parts = Math.min(20, Math.max(1, Math.round(list.length / 100)));
  const picked = [];
  const similar = (a, b) => {
    let common = 0;
    tokens[a].forEach((w) => { if (tokens[b].has(w)) common++; });
    return common / (tokens[a].size + tokens[b].size - common) > 0.6;
  };
  const sections = [];
  for (let p = 0; p < parts; p++) {
    const from = Math.floor((p * list.length) / parts), to = Math.floor(((p + 1) * list.length) / parts);
    const order = [];
    for (let i = from; i < to; i++) if (score[i] > 0) order.push(i);
    order.sort((a, b) => score[b] - score[a]);
    const chosen = [];
    for (const i of order) {
      if (chosen.length >= Math.ceil(total / parts)) break;
      if (!picked.some((j) => similar(i, j))) { chosen.push(i); picked.push(i); }
    }
    if (chosen.length) sections.push(chosen.sort((a, b) => a - b));
  }

  const keywords = [...freq].sort((a, b) => b[1] - a[1]).slice(0, 12).map((x) => x[0]);
  const key = picked.filter((i) => KEY.test(list[i])).sort((a, b) => a - b).slice(0, 30);
  let out = `RÉSUMÉ (${picked.length} phrases sur ${list.length})\n\nMots-clés : ${keywords.join(', ')}\n`;
  if (key.length) out += `\nÀ RETENIR\n${key.map((i) => '• ' + list[i]).join('\n')}\n`;
  sections.forEach((s, n) => {
    out += `\n${sections.length > 1 ? `PARTIE ${n + 1}` : 'POINTS PRINCIPAUX'}\n${s.map((i) => '• ' + list[i]).join('\n')}\n`;
  });
  return out;
}

/* ---------- Cours .medscroll : bibliothèque, lecteur, création ---------- */
const HEXC = /^#[0-9a-f]{6}$/i;
async function saveCourse(course, bytes) {
  const existing = await tx('courses', 'readonly', (s) => s.get(course.id));
  await tx('courses', 'readwrite', (s) => s.put({
    id: course.id, titre: course.titre, matiere: course.matiere, date: course.date, duree: course.duree,
    accent: course.theme.accent, icone: course.theme.icone, size: bytes.length, bytes, addedAt: Date.now(),
  }));
  return !!existing;
}

async function importCourseFiles(files) {
  let added = 0, updated = 0, bad = 0, why = '';
  for (const f of files) {
    try {
      if (f.size > 8 * 1024 * 1024) throw new MedScroll.MedError('trop_gros', 'Fichier trop volumineux (8 Mo maximum).');
      const course = await MedScroll.decode(new Uint8Array(await f.arrayBuffer()));
      const bytes = await MedScroll.encode(course);          // on garde la version nettoyée
      if (await saveCourse(course, bytes)) updated++; else added++;
    } catch (e) {
      bad++;
      why = e.message || 'fichier illisible';
      suivre('erreur', { code: 'import_' + (e.code || 'autre') });
    }
  }
  if (added + updated) suivre('cours_importe', { nb: added + updated });
  const parts = [];
  if (added) parts.push(`${added} cours ajouté${added > 1 ? 's' : ''}`);
  if (updated) parts.push(`${updated} mis à jour`);
  if (bad) parts.push(`${bad} fichier${bad > 1 ? 's' : ''} refusé${bad > 1 ? 's' : ''} : ${why}`);
  toast(parts.join(' · ') || 'Aucun fichier.', 6000);
  renderCourses();
}

async function renderCourses() {
  const all = (await tx('courses', 'readonly', (s) => s.getAll())).sort((a, b) => b.addedAt - a.addedAt);
  const list = $('courseList');
  list.textContent = '';
  if (!all.length) {
    const d = document.createElement('div');
    d.className = 'empty';
    d.innerHTML = '<svg class="ic"><use href="#i-book"/></svg>';
    const p = document.createElement('p');
    p.textContent = 'Aucun cours pour le moment. Importez un fichier .medscroll reçu d\'un camarade, ou créez-en un depuis l\'onglet Texte.';
    d.append(p);
    list.append(d);
    return;
  }
  for (const c of all) {
    const row = document.createElement('div');
    row.className = 'course';
    const open = document.createElement('button');
    open.className = 'open';
    const bar = document.createElement('span');
    bar.className = 'bar-c';
    bar.style.background = HEXC.test(c.accent) ? c.accent : '#4cc38a';
    const t = document.createElement('span');
    t.className = 't';
    const b = document.createElement('b');
    b.textContent = (c.icone ? c.icone + ' ' : '') + c.titre;
    const meta = document.createElement('span');
    meta.textContent = [c.matiere, c.date, `${Math.max(1, Math.round(c.size / 1024))} Ko`].filter(Boolean).join(' · ');
    t.append(b, meta);
    open.append(bar, t);
    open.onclick = () => openCourse(c.id);
    const del = document.createElement('button');
    del.className = 'del';
    del.setAttribute('aria-label', `Supprimer ${c.titre}`);
    del.innerHTML = '<svg class="ic"><use href="#i-trash"/></svg>';
    del.onclick = async () => {
      if (!(await confirmer('Supprimer ce cours ?', `« ${c.titre} » sera retiré de cet appareil. Vous pourrez le réimporter si vous gardez le fichier.`, 'Supprimer', true))) return;
      await tx('courses', 'readwrite', (s) => s.delete(c.id));
      suivre('cours_supprime');
      renderCourses();
    };
    row.append(open, del);
    list.append(row);
  }
}

let readerOpen = false, readerRec = null;
async function openCourse(id) {
  const rec = await tx('courses', 'readonly', (s) => s.get(id));
  if (!rec) return;
  try {
    const course = await MedScroll.decode(rec.bytes);
    readerRec = rec;
    const host = $('rdBody');
    MedScroll.render(course, host);
    ['--ms-fond', '--ms-texte', '--ms-trait'].forEach((k) => $('reader').style.setProperty(k, host.style.getPropertyValue(k)));
    $('rdTitle').textContent = course.titre;
    $('reader').hidden = false;
    $('rdScroll').scrollTop = 0;
    if (!readerOpen) history.pushState({ reader: 1 }, '');
    readerOpen = true;
    suivre('cours_ouvert');
  } catch (e) {
    suivre('erreur', { code: 'ouvrir_' + (e.code || 'autre') });
    toast('Ce cours est illisible. Supprimez-le, puis importez-le à nouveau.', 6000);
  }
}
function closeReader(fromPop) {
  if (!readerOpen) return;
  readerOpen = false;
  $('reader').hidden = true;
  $('rdBody').textContent = '';
  if (!fromPop && history.state && history.state.reader) history.back();
}
addEventListener('popstate', () => { if (readerOpen) closeReader(true); });
$('rdBack').onclick = () => closeReader(false);
$('rdShare').onclick = () => readerRec && shareCourse(readerRec);

// Le fichier garde son vrai nom : Chrome ne permet pas de le partager directement, on l'enregistre dans le téléphone
function shareCourse(rec) {
  const name = `${safeName(rec.titre)}.medscroll`;
  suivre('cours_partage');
  download(new File([rec.bytes], name, { type: 'application/octet-stream' }), name);
  toast(`« ${name} » est dans Téléchargements. Sur WhatsApp : trombone, puis Document.`, 8000);
}

// Résumé partagé comme cours .medscroll fait de points
async function shareSummary() {
  const points = $('summaryArea').value.split('\n').map((l) => l.trim())
    .filter((l) => l && !/^(à retenir|partie \d+|points principaux|mots-clés\s*:.*)$/i.test(l))
    .map((l) => l.replace(/^•\s*/, '').slice(0, 500));
  if (!points.length) return toast('Le résumé est vide.');
  try {
    const course = MedScroll.fromTranscript({
      titre: `${$('courseTitle').value.trim() || 'Cours'} (résumé)`, matiere: $('courseSubject').value.trim(),
      texte: points[0], theme: { accent: '#4cc38a', style: 'sobre' },
    });
    course.sections = [];
    for (let i = 0; i < points.length; i += 100) course.sections.push({ type: 'liste', items: points.slice(i, i + 100) });
    const bytes = await MedScroll.encode(course);
    await saveCourse(course, bytes);
    shareCourse({ titre: course.titre, bytes });
  } catch (e) { toast('Impossible de partager le résumé : ' + (e.message || 'erreur')); }
}
$('btnShareSum').onclick = shareSummary;

const PRESETS = [['#4cc38a', 'Vert'], ['#5aa9e6', 'Bleu'], ['#e0a93b', 'Ambre'], ['#e8735a', 'Corail'], ['#a78bfa', 'Violet']];
async function makeCourse() {
  const text = $('transcriptArea').value.trim();
  if (text.split(/\s+/).length < 20) return toast('Texte trop court pour créer un cours.');
  let accent = PRESETS[0][0];
  const body = document.createElement('div');
  const sw = document.createElement('div');
  sw.className = 'swatches';
  PRESETS.forEach(([hex, name]) => {
    const b = document.createElement('button');
    b.style.background = hex;
    b.setAttribute('aria-label', name);
    b.setAttribute('aria-pressed', String(hex === accent));
    b.onclick = () => { accent = hex; [...sw.children].forEach((x) => x.setAttribute('aria-pressed', String(x === b))); };
    sw.append(b);
  });
  const style = document.createElement('select');
  style.setAttribute('aria-label', 'Style');
  [['sobre', 'Style sobre'], ['carte', 'Style cartes'], ['magazine', 'Style magazine']].forEach(([v, l]) => {
    const o = document.createElement('option');
    o.value = v; o.textContent = l;
    style.append(o);
  });
  style.style.marginBottom = '14px';
  body.append(sw, style);
  const pick = await ask({
    titre: 'Créer le cours', texte: 'Choisis la couleur et le style. Ils seront enregistrés dans le fichier.', body,
    boutons: [{ id: 'ok', label: 'Créer le cours', pri: true }, { id: 'no', label: 'Annuler' }],
  });
  if (pick !== 'ok') return;
  try {
    const course = MedScroll.fromTranscript({
      titre: $('courseTitle').value.trim() || `Cours du ${new Date().toLocaleDateString('fr-FR')}`,
      matiere: $('courseSubject').value.trim(), texte: text, resume: $('summaryArea').value,
      langue: $('langSelect').selectedOptions[0].textContent.replace(/^Cours en /, '').replace(/ \(.*\)/, ''),
      theme: { accent, style: style.value },
    });
    const bytes = await MedScroll.encode(course);
    await saveCourse(course, bytes);
    suivre('cours_cree', { paragraphes: course.sections.length, ko: bytes.length / 1024 });
    const next = await ask({
      titre: 'Cours créé', texte: `« ${course.titre} » est dans l'onglet Cours (${Math.max(1, Math.round(bytes.length / 1024))} Ko).`,
      boutons: [{ id: 'open', label: 'Ouvrir', pri: true }, { id: 'share', label: 'Télécharger .medscroll' }, { id: 'no', label: 'Fermer' }],
    });
    if (next === 'open') { showTab('crs'); openCourse(course.id); }
    else if (next === 'share') shareCourse(await tx('courses', 'readonly', (s) => s.get(course.id)));
  } catch (e) {
    suivre('erreur', { code: 'creer_cours' });
    toast('Impossible de créer le cours : ' + (e.message || 'erreur'));
  }
}

// Fichier reçu par « Partager vers CoursNote » : le service worker l'a mis de côté
async function importInbox() {
  if (!/[?&]import=1/.test(location.search)) return;
  history.replaceState(null, '', location.pathname);
  showTab('crs', false);
  try {
    const c = await caches.open('inbox-medscroll');
    const files = [];
    for (const k of await c.keys()) {
      files.push(new File([await (await c.match(k)).blob()], 'recu.medscroll'));
      await c.delete(k);
    }
    if (files.length) await importCourseFiles(files);
  } catch (e) {}
}

/* ---------- Annonces : annonce.json, relu à chaque ouverture ---------- */
let currentAnnonce = null;
function cleanAnnonce(j) {
  if (!j || typeof j !== 'object' || typeof j.id !== 'string' || !j.id) return null;
  const s = (v, n) => (typeof v === 'string' ? v.slice(0, n).trim() : '');
  const messages = (Array.isArray(j.messages) ? j.messages : []).slice(0, 10).map((m) => {
    if (!m || typeof m !== 'object') return null;
    let lien = '';
    try { const u = new URL(s(m.lien, 500)); if (/^https?:$/.test(u.protocol)) lien = u.href; } catch (e) {}
    const titre = s(m.titre, 80), texte = s(m.texte, 600);
    return titre || texte ? { titre, texte, lien, bouton: s(m.bouton, 30) || 'Ouvrir' } : null;
  }).filter(Boolean);
  const expire = typeof j.expire === 'string' ? Date.parse(j.expire) : NaN;
  const delai = Number(j.delaiHeures);
  return { id: j.id.slice(0, 80), actif: j.actif === true, messages, expire: isNaN(expire) ? 0 : expire, delaiHeures: delai >= 0 && delai <= 720 ? delai : 12 };
}
const annonceState = () => { try { return JSON.parse(store.get('annonce.etat')); } catch (e) { return null; } };

function showAnnonce(msg, id) {
  $('anTitre').textContent = msg.titre;
  $('anTitre').hidden = !msg.titre;
  $('anTexte').textContent = msg.texte;
  const btn = $('anBtn');
  btn.hidden = !msg.lien;
  if (msg.lien) { btn.href = msg.lien; btn.textContent = msg.bouton; } else btn.removeAttribute('href');
  btn.onclick = () => {
    suivre('annonce_clic', { id });
    const st = annonceState();
    if (st && st.id === id) { st.done = true; store.set('annonce.etat', JSON.stringify(st)); }
    $('annonce').close();
  };
  $('anClose').onclick = () => { suivre('annonce_ferme', { id }); $('annonce').close(); };
  $('annonce').onclick = (e) => { if (e.target === $('annonce')) $('annonce').close(); };
  suivre('annonce_vue', { id });
  $('annonce').showModal();
}

async function loadAnnonce() {
  let data = null;
  try {
    const r = await fetch(`${CFG.ANNONCE_URL}?t=${Date.now()}`, { cache: 'no-store' });
    if (r.ok) { data = cleanAnnonce(await r.json()); if (data) store.set('annonce.cache', JSON.stringify(data)); }
  } catch (e) {}
  if (!data) { try { data = cleanAnnonce(JSON.parse(store.get('annonce.cache'))); } catch (e) {} }
  currentAnnonce = data;
  return data;
}
const annonceVisible = (d) => d && d.actif && d.messages.length && !(d.expire && Date.now() > d.expire);

// 1re ouverture : le premier message ; les suivantes (après le délai) : les rappels ; le dernier une seule fois
async function checkAnnonce() {
  const d = await loadAnnonce();
  if (!annonceVisible(d) || recording || readerOpen || $('sheet').open || $('annonce').open) return;
  let st = annonceState();
  if (!st || st.id !== d.id) st = { id: d.id, shown: 0, done: false, at: 0 };
  if (st.done) return;
  if (st.shown > 0 && Date.now() - st.at < d.delaiHeures * 3600000) return;
  const i = Math.min(st.shown, d.messages.length - 1);
  st.shown++;
  st.at = Date.now();
  if (i >= d.messages.length - 1) st.done = true;
  store.set('annonce.etat', JSON.stringify(st));
  showAnnonce(d.messages[i], d.id);
}
$('btnNews').onclick = async () => {
  const d = currentAnnonce || await loadAnnonce();
  if (!annonceVisible(d)) return toast('Aucune nouveauté pour le moment.');
  showAnnonce(d.messages[0], d.id);
};

/* ---------- Réglages ---------- */
const fmtMo = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} Go` : `${Math.max(1, Math.round(b / 1e6))} Mo`);
async function renderModelList() {
  const list = $('modelList');
  list.textContent = '';
  let n = 0;
  for (const m of MODELS) {
    for (const sp of variants(m)) {
      if (!(await isCached(sp).catch(() => false))) continue;
      n++;
      const two = !m.gpuOnly && !!m.gpu;
      const label = m.nom + (two ? (sp.mode === 'gpu' ? ' · carte graphique' : ' · processeur') : '');
      const line = document.createElement('div');
      line.className = 'line';
      const t = document.createElement('span');
      const b = document.createElement('b');
      b.textContent = label;
      const s1 = document.createElement('span');
      s1.style.display = 'block';
      s1.textContent = `${sp.taille}${currentModel === m.id && runCfg.mode === sp.mode ? ' · en cours d\'utilisation' : ''}`;
      t.append(b, s1);
      const sd = speedText(m.id, sp.mode);
      if (sd) {
        const s2 = document.createElement('span');
        s2.style.display = 'block';
        s2.textContent = sd;
        t.append(s2);
      }
      const del = document.createElement('button');
      del.className = 'btn sm danger';
      del.textContent = 'Supprimer';
      del.onclick = async () => {
        if (!(await confirmer(`Supprimer « ${label} » ?`, `Cela libère ${sp.taille}. Il faudra le télécharger de nouveau pour transcrire avec lui.`, 'Supprimer', true))) return;
        await deleteVariant(m, sp);
        suivre('modele_supprime', { modele: m.nom, mode: sp.mode });
        toast(`« ${label} » supprimé.`);
        buildModelSelect();
        await refreshModelButton();
        await renderModelList();
        renderStorage();
      };
      line.append(t, del);
      list.append(line);
    }
  }
  if (!n) {
    const p = document.createElement('p');
    p.className = 'small';
    p.style.padding = '6px 10px';
    p.textContent = 'Aucun modèle téléchargé.';
    list.append(p);
  }
}
async function renderStorage() {
  try {
    const { usage, quota } = await navigator.storage.estimate();
    $('storageInfo').textContent = `Espace utilisé par l'application : ${fmtMo(usage)} (sur ${fmtMo(quota)} disponibles).`;
  } catch (e) { $('storageInfo').textContent = ''; }
}
function renderDevice() {
  const box = $('deviceInfo');
  box.textContent = '';
  const mem = device.mem === undefined ? 'non communiquée par ce navigateur' : device.mem >= 8 ? '8 Go ou plus' : `${device.mem} Go`;
  const rows = [
    ['Mémoire', mem],
    ['Processeur', device.cores ? `${device.cores} cœurs` : 'inconnu'],
    ['WebGPU', device.gpu ? 'disponible' : 'non disponible'],
    ['Niveau retenu', `${LEVELS[device.level]}${device.mem === undefined ? ' (supposé)' : ''}`],
  ];
  rows.forEach(([k, v]) => {
    const d = document.createElement('div');
    d.style.cssText = 'display:flex;justify-content:space-between;gap:12px;padding:2px 0;font-size:15px';
    const a = document.createElement('span'), b = document.createElement('span');
    a.style.color = 'var(--mu)';
    a.textContent = k; b.textContent = v;
    d.append(a, b);
    box.append(d);
  });
  const hint = document.createElement('p');
  hint.className = 'small';
  hint.style.margin = '8px 0 0';
  hint.textContent = `Modèle conseillé : ${modelInfo(recommended()).nom}. Les modèles trop lourds pour ce niveau sont grisés.`
    + (device.level === 0 ? ' Sur un appareil de ce niveau, la transcription est lente et limitée : enregistrez seulement, puis transcrivez sur un ordinateur (modèle Turbo) et partagez le fichier .medscroll.' : '');
  box.append(hint);
}
// Texte d'état du multi-cœurs : toujours l'état réel, pas seulement le réglage
function renderMt() {
  $('mtSw').checked = mtWanted();
  let t;
  if (!mtWanted()) t = `Calcul sur plusieurs cœurs${device.cores ? ` (${device.cores} détectés)` : ''}. Gain non garanti : à essayer. Si l'application ne s'ouvre plus, ajoutez ?mt=0 à l'adresse.`;
  else if (!window.crossOriginIsolated) t = 'Allumé, mais pas encore actif : fermez puis rouvrez l\'application. Sur iPhone ou un vieux navigateur, il restera inactif.';
  else if (threadsWanted() < 2) t = 'Actif, mais cet appareil a trop peu de cœurs : un seul est utilisé.';
  else if (modelState === 'ready' && runCfg.mode === 'gpu') t = `Actif (${threadsWanted()} cœurs), sans effet en mode carte graphique.`;
  else t = `Actif : ${threadsWanted()} cœurs utilisés par les modèles en mode processeur.`;
  $('mtInfo').textContent = t;
}
function renderSettings() {
  refreshModelButton();      // texte du modèle choisi, avec la vitesse mesurée
  $('gpuRow').hidden = !device.gpu;
  $('gpuSw').checked = gpuWanted();
  renderMt();
  renderDevice();
  renderModelList();
  renderStorage();
  $('versionInfo').textContent = CFG.VERSION || '';
  $('btnInstallSet').hidden = INSTALLED;
  $('statsSw').checked = statsOn();
}

/* ---------- Boutons ---------- */
let beforeClean = '';
$('btnStart').onclick = start;
$('btnPause').onclick = pause;
$('btnStop').onclick = stop;
$('btnNoticeGo').onclick = () => { if (noticeCached) loadModel(); else showTab('set'); };
$('btnModel').onclick = async () => {
  if (modelState === 'ready') return;
  if (IOS && !INSTALLED && !(await isCached(spec(modelInfo($('modelSelect').value))).catch(() => false))
      && !(await confirmer('Vous êtes dans Safari',
        'Le modèle téléchargé ici ne sera pas disponible dans l\'application installée sur l\'écran d\'accueil.\n\n'
        + 'Installez d\'abord l\'application, puis téléchargez le modèle depuis son icône.', 'Télécharger quand même'))) return;
  loadModel();
};
// Revient au modèle conseillé quand on renonce
async function chooseModel() {
  const m = modelInfo($('modelSelect').value);
  if (pcOnly(m) && !(await confirmer('Modèle pour ordinateur',
    'Ce modèle est prévu pour un ordinateur. Sur un téléphone, l\'application risque de s\'arrêter. Continuer quand même ?', 'Continuer', true))) {
    buildModelSelect(recommended());
    return false;
  }
  return true;
}
$('modelSelect').onchange = async () => {
  if (!(await chooseModel())) { refreshModelButton(); return; }
  dropWorker('changement de modèle');
  $('modelBar').hidden = true;
  if (await refreshModelButton()) loadModel();
  else $('modelStatus').textContent = 'Ce modèle n\'est pas encore sur le téléphone.';
  updateQueueInfo();
};
$('gpuSw').onchange = () => {
  store.set('gpu', $('gpuSw').checked ? '1' : '0');
  if ($('gpuSw').checked) {
    // un nouvel essai est permis quand on rallume l'interrupteur
    store.del('gpu.failed');
    toast('Mode carte graphique : téléchargement plus lourd, retour automatique au mode normal en cas de problème.', 7000);
  }
  suivre('gpu_interrupteur', { actif: $('gpuSw').checked ? 1 : 0 });
  buildModelSelect();
  $('modelSelect').onchange();
};
$('mtSw').onchange = async () => {
  const on = $('mtSw').checked;
  store.set('mt', on ? '1' : '0');
  await pushMt(on);
  suivre('multicoeur_interrupteur', { actif: on ? 1 : 0 });
  renderMt();
  if (on === !!window.crossOriginIsolated) { dropWorker('changement de modèle'); $('modelSelect').onchange(); return; }
  const go = await ask({
    titre: 'Redémarrage nécessaire',
    texte: on
      ? 'Le calcul sur plusieurs cœurs demande de recharger l\'application. Si elle ne s\'ouvre plus ensuite, ajoutez ?mt=0 à la fin de son adresse.'
      : 'Rechargez l\'application pour revenir au mode normal.',
    boutons: [{ id: 'ok', label: 'Recharger maintenant', pri: true }, { id: 'no', label: 'Plus tard' }],
  });
  if (go === 'ok') location.reload();
};
$('showAll').onchange = () => { buildModelSelect(); refreshModelButton(); };
$('langSelect').onchange = () => store.set('lang', $('langSelect').value);
$('vad').onchange = () => store.set('vad', $('vad').checked ? '1' : '0');
$('live').onchange = () => { store.set('live', $('live').checked ? '1' : '0'); pump(); };
$('statsSw').onchange = () => {
  store.set('stats', $('statsSw').checked ? '1' : '0');
  if (CFG.GA_ID) window['ga-disable-' + CFG.GA_ID] = !$('statsSw').checked;
  if ($('statsSw').checked) startStats();
};
$('btnQueuePause').onclick = () => {
  qPaused = !qPaused;
  store.set('qPaused', qPaused ? '1' : '0');
  if (qPaused) toast('Pause après le passage en cours.'); else pump();
  updateQueueInfo();
};
$('btnClearQueue').onclick = async () => {
  if (!(await confirmer('Abandonner les passages en attente ?', 'L\'audio enregistré est conservé.', 'Abandonner', true))) return;
  await tx('queue', 'readwrite', (s) => s.clear());
  updateQueueInfo();
};
$('transcriptArea').oninput = () => { updateSize(); saveSoon(); };
$('summaryArea').oninput = $('courseTitle').oninput = $('courseSubject').oninput = saveSoon;
$('btnClean').onclick = () => {
  beforeClean = $('transcriptArea').value;
  $('transcriptArea').value = cleanText(beforeClean);
  $('btnUndo').hidden = false;
  updateSize(); save(); toast('Texte nettoyé.');
};
$('btnUndo').onclick = () => {
  $('transcriptArea').value = beforeClean;
  $('btnUndo').hidden = true;
  updateSize(); save();
};
$('btnErase').onclick = async () => {
  if (!(await confirmer('Effacer le texte et le résumé ?', 'Exportez-les d\'abord si nécessaire.', 'Effacer', true))) return;
  $('transcriptArea').value = $('summaryArea').value = '';
  $('summaryBox').hidden = true;
  $('btnUndo').hidden = true;
  updateSize(); save();
};
$('btnSummary').onclick = () => {
  const out = summarize($('transcriptArea').value, Number($('ratio').value));
  if (!out) return toast('Texte trop court pour un résumé (8 phrases minimum).');
  $('summaryArea').value = out;
  $('summaryBox').hidden = false;
  save();
  suivre('resume');
  $('summaryBox').scrollIntoView({ behavior: 'smooth' });
};
$('btnMakeCourse').onclick = makeCourse;
$('courseFile').onchange = (e) => { importCourseFiles([...e.target.files]); e.target.value = ''; };

/* ---------- Tutoriel : court, les limites à la fin ---------- */
const TUTO = [
  ['Bienvenue dans CoursNote', ['Enregistrez le cours (téléphone près du baffle) ou importez un audio : le texte est écrit sur votre appareil.',
    'La première fois, téléchargez un modèle dans Réglages (avec internet).']],
  ['Du son au cours', ['Onglet Texte : corrigez, résumez, puis « Créer le cours ».', 'Téléchargez le cours ou le résumé (.medscroll) et envoyez-le ; vos camarades l’importent dans l’onglet Cours.']],
  ['Installer l’application', ['Android (Chrome) : menu ⋮, puis « Installer l’application » ou « Ajouter à l’écran d’accueil ».',
    'iPhone (Safari) : bouton Partager, puis « Sur l’écran d’accueil ».', 'Installez d’abord, téléchargez le modèle ensuite.']],
  ['L’audio : ce qui est possible ou non', ['✅ Enregistrer et importer de longs cours.', '✅ Transcrire sans internet, une fois le modèle téléchargé.',
    '❌ Enregistrer à coup sûr écran éteint ou application fermée : gardez-la ouverte et branchez le chargeur.',
    '❌ Garantir un texte sans erreur : relisez. Le lingala est mal compris.',
    '❌ Être rapide sur un petit téléphone : enregistrez, puis transcrivez sur un appareil puissant.']],
];
async function tutoriel() {
  for (let i = 0; i < TUTO.length; i++) {
    const [titre, lignes] = TUTO[i];
    const body = document.createElement('div');
    lignes.forEach((l) => { const p = document.createElement('p'); p.textContent = l; body.append(p); });
    const r = await ask({ titre, body, boutons: i === TUTO.length - 1 ? [{ id: 'ok', label: 'J’ai compris', pri: true }]
      : [{ id: 'next', label: 'Suivant', pri: true }, { id: 'skip', label: 'Voir les limites' }] });
    if (r === null) return;                 // fermé : il reviendra à la prochaine ouverture
    if (r === 'skip') i = TUTO.length - 2;
  }
  store.set('tuto', '1');
}
$('btnTuto').onclick = tutoriel;

/* ---------- Installation (iPhone : manuelle ; Android : bouton) ---------- */
let installEvent = null;
function showInstall() {
  const box = $('installBox');
  box.hidden = true;
  if (INSTALLED || store.get('installLater') === '1') return;
  if (IOS) {
    $('installText').textContent = 'Installer sur iPhone : touchez le bouton Partager (carré avec une flèche), puis « Sur l\'écran d\'accueil ». '
      + 'Ouvrez ensuite l\'application depuis son icône et téléchargez le modèle à ce moment-là : Safari et l\'application installée ne partagent pas leurs fichiers.';
    box.hidden = false;
  } else if (installEvent) {
    $('installText').textContent = 'Installez l\'application pour l\'utiliser hors ligne, comme une application normale.';
    $('btnInstall').hidden = false;
    box.hidden = false;
  }
}
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; showInstall(); });
addEventListener('appinstalled', () => { installEvent = null; $('installBox').hidden = true; suivre('installe'); });
async function promptInstall() {
  if (!installEvent) return;
  suivre('install_invite');
  installEvent.prompt();
  await installEvent.userChoice.catch(() => {});
  installEvent = null;
  $('installBox').hidden = true;
}
$('btnInstall').onclick = promptInstall;
$('btnHideInstall').onclick = () => { $('installBox').hidden = true; store.set('installLater', '1'); };
$('btnInstallSet').onclick = () => {
  if (installEvent) return promptInstall();
  ask({
    titre: 'Installer l\'application',
    texte: IOS
      ? 'Touchez le bouton Partager de Safari (carré avec une flèche), puis « Sur l\'écran d\'accueil ».'
      : 'Ouvrez le menu du navigateur (trois points), puis « Installer l\'application » ou « Ajouter à l\'écran d\'accueil ».',
    boutons: [{ id: 'ok', label: 'Compris', pri: true }],
  });
};

const net = () => {
  $('netStatus').textContent = navigator.onLine ? 'En ligne' : 'Hors ligne';
  $('netStatus').classList.toggle('off', !navigator.onLine);
};
addEventListener('online', net);
addEventListener('offline', net);
addEventListener('beforeunload', (e) => { if (recording) e.preventDefault(); });

/* ---------- Démarrage ---------- */
(async () => {
  net();
  showInstall();
  // Lien de secours ?mt=0 : coupe le multi-cœurs (le service worker a déjà retiré son repère)
  const params = new URLSearchParams(location.search);
  if (params.get('mt') === '0') {
    store.set('mt', '0');
    pushMt(false);
    params.delete('mt');
    const q = params.toString();
    history.replaceState(null, '', location.pathname + (q ? '?' + q : '') + location.hash);
    setTimeout(() => toast('Calcul multi-cœurs désactivé.', 6000), 800);
  }
  purgeOld();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  history.replaceState(null, '');
  try { db = await openDB(); } catch (e) {
    $('btnStart').disabled = true;
    return say('Stockage indisponible : quittez la navigation privée.');
  }
  const state = await tx('kv', 'readonly', (s) => s.get('state'));
  if (state) {
    $('courseTitle').value = state.title || '';
    $('courseSubject').value = state.subject || '';
    $('transcriptArea').value = state.text || '';
    $('summaryArea').value = state.summary || '';
    $('summaryBox').hidden = !state.summary;
  }
  updateSize();
  await renderList();
  await updateQueueInfo();

  // Appareil : mémoire, processeur, WebGPU
  try { device.gpu = !!(navigator.gpu && await navigator.gpu.requestAdapter()); } catch (e) {}
  computeLevel();
  checkCrash();
  if (store.get('tuto') !== '1') tutoriel();
  // Vitesse : plusieurs cœurs d'office sur les appareils solides (actif à la prochaine ouverture)
  if (store.get('mt') === null && device.level === 2 && device.cores >= 4) { store.set('mt', '1'); pushMt(true); }
  $('live').checked = store.get('live') !== null ? store.get('live') === '1' : device.level > 0;
  $('vad').checked = store.get('vad') !== '0';
  const lang = store.get('lang');
  if (lang && [...$('langSelect').options].some((o) => o.value === lang)) $('langSelect').value = lang;
  buildModelSelect(store.get('model'));
  $('versionInfo').textContent = CFG.VERSION || '';

  // Rechargement automatique seulement si aucun téléchargement n'est nécessaire
  if (await refreshModelButton() && !failedList().includes($('modelSelect').value)) loadModel();

  suivre('ouverture', { os: IOS ? 'ios' : /Android/.test(navigator.userAgent) ? 'android' : 'autre', mode: INSTALLED ? 'app' : 'web', niveau: LEVELS[device.level], mem: device.mem === undefined ? -1 : device.mem, coeurs: device.cores, gpu: device.gpu ? 1 : 0, iso: window.crossOriginIsolated ? 1 : 0 });
  importInbox();
  setTimeout(checkAnnonce, 1500);
})();
