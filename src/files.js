// Lecture des fichiers joints, 100 % sur l'appareil (rien n'est envoyé ailleurs
// que vers le modèle choisi) : texte et code, PDF (pdf.js), Word (.docx),
// OpenDocument (.odt) et images (pour les modèles Ollama qui gèrent la vision).

const TEXT_EXT = new Set(('txt md markdown csv tsv json jsonl xml html htm css js mjs cjs ts tsx jsx py rb php java kt kts ' +
  'c h cpp hpp cc cs go rs swift sh bash zsh bat cmd ps1 psm1 sql yaml yml toml ini cfg conf env log properties ' +
  'gradle cmake mk makefile dockerfile tex rst srt vtt scad gcode lua vue svelte dart r m pl asm s').split(' '));
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp']);
export const MAX_FILE_BYTES = 30 * 1024 * 1024;

const ext = (name) => {
  const n = (name || '').toLowerCase();
  if (n === 'makefile' || n === 'dockerfile') return n;
  const i = n.lastIndexOf('.');
  return i >= 0 ? n.slice(i + 1) : '';
};

export function fileKind(file) {
  const e = ext(file.name);
  if (IMAGE_EXT.has(e) || /^image\//.test(file.type)) return 'image';
  if (e === 'pdf' || file.type === 'application/pdf') return 'pdf';
  if (e === 'docx') return 'docx';
  if (e === 'odt') return 'odt';
  if (TEXT_EXT.has(e) || /^text\//.test(file.type) || /json|xml|javascript/.test(file.type)) return 'text';
  return 'unknown';
}

// Pour le bloc de code dans le message envoyé au modèle
export function fenceLang(name) {
  const e = ext(name);
  const map = { py: 'python', js: 'javascript', mjs: 'javascript', ts: 'typescript', sh: 'bash', ps1: 'powershell',
    yml: 'yaml', md: 'markdown', htm: 'html', kt: 'kotlin', rs: 'rust', cs: 'csharp', h: 'c', hpp: 'cpp', cc: 'cpp' };
  return map[e] || e || 'text';
}

function decodeText(buf) {
  const bytes = new Uint8Array(buf);
  // UTF-8 d'abord, sinon Windows-1252 (fichiers Windows/Excel en français)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

function looksLikeText(buf) {
  const b = new Uint8Array(buf.slice(0, 8192));
  if (!b.length) return true;
  let bad = 0;
  for (const c of b) {
    if (c === 0) return false;
    if (c < 9 || (c > 13 && c < 32)) bad++;
  }
  return bad / b.length < 0.02;
}

/* ---------- PDF (pdf.js, chargé seulement quand on en a besoin) ---------- */

let pdfjsPromise = null;
function loadPdfJs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (!pdfjsPromise) {
    pdfjsPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = './vendor/pdfjs/pdf.min.js';
      s.onload = () => {
        const lib = window.pdfjsLib;
        if (!lib) { reject(new Error('pdf.js introuvable')); return; }
        lib.GlobalWorkerOptions.workerSrc = './vendor/pdfjs/pdf.worker.min.js';
        resolve(lib);
      };
      s.onerror = () => { pdfjsPromise = null; reject(new Error('Impossible de charger le lecteur PDF')); };
      document.head.appendChild(s);
    });
  }
  return pdfjsPromise;
}

async function pdfText(buf, onProgress) {
  const lib = await loadPdfJs();
  // isEvalSupported:false : aucune exécution de code venant du PDF (protection CVE-2024-4367)
  const doc = await lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, useSystemFonts: false }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    let out = '';
    for (const it of tc.items) {
      if (typeof it.str !== 'string') continue;
      out += it.str;
      out += it.hasEOL ? '\n' : (it.str && !/\s$/.test(it.str) ? ' ' : '');
    }
    pages.push(out.replace(/[ \t]+\n/g, '\n').trim());
    onProgress?.(p, doc.numPages);
  }
  await doc.destroy();
  const text = pages.map((t, i) => `--- page ${i + 1} ---\n${t}`).join('\n\n');
  const empty = pages.every((t) => !t);
  return { text: empty ? '' : text, pages: doc.numPages, scanned: empty };
}

/* ---------- Mini-lecteur ZIP (pour .docx / .odt), sans bibliothèque ---------- */

async function unzipEntry(buf, wanted) {
  const dv = new DataView(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 66000); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('fichier abîmé (zip)');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true);
    const xlen = dv.getUint16(p + 30, true);
    const clen = dv.getUint16(p + 32, true);
    const off = dv.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(buf, p + 46, nlen));
    if (name === wanted) {
      const lnlen = dv.getUint16(off + 26, true);
      const lxlen = dv.getUint16(off + 28, true);
      const data = new Uint8Array(buf, off + 30 + lnlen + lxlen, csize);
      if (method === 0) return dec.decode(data);
      if (method !== 8) throw new Error('compression zip non gérée');
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return await new Response(stream).text();
    }
    p += 46 + nlen + xlen + clen;
  }
  throw new Error(`« ${wanted} » absent du fichier`);
}

function xmlParagraphs(xml, paraTag, textTags, tabTag, brTag) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const out = [];
  const walk = (node, acc) => {
    for (const c of node.childNodes) {
      // .odt : le texte est directement dans les paragraphes ; .docx : seulement dans <w:t>
      if (c.nodeType === 3) { if (!textTags.length) acc.push(c.data); continue; }
      if (c.nodeType !== 1) continue;
      const tag = c.tagName;
      if (textTags.includes(tag)) acc.push(c.textContent);
      else if (tag === tabTag) acc.push('\t');
      else if (tag === brTag) acc.push('\n');
      else walk(c, acc);
    }
  };
  for (const p of doc.getElementsByTagName(paraTag)) {
    const acc = [];
    walk(p, acc);
    out.push(acc.join(''));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/* ---------- Images : réduites avant envoi ---------- */

async function imageBase64(file, maxSide = 1536) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error('image illisible'));
      i.src = url;
    });
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(img, 0, 0, w, h);
    const dataUrl = c.toDataURL('image/jpeg', 0.88);
    return { base64: dataUrl.split(',')[1], thumb: dataUrl, width: w, height: h };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Lit un fichier. Renvoie { kind, name, size, text } ou { kind:'image', base64, thumb }.
 * Lève une erreur avec un message clair si le fichier n'est pas lisible.
 */
export async function readAttachment(file, onProgress) {
  if (file.size > MAX_FILE_BYTES) throw new Error(`trop gros (${Math.round(file.size / 1e6)} Mo, maximum 30 Mo)`);
  let kind = fileKind(file);
  const base = { name: file.name || 'fichier', size: file.size };
  if (kind === 'image') return { ...base, kind, ...(await imageBase64(file)) };
  const buf = await file.arrayBuffer();
  if (kind === 'pdf') {
    const r = await pdfText(buf, onProgress);
    if (r.scanned) throw new Error('PDF sans texte (document scanné) : il faudrait une reconnaissance de caractères');
    return { ...base, kind, text: r.text, pages: r.pages };
  }
  if (kind === 'docx') {
    const xml = await unzipEntry(buf, 'word/document.xml');
    return { ...base, kind, text: xmlParagraphs(xml, 'w:p', ['w:t'], 'w:tab', 'w:br') };
  }
  if (kind === 'odt') {
    const xml = await unzipEntry(buf, 'content.xml');
    return { ...base, kind, text: xmlParagraphs(xml, 'text:p', [], 'text:tab', 'text:line-break') || '' };
  }
  if (kind === 'unknown' && !looksLikeText(buf)) {
    throw new Error('format non pris en charge (texte, code, PDF, Word, ODT ou image)');
  }
  return { ...base, kind: 'text', text: decodeText(buf) };
}

/**
 * Prépare le texte envoyé au modèle : message + fichiers, en tronquant si la
 * mémoire du modèle (contexte) est trop petite. Renvoie aussi ce qui a été coupé.
 */
export function buildPrompt(text, files, maxChars) {
  const docs = files.filter((f) => f.kind !== 'image');
  if (!docs.length) return { content: text, truncated: [] };
  const budget = Math.max(2000, maxChars - text.length);
  const total = docs.reduce((n, f) => n + f.text.length, 0);
  const truncated = [];
  const blocks = docs.map((f) => {
    let body = f.text;
    const share = total > budget ? Math.floor(budget * (f.text.length / total)) : f.text.length;
    if (body.length > share) {
      body = body.slice(0, share) + `\n[… fichier tronqué : ${share.toLocaleString('fr-FR')} caractères sur ${f.text.length.toLocaleString('fr-FR')}]`;
      truncated.push(f.name);
    }
    const info = f.pages ? ` (${f.pages} page${f.pages > 1 ? 's' : ''})` : '';
    return `Fichier joint : ${f.name}${info}\n\`\`\`${f.kind === 'text' ? fenceLang(f.name) : 'text'}\n${body}\n\`\`\``;
  });
  const content = (text ? text + '\n\n' : 'Voici des fichiers :\n\n') + blocks.join('\n\n');
  return { content, truncated };
}
