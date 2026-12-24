/* Format .medscroll : un cours décrit en JSON, encodé en un fichier binaire.
 *
 *   octets 0-3   « MSC1 »
 *   octet 4      options (bit 0 : JSON compressé en gzip)
 *   octets 5-12  début du SHA-256 du contenu (détecte un fichier abîmé ou coupé)
 *   octets 13-   contenu, passé dans un masque XOR
 *
 * ATTENTION : c'est un format et un masque, PAS une protection. La clé est dans
 * l'application, donc quelqu'un de motivé peut toujours lire le fichier. Pour du
 * contenu payant, il faut un contrôle côté serveur.
 *
 * Sécurité : un fichier partagé peut venir de n'importe qui. On n'injecte donc JAMAIS
 * de HTML ni de CSS venant du fichier. Le texte passe par textContent, et le « thème »
 * se limite à des couleurs hexadécimales et à des choix d'une liste fermée.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MedScroll = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAGIC = [0x4d, 0x53, 0x43, 0x31];
  const MASK = new TextEncoder().encode('medscroll/relais-etudiant/1');
  const HEADER = 13;
  const MAX_FILE = 8 * 1024 * 1024;      // fichier encodé
  const MAX_JSON = 32 * 1024 * 1024;     // après décompression
  const MAX_SECTIONS = 20000;

  class MedError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }

  /* ---------- Encodage ---------- */
  function mask(bytes) {
    for (let i = 0; i < bytes.length; i++) bytes[i] ^= (MASK[i % MASK.length] + i) & 255;
    return bytes;
  }

  async function readAll(stream, limit) {
    const reader = stream.getReader(), parts = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > limit) { reader.cancel().catch(() => {}); throw new MedError('trop_gros', 'Fichier trop volumineux.'); }
      parts.push(value);
    }
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }

  async function pipe(Transform, bytes, limit) {
    const t = new Transform('gzip');
    const w = t.writable.getWriter();
    w.write(bytes).catch(() => {});
    w.close().catch(() => {});
    return readAll(t.readable, limit);
  }

  const hash8 = async (bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).slice(0, 8);

  async function encode(course) {
    const clean = validate(course);
    const json = new TextEncoder().encode(JSON.stringify(clean));
    let body = json, flags = 0;
    if (typeof CompressionStream === 'function') { body = await pipe(CompressionStream, json, MAX_JSON); flags = 1; }
    const out = new Uint8Array(HEADER + body.length);
    out.set(MAGIC, 0);
    out[4] = flags;
    out.set(await hash8(body), 5);
    out.set(body, HEADER);
    mask(out.subarray(HEADER));
    if (out.length > MAX_FILE) throw new MedError('trop_gros', 'Cours trop volumineux (8 Mo maximum).');
    return out;
  }

  async function decode(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (bytes.length > MAX_FILE) throw new MedError('trop_gros', 'Fichier trop volumineux (8 Mo maximum).');
    const start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    // JSON brut accepté : pratique pour écrire un cours à la main
    if (bytes[start] === 0x7b) {
      let obj;
      try { obj = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(start))); }
      catch (e) { throw new MedError('abime', 'Fichier illisible ou abîmé.'); }
      return validate(obj);
    }
    if (bytes.length < HEADER || MAGIC.some((m, i) => bytes[i] !== m)) {
      throw new MedError('format', 'Ce fichier n\'est pas un cours Medscroll.');
    }
    if (bytes[4] & ~1) throw new MedError('version', 'Ce cours a été créé avec une version plus récente de l\'application. Mettez-la à jour.');
    const body = mask(bytes.slice(HEADER));
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const sum = await hash8(body);
      if (sum.some((v, i) => v !== bytes[5 + i])) throw new MedError('abime', 'Fichier abîmé ou incomplet. Demandez-le à nouveau.');
    }
    let json;
    try {
      if (bytes[4] & 1) {
        if (typeof DecompressionStream !== 'function') throw new MedError('navigateur', 'Navigateur trop ancien pour ce fichier.');
        json = await pipe(DecompressionStream, body, MAX_JSON);
      } else json = body;
      return validate(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json)));
    } catch (e) {
      if (e instanceof MedError) throw e;
      throw new MedError('abime', 'Fichier illisible ou abîmé.');
    }
  }

  /* ---------- Validation : on reconstruit un objet propre, on ne garde rien d'autre ---------- */
  const DEFAULT_THEME = {
    accent: '#4cc38a', fond: '#0b120e', texte: '#e6efe9',
    police: 'sans', style: 'sobre', bandeau: 'plein', coins: 'doux', taille: 'normale', icone: '',
  };
  const CHOIX = {
    police: ['sans', 'serif', 'mono'],
    style: ['sobre', 'carte', 'magazine'],
    bandeau: ['plein', 'ligne', 'aucun'],
    coins: ['doux', 'carre'],
    taille: ['normale', 'grande'],
  };
  const HEX = /^#[0-9a-f]{6}$/i;
  const CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

  const str = (v, max) => (typeof v === 'string' ? v.replace(CTRL, '').slice(0, max) : '');
  const list = (v, max, len) => (Array.isArray(v) ? v.slice(0, max).map((x) => str(x, len).trim()).filter(Boolean) : []);

  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const lum = (h) => {
    const [r, g, b] = rgb(h).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const mix = (a, b, t) => {          // t = part de a
    const A = rgb(a), B = rgb(b);
    return '#' + A.map((v, i) => Math.round(v * t + B[i] * (1 - t)).toString(16).padStart(2, '0')).join('');
  };
  const readable = (fond) => (contrast('#f4f7f5', fond) >= contrast('#101612', fond) ? '#f4f7f5' : '#101612');

  function theme(t) {
    t = t && typeof t === 'object' ? t : {};
    const out = { ...DEFAULT_THEME };
    ['accent', 'fond', 'texte'].forEach((k) => { if (typeof t[k] === 'string' && HEX.test(t[k])) out[k] = t[k].toLowerCase(); });
    Object.keys(CHOIX).forEach((k) => { if (CHOIX[k].includes(t[k])) out[k] = t[k]; });
    out.icone = [...str(t.icone, 8)].slice(0, 2).join('');
    // Un thème ne doit pas rendre le texte illisible
    if (contrast(out.texte, out.fond) < 4.5) out.texte = readable(out.fond);
    if (contrast(out.accent, out.fond) < 3) out.accent = contrast(DEFAULT_THEME.accent, out.fond) >= 3 ? DEFAULT_THEME.accent : out.texte;
    return out;
  }

  function validate(obj) {
    if (!obj || typeof obj !== 'object' || obj.format !== 'medscroll') throw new MedError('format', 'Ce fichier n\'est pas un cours Medscroll.');
    if (typeof obj.v !== 'number' || obj.v > 1) throw new MedError('version', 'Ce cours a été créé avec une version plus récente de l\'application. Mettez-la à jour.');
    const id = typeof obj.id === 'string' ? obj.id.trim() : '';
    if (!/^[A-Za-z0-9._:-]{1,80}$/.test(id)) throw new MedError('invalide', 'Cours sans identifiant valide.');
    const titre = str(obj.titre, 200).trim();
    if (!titre) throw new MedError('invalide', 'Cours sans titre.');

    const sections = [];
    for (const s of Array.isArray(obj.sections) ? obj.sections.slice(0, MAX_SECTIONS) : []) {
      if (!s || typeof s !== 'object') continue;
      const texte = str(s.texte, 6000).trim();
      switch (s.type) {
        case 'titre': if (texte) sections.push({ type: 'titre', texte: texte.slice(0, 200), niveau: s.niveau === 1 ? 1 : 2 }); break;
        case 'paragraphe': case 'point': case 'retenir':
          if (texte) sections.push({ type: s.type, texte }); break;
        case 'liste': { const items = list(s.items, 100, 500); if (items.length) sections.push({ type: 'liste', items }); break; }
        case 'definition': {
          const terme = str(s.terme, 120).trim();
          if (terme && texte) sections.push({ type: 'definition', terme, texte: texte.slice(0, 2000) });
          break;
        }
        case 'citation': if (texte) sections.push({ type: 'citation', texte: texte.slice(0, 2000), source: str(s.source, 120).trim() }); break;
        case 'separateur': sections.push({ type: 'separateur' }); break;
        default: break;                       // type inconnu (version future) : ignoré
      }
    }
    const duree = Number(obj.duree);
    return {
      format: 'medscroll', v: 1, id, titre,
      matiere: str(obj.matiere, 120).trim(), auteur: str(obj.auteur, 80).trim(),
      date: str(obj.date, 40).trim(), langue: str(obj.langue, 40).trim(),
      duree: Number.isFinite(duree) && duree > 0 ? Math.min(duree, 360000) : 0,
      theme: theme(obj.theme),
      motsCles: list(obj.motsCles, 30, 40),
      aRetenir: list(obj.aRetenir, 100, 1000),
      resume: list(obj.resume, 500, 1000),
      sections,
    };
  }

  /* ---------- Création depuis un texte transcrit ---------- */
  function parseSummary(text) {
    const out = { motsCles: [], aRetenir: [], points: [] };
    let mode = null;
    for (const raw of String(text || '').split('\n')) {
      const line = raw.trim();
      const k = line.match(/^mots-clés\s*:\s*(.+)$/i);
      if (k) { out.motsCles = k[1].split(',').map((x) => x.trim()).filter(Boolean); continue; }
      if (/^à retenir$/i.test(line)) { mode = 'retenir'; continue; }
      if (/^(partie \d+|points principaux)$/i.test(line)) { mode = 'points'; continue; }
      if (line.startsWith('•')) {
        const p = line.replace(/^•\s*/, '');
        if (mode === 'retenir') out.aRetenir.push(p); else out.points.push(p);
      }
    }
    return out;
  }

  function fromTranscript(o) {
    const sections = [];
    let buf = [];
    const flush = () => { if (buf.length) { sections.push({ type: 'paragraphe', texte: buf.join(' ') }); buf = []; } };
    for (const raw of String(o.texte || '').split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      const m = line.match(/^—\s*(.+?)\s*—$/);
      if (m) { flush(); sections.push({ type: 'titre', texte: m[1], niveau: 2 }); continue; }
      if (/^\[.*\]$/.test(line)) continue;
      buf.push(line);
      if (buf.length >= 5) flush();
    }
    flush();
    const sum = parseSummary(o.resume);
    return validate({
      format: 'medscroll', v: 1,
      id: o.id || 'cours-' + Date.now().toString(36),
      titre: o.titre || 'Cours', matiere: o.matiere || '',
      date: o.date || new Date().toISOString().slice(0, 10),
      duree: o.duree || 0, langue: o.langue || '',
      theme: o.theme, sections,
      motsCles: sum.motsCles, aRetenir: sum.aRetenir, resume: sum.points,
    });
  }

  /* ---------- Affichage : uniquement createElement + textContent ---------- */
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const minutes = (s) => (s >= 60 ? `${Math.round(s / 60)} min` : s > 0 ? `${Math.round(s)} s` : '');

  function render(course, host, opts = {}) {
    const first = opts.first || 120, step = opts.step || 300;
    const t = course.theme;
    host.textContent = '';
    host.classList.add('ms-doc');
    host.dataset.style = t.style;
    host.dataset.police = t.police;
    host.dataset.bandeau = t.bandeau;
    host.dataset.coins = t.coins;
    host.dataset.taille = t.taille;
    const set = (k, v) => host.style.setProperty(k, v);
    set('--ms-accent', t.accent);
    set('--ms-fond', t.fond);
    set('--ms-texte', t.texte);
    set('--ms-doux', mix(t.accent, t.fond, 0.16));     // fond de carte, bandeau
    set('--ms-trait', mix(t.texte, t.fond, 0.16));     // filets
    set('--ms-gris', mix(t.texte, t.fond, 0.68));      // texte secondaire

    const cover = el('header', 'ms-cover');
    if (t.icone) cover.append(el('div', 'ms-icone', t.icone));
    cover.append(el('h1', 'ms-titre', course.titre));
    const meta = [course.matiere, course.date, minutes(course.duree), course.auteur].filter(Boolean).join(' · ');
    if (meta) cover.append(el('p', 'ms-meta', meta));
    host.append(cover);

    if (course.motsCles.length) {
      const chips = el('div', 'ms-chips');
      course.motsCles.forEach((k) => chips.append(el('span', 'ms-chip', k)));
      host.append(chips);
    }
    if (course.aRetenir.length) {
      const box = el('aside', 'ms-note');
      box.append(el('strong', 'ms-note-t', 'À retenir'));
      const ul = el('ul');
      course.aRetenir.forEach((p) => ul.append(el('li', '', p)));
      box.append(ul);
      host.append(box);
    }
    if (course.resume.length) {
      const d = el('details', 'ms-resume');
      d.append(el('summary', '', `Résumé (${course.resume.length} points)`));
      const ul = el('ul');
      course.resume.forEach((p) => ul.append(el('li', '', p)));
      d.append(ul);
      host.append(d);
    }

    const body = el('div', 'ms-corps');
    host.append(body);
    if (!course.sections.length && !course.resume.length) body.append(el('p', 'ms-vide', 'Ce cours est vide.'));

    const draw = (from, to) => {
      let ul = null;
      for (const s of course.sections.slice(from, to)) {
        if (s.type !== 'point') ul = null;
        switch (s.type) {
          case 'titre': body.append(el(s.niveau === 1 ? 'h2' : 'h3', 'ms-h', s.texte)); break;
          case 'paragraphe': body.append(el('p', 'ms-p', s.texte)); break;
          case 'point':
            if (!ul) { ul = el('ul', 'ms-points'); body.append(ul); }
            ul.append(el('li', '', s.texte));
            break;
          case 'liste': { const l = el('ul', 'ms-points'); s.items.forEach((x) => l.append(el('li', '', x))); body.append(l); break; }
          case 'definition': {
            const d = el('div', 'ms-def');
            d.append(el('strong', '', s.terme), el('span', '', s.texte));
            body.append(d);
            break;
          }
          case 'citation': {
            const q = el('blockquote', 'ms-cit', s.texte);
            if (s.source) q.append(el('cite', '', s.source));
            body.append(q);
            break;
          }
          case 'retenir': { const n = el('aside', 'ms-note'); n.append(el('strong', 'ms-note-t', 'À retenir'), el('p', '', s.texte)); body.append(n); break; }
          case 'separateur': body.append(el('hr', 'ms-sep')); break;
          default: break;
        }
      }
    };

    // Les longs cours s'affichent par tranches : le téléphone ne se fige pas
    let shown = Math.min(first, course.sections.length);
    draw(0, shown);
    if (shown < course.sections.length) {
      const more = el('button', 'ms-plus');
      more.type = 'button';
      const label = () => { more.textContent = `Afficher la suite (${course.sections.length - shown} éléments restants)`; };
      label();
      more.onclick = () => {
        const to = Math.min(course.sections.length, shown + step);
        draw(shown, to);
        shown = to;
        if (shown >= course.sections.length) more.remove(); else label();
      };
      host.append(more);
    }
  }

  return { encode, decode, validate, render, fromTranscript, parseSummary, DEFAULT_THEME, MedError, contrast };
});
