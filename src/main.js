import { renderMarkdown, escapeHtml } from './markdown.js';
import { PC_MODELS, PC_MOE_MODELS, PHONE_MODELS } from './models.js';
import {
  loadSettings, saveSettings, resetSystemPrompt,
  loadConversations, saveConversations, newConversation, titleFrom,
} from './store.js';
import { ollamaVersion, ollamaListModels, ollamaChat, ollamaPull, ollamaHasVision, ollamaPs, ollamaUnload, ollamaDelete } from './engines/ollama.js';
import { readAttachment, buildPrompt } from './files.js';
import {
  hasDevice, deviceStatus, deviceDownload, deviceCancelDownload, deviceDelete, deviceChat,
  deviceServerStart, deviceServerStop, deviceServerStatus, deviceServerModel,
} from './engines/device.js';

const $ = (sel, root = document) => root.querySelector(sel);
const desktop = window.desktop || null; // fourni par Electron (preload)
const isAndroid = hasDevice();

const state = {
  settings: loadSettings(),
  convs: loadConversations(),
  current: null,
  mode: 'chat',
  busy: false,
  abort: null,
  engine: { kind: 'unknown', label: '…' },
  probe: { at: 0, ok: false },
  pcModels: [],          // modèles installés sur le PC
  phone: { models: [], loaded: null, ramMb: 0 },
  pcErrors: {},          // dernière erreur de téléchargement par modèle PC
  downloads: {},         // progression des téléchargements en cours
  pending: [],           // fichiers joints au prochain message
};

// Images jointes : gardées en mémoire seulement (trop lourdes pour le stockage local)
const msgImages = new WeakMap();
let attachSeq = 0;

/* ---------- Conversations ---------- */

function persist() {
  state.convs = saveConversations(state.convs);
}

function currentConv() {
  return state.convs.find((c) => c.id === state.current);
}

function openConv(id) {
  const c = state.convs.find((x) => x.id === id);
  if (!c) return;
  state.current = c.id;
  setMode(c.mode, { keepConv: true });
  renderMessages();
}

function startNew(mode = state.mode) {
  const cur = currentConv();
  if (cur && cur.messages.length === 0) {
    cur.mode = mode;
  } else {
    const c = newConversation(mode);
    state.convs.unshift(c);
    state.current = c.id;
  }
  persist();
  renderMessages();
}

/* ---------- Mode Chat / Code ---------- */

function setMode(mode, { keepConv = false } = {}) {
  state.mode = mode;
  state.settings.lastMode = mode;
  saveSettings(state.settings);
  document.body.classList.toggle('mode-code', mode === 'code');
  document.querySelectorAll('.mode-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === mode);
    b.setAttribute('aria-selected', b.dataset.mode === mode);
  });
  $('#input').placeholder = mode === 'code'
    ? 'Décris ton code, colle une erreur…'
    : 'Écris ton message…';
  if (!keepConv) {
    const cur = currentConv();
    if (!cur || cur.mode !== mode) {
      if (cur && cur.messages.length === 0) {
        cur.mode = mode;
      } else {
        const last = state.convs.find((c) => c.mode === mode);
        if (last) state.current = last.id;
        else startNew(mode);
      }
    }
    renderMessages();
  }
  refreshEngine();
}

/* ---------- Choix du moteur (PC ou téléphone) ---------- */

async function pcReachable(force = false) {
  const now = Date.now();
  if (!force && now - state.probe.at < 15000) return state.probe.ok;
  let v = await ollamaVersion(state.settings.pcUrl, isAndroid ? 1800 : 2500);
  // le serveur local du téléphone (même port qu'Ollama) n'est pas un PC
  if (v && String(v).startsWith('ialocale')) v = null;
  state.probe = { at: Date.now(), ok: !!v, version: v };
  return !!v;
}

function phoneModelLabel(file) {
  const m = PHONE_MODELS.find((x) => x.file === file);
  return m ? m.label : (file || '').replace(/\.gguf$/i, '');
}

async function resolveEngine(mode = state.mode, force = false) {
  const s = state.settings;
  const pc = { kind: 'pc', model: s.pcModel[mode], label: `PC · ${s.pcModel[mode]}` };
  const phone = { kind: 'phone', file: s.phoneModel[mode], label: `Téléphone · ${phoneModelLabel(s.phoneModel[mode])}` };
  if (!isAndroid) {
    return (await pcReachable(force)) ? pc : { ...pc, kind: 'off', label: 'Ollama injoignable' };
  }
  if (s.priority === 'phone') return phone;
  if (s.priority === 'pc') {
    return (await pcReachable(force)) ? pc : { ...pc, kind: 'off', label: 'PC injoignable' };
  }
  return (await pcReachable(force)) ? pc : phone;
}

async function refreshEngine(force = false) {
  const e = await resolveEngine(state.mode, force);
  state.engine = e;
  const badge = $('#engine-badge');
  badge.className = 'engine ' + e.kind;
  $('.engine-label', badge).textContent = e.label;
  return e;
}

/* ---------- Affichage des messages ---------- */

const TIPS = {
  chat: [
    'Explique-moi simplement comment marche un VPN.',
    'Aide-moi à rédiger un message pour décaler un rendez-vous.',
    'Donne-moi 5 idées de projets d’impression 3D utiles pour la maison.',
  ],
  code: [
    'Écris un script Python qui renomme des photos selon leur date EXIF.',
    'Explique ce que fait ce code et trouve le bug :',
    'Crée une page HTML avec un minuteur Pomodoro.',
  ],
};

function emptyState() {
  const mode = state.mode;
  const title = mode === 'code' ? 'Assistant code, hors ligne' : 'Discussion, 100 % locale';
  const sub = mode === 'code'
    ? 'Colle ton code ou une erreur, demande un script, une explication.'
    : 'Rien ne sort de tes appareils : les modèles tournent chez toi.';
  return `<div class="empty"><h1>${title}</h1><div>${sub}</div><div class="tips">` +
    TIPS[mode].map((t) => `<button class="tip" type="button">${escapeHtml(t)}</button>`).join('') +
    '</div></div>';
}

function assistantHtml(m, streaming = false) {
  let html = '';
  if (m.thinking) {
    const open = streaming && !m.content ? ' open' : '';
    html += `<details class="think"${open}><summary>Réflexion</summary><div class="think-body">${escapeHtml(m.thinking)}</div></details>`;
  }
  if (m.error) {
    html += `<p>⚠️ ${escapeHtml(m.error)}</p>`;
  } else if (m.content) {
    html += renderMarkdown(m.content);
  } else if (streaming && !m.thinking) {
    html += `<span class="status-line">${escapeHtml(m.status || 'Réflexion…')}</span>`;
  }
  return html;
}

function metaHtml(m, isLast) {
  if (m.role !== 'assistant') return '';
  const parts = [];
  if (m.engine) parts.push(escapeHtml(m.engine));
  if (m.stats && m.stats.tps) parts.push(`${m.stats.tps.toFixed(1)} tok/s`);
  if (m.stats && typeof m.stats.gpu === 'number') parts.push(m.stats.gpu >= 100 ? '100 % GPU' : `${m.stats.gpu} % GPU / ${100 - m.stats.gpu} % CPU`);
  if (m.stopped) parts.push('arrêté');
  let btns = '';
  if (!m.error && m.content) btns += '<button type="button" data-act="copy">Copier</button>';
  if (isLast && !state.busy) btns += '<button type="button" data-act="retry">Régénérer</button>';
  return `<div class="meta">${parts.join(' · ')} ${btns}</div>`;
}

function renderMessages() {
  const box = $('#messages');
  const conv = currentConv();
  if (!conv || conv.messages.length === 0) {
    box.innerHTML = emptyState();
    return;
  }
  const last = conv.messages.length - 1;
  box.innerHTML = conv.messages.map((m, i) => {
    if (m.role === 'user') {
      const files = (m.files || []).map((f) => `<span class="chip${f.truncated ? ' warn' : ''}"><span>${f.kind === 'image' ? '🖼' : '📎'}</span>` +
        `<span class="n">${escapeHtml(f.name)}</span><span class="s">${f.truncated ? 'tronqué' : fmtBytes(f.size)}</span></span>`).join('');
      const txt = m.text !== undefined ? m.text : m.content;
      return `<div class="msg user" data-i="${i}">${files ? `<div class="files">${files}</div>` : ''}` +
        (txt ? `<div class="bubble">${escapeHtml(txt)}</div>` : '') + '</div>';
    }
    const streaming = state.busy && i === last;
    return `<div class="msg assistant${m.error ? ' error' : ''}" data-i="${i}">` +
      `<div class="bubble${streaming ? ' cursor' : ''}">${assistantHtml(m, streaming)}</div>` +
      (streaming ? '' : metaHtml(m, i === last)) + '</div>';
  }).join('');
  box.scrollTop = box.scrollHeight;
}

let rafPending = false;
function renderStreaming() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    const conv = currentConv();
    const box = $('#messages');
    const el = box.querySelector('.msg.assistant:last-child .bubble');
    if (!conv || !el) return;
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
    const m = conv.messages[conv.messages.length - 1];
    el.innerHTML = assistantHtml(m, true);
    if (nearBottom) box.scrollTop = box.scrollHeight;
  });
}

/* ---------- Envoi ---------- */

function setBusy(b) {
  state.busy = b;
  document.body.classList.toggle('busy', b);
  $('#send').setAttribute('aria-label', b ? 'Arrêter' : 'Envoyer');
}

function historyFor(conv, mode, withImages = false) {
  const msgs = [{ role: 'system', content: state.settings.system[mode] }];
  // on exclut le message assistant en cours de génération et les erreurs
  for (const m of conv.messages.slice(0, -1)) {
    if (m.error) continue;
    if (m.role === 'assistant' && !m.content) continue;
    const msg = { role: m.role, content: m.content };
    const imgs = msgImages.get(m);
    if (withImages && imgs && imgs.length) msg.images = imgs;
    msgs.push(msg);
  }
  return msgs;
}

async function runOn(engine, conv, reply, signal) {
  const s = state.settings;
  const mode = conv.mode;
  const onDelta = ({ content, thinking }) => {
    if (thinking) reply.thinking = (reply.thinking || '') + thinking;
    if (content) reply.content += content;
    renderStreaming();
  };
  const common = {
    messages: historyFor(conv, mode, engine.kind === 'pc'),
    temperature: s.temperature[mode],
    maxTokens: s.maxTokens[mode],
    think: s.think[mode],
    signal,
    onDelta,
  };
  if (engine.kind === 'phone') {
    if (!engine.file) throw new Error('Aucun modèle choisi pour le téléphone. Ouvre les réglages.');
    const st = await deviceStatus();
    if (!st.models.some((x) => x.file === engine.file)) {
      throw new Error(`Le modèle « ${phoneModelLabel(engine.file)} » n'est pas encore sur le téléphone. Télécharge-le dans les réglages.`);
    }
    if (st.loaded !== engine.file) { reply.status = 'Chargement du modèle…'; renderStreaming(); }
    return deviceChat({ ...common, file: engine.file, nCtx: s.phoneCtx });
  }
  const loaded = await ollamaPs(s.pcUrl);
  const isLoaded = loaded.some((m) => m.name === engine.model || m.name === engine.model + ':latest');
  if (!isLoaded) {
    const big = PC_MOE_MODELS.some((m) => m.id === engine.model);
    reply.status = big
      ? `Chargement de ${engine.model} en mémoire… (gros modèle : 1 à 3 minutes la première fois)`
      : `Chargement de ${engine.model}…`;
    renderStreaming();
  }
  const stats = await ollamaChat({ ...common, baseUrl: s.pcUrl, model: engine.model, numCtx: s.pcCtx, keepAlive: s.keepAlive });
  // part du modèle dans la carte graphique (le reste tourne sur le processeur, plus lent)
  const ps = (await ollamaPs(s.pcUrl)).find((m) => m.name === engine.model || m.name === engine.model + ':latest');
  if (stats && ps && ps.size) stats.gpu = Math.round((100 * ps.sizeVram) / ps.size);
  return stats;
}

async function generate(conv) {
  const reply = { role: 'assistant', content: '', thinking: '', created: Date.now() };
  conv.messages.push(reply);
  setBusy(true);
  renderMessages();

  const ctrl = new AbortController();
  state.abort = ctrl;
  let engine = await refreshEngine(true);
  if (engine.kind === 'off') {
    reply.error = isAndroid
      ? `Impossible de joindre le PC (${state.settings.pcUrl}). Vérifie le VPN, ou passe la priorité sur « Auto » pour utiliser le téléphone.`
      : `Ollama ne répond pas sur ${state.settings.pcUrl}. Lance Ollama (ou installe-le depuis ollama.com), puis réessaie.`;
  } else {
    try {
      reply.engine = engine.label;
      reply.stats = await runOn(engine, conv, reply, ctrl.signal);
    } catch (err) {
      const aborted = ctrl.signal.aborted || err?.name === 'AbortError';
      const network = err instanceof TypeError; // fetch impossible
      if (aborted) {
        reply.stopped = true;
      } else if (network && engine.kind === 'pc' && isAndroid && state.settings.priority === 'auto' && !reply.content) {
        // le PC vient de tomber : on bascule sur le téléphone
        state.probe = { at: Date.now(), ok: false };
        engine = await refreshEngine();
        try {
          reply.engine = engine.label;
          reply.stats = await runOn(engine, conv, reply, ctrl.signal);
        } catch (e2) {
          if (ctrl.signal.aborted) reply.stopped = true;
          else reply.error = e2?.message || String(e2);
        }
      } else {
        reply.error = network
          ? `Connexion à Ollama perdue (${state.settings.pcUrl}).`
          : (err?.message || String(err));
      }
    }
  }
  delete reply.status;
  if (!reply.content && !reply.error && reply.stopped) reply.content = '_(arrêté)_';
  state.abort = null;
  conv.updated = Date.now();
  setBusy(false);
  persist();
  renderMessages();
}

async function send(text) {
  text = text.trim();
  const ready = state.pending.filter((f) => f.status === 'ready');
  if ((!text && !ready.length) || state.busy) return false;
  if (state.pending.some((f) => f.status === 'reading')) { flash('Patiente, lecture des fichiers en cours…'); return false; }
  let conv = currentConv();
  if (!conv) { startNew(state.mode); conv = currentConv(); }
  const images = ready.filter((f) => f.kind === 'image');
  if (images.length) {
    const e = await refreshEngine(true);
    if (e.kind !== 'pc' || !(await ollamaHasVision(state.settings.pcUrl, e.model))) {
      flash('Les images demandent un modèle Ollama sur le PC qui comprend les images (ex. qwen3.5). Retire-les ou change de modèle.');
      return false;
    }
  }
  const ctx = state.engine.kind === 'phone' ? state.settings.phoneCtx : state.settings.pcCtx;
  const { content, truncated } = buildPrompt(text, ready, Math.floor(ctx * 3 * 0.55));
  if (!conv.title) conv.title = titleFrom(text || ready[0].name);
  const msg = {
    role: 'user', content, text, created: Date.now(),
    files: ready.map((f) => ({ name: f.name, size: f.size, kind: f.kind, truncated: truncated.includes(f.name) })),
  };
  if (!msg.files.length) { delete msg.files; delete msg.text; }
  if (images.length) msgImages.set(msg, images.map((f) => f.base64));
  conv.messages.push(msg);
  state.pending = state.pending.filter((f) => f.status === 'error');
  renderAttachments();
  if (truncated.length) flash(`Fichier trop long pour la mémoire du modèle, tronqué : ${truncated.join(', ')}. Augmente le contexte dans les réglages si besoin.`);
  // remonte la conversation en haut de la liste
  state.convs = [conv, ...state.convs.filter((c) => c.id !== conv.id)];
  persist();
  await generate(conv);
  return true;
}

async function retry() {
  const conv = currentConv();
  if (!conv || state.busy) return;
  while (conv.messages.length && conv.messages[conv.messages.length - 1].role === 'assistant') conv.messages.pop();
  if (!conv.messages.length) return;
  await generate(conv);
}

/* ---------- Presse-papiers ---------- */

async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  if (btn) {
    const old = btn.textContent;
    btn.textContent = 'Copié ✓';
    btn.classList.add('done');
    setTimeout(() => { btn.textContent = old; btn.classList.remove('done'); }, 1400);
  }
}

/* ---------- Tiroir des conversations ---------- */

function openDrawer(open) {
  $('#drawer').setAttribute('aria-hidden', open ? 'false' : 'true');
  if (open) renderConvList();
}

function renderConvList() {
  const list = $('#conv-list');
  const items = state.convs.filter((c) => c.messages.length > 0);
  if (!items.length) {
    list.innerHTML = '<div class="group-label">Aucune conversation pour l’instant.</div>';
    return;
  }
  const day = 86400000;
  const now = Date.now();
  const group = (t) => (now - t < day ? 'Aujourd’hui' : now - t < 7 * day ? '7 derniers jours' : 'Plus ancien');
  let last = '';
  list.innerHTML = items.map((c) => {
    const g = group(c.updated);
    const head = g !== last ? `<div class="group-label">${g}</div>` : '';
    last = g;
    return head + `<div class="conv${c.id === state.current ? ' active' : ''}" data-id="${c.id}">` +
      `<span class="tag ${c.mode}">${c.mode}</span><span class="t">${escapeHtml(c.title || 'Sans titre')}</span>` +
      '<button class="del" type="button" aria-label="Supprimer">✕</button></div>';
  }).join('');
}

/* ---------- Réglages ---------- */

function openSettings(open) {
  $('#settings').setAttribute('aria-hidden', open ? 'false' : 'true');
  if (open) renderSettings();
}

const fmtSize = (b) => (b >= 1e9 ? (b / 1e9).toFixed(1).replace('.', ',') + ' Go' : Math.round(b / 1e6) + ' Mo');

function seg(name, value, options) {
  return `<div class="seg" data-seg="${name}">` + options.map(([v, l]) =>
    `<button type="button" data-v="${v}" class="${v === value ? 'on' : ''}">${l}</button>`).join('') + '</div>';
}

function pcModelOptions(mode) {
  const s = state.settings;
  const installed = state.pcModels.map((m) => m.name);
  const names = new Set([...installed, ...[...PC_MODELS, ...PC_MOE_MODELS].filter((m) => m.modes.includes(mode)).map((m) => m.id), s.pcModel[mode]]);
  return [...names].map((n) => {
    const ok = installed.includes(n) || installed.includes(n + ':latest');
    return `<option value="${escapeHtml(n)}"${n === s.pcModel[mode] ? ' selected' : ''}>${escapeHtml(n)}${ok ? '' : ' (à télécharger)'}</option>`;
  }).join('');
}

function phoneModelOptions(mode) {
  const s = state.settings;
  const files = state.phone.models.map((m) => m.file);
  const names = new Set([...files, s.phoneModel[mode]].filter(Boolean));
  if (!names.size) return '<option value="">Aucun modèle téléchargé</option>';
  return [...names].map((f) =>
    `<option value="${escapeHtml(f)}"${f === s.phoneModel[mode] ? ' selected' : ''}>${escapeHtml(phoneModelLabel(f))}${files.includes(f) ? '' : ' (à télécharger)'}</option>`).join('');
}

function progressHtml(key) {
  const d = state.downloads[key];
  if (!d) return '';
  const pct = d.total ? Math.min(100, (d.completed / d.total) * 100) : 0;
  const txt = d.total ? `${fmtSize(d.completed)} / ${fmtSize(d.total)}` : (d.status || 'Préparation…');
  return `<div class="progress"><div style="width:${pct.toFixed(1)}%"></div></div><div class="note">${escapeHtml(txt)}</div>`;
}

/** Modèles « Autre modèle Ollama » : déjà installés, en cours ou en échec. */
function pcCustomList() {
  const known = new Set([...PC_MODELS, ...PC_MOE_MODELS].flatMap((m) => [m.id, m.id + ':latest']));
  const items = new Map();
  for (const m of state.pcModels) {
    if (!known.has(m.name)) items.set(m.name, { id: m.name, label: m.name, size: fmtSize(m.size), custom: true, note: 'Ajouté à la main.' });
  }
  for (const key of [...Object.keys(state.downloads), ...Object.keys(state.pcErrors)]) {
    if (!key.startsWith('pc:')) continue;
    const id = key.slice(3);
    if (known.has(id) || items.has(id) || items.has(id + ':latest')) continue;
    items.set(id, { id, label: id, size: 'à télécharger', custom: true, note: 'Ajouté à la main.' });
  }
  return [...items.values()];
}

function pcCatalogHtml(list = PC_MODELS) {
  const installed = state.pcModels.map((m) => m.name);
  return list.map((m) => {
    const ok = installed.includes(m.id) || installed.includes(m.id + ':latest');
    const key = 'pc:' + m.id;
    const dl = state.downloads[key];
    const id = escapeHtml(m.id);
    const action = ok ? `<span class="pill ok">installé</span><button class="btn danger" type="button" data-delpc="${id}">Supprimer</button>`
      : dl ? '<span class="pill">en cours…</span>'
      : `<button class="btn" type="button" data-pull="${id}">${state.pcErrors[key] ? 'Réessayer' : 'Télécharger'}</button>`;
    const tags = m.custom ? ''
      : m.active
      ? `<span class="pill moe">MoE · ${m.active} actifs</span><span class="pill">modèle chargé : ${m.mem}</span><span class="pill">RAM conseillée : ${m.ram}</span>`
      : `<span class="pill">carte ${m.vram}</span>`;
    const err = state.pcErrors[key] && !dl ? `<div class="note err">${escapeHtml(state.pcErrors[key])}</div>` : '';
    return `<div class="model-card" data-key="${escapeHtml(key)}"><div class="top"><span class="name">${escapeHtml(m.label)}</span>` +
      `<span class="size">${escapeHtml(m.size)}${m.modes ? ' · ' + m.modes.join(' / ') : ''}</span></div>${tags ? `<div class="row">${tags}</div>` : ''}<div class="note">${m.note}</div>` +
      `<div class="row">${action}</div>${err}<div class="prog">${progressHtml(key)}</div></div>`;
  }).join('');
}

function phoneCatalogHtml() {
  const files = state.phone.models;
  const extra = files.filter((f) => !PHONE_MODELS.some((m) => m.file === f.file))
    .map((f) => ({ file: f.file, label: phoneModelLabel(f.file), size: fmtSize(f.size), modes: ['chat', 'code'], note: 'Modèle ajouté à la main.' }));
  // téléchargements « Ajouter » en cours : ils n'ont pas encore de fichier, il leur faut quand même une carte
  const pending = Object.keys(state.downloads)
    .filter((k) => k.startsWith('ph:'))
    .map((k) => k.slice(3))
    .filter((file) => !PHONE_MODELS.some((m) => m.file === file) && !files.some((f) => f.file === file))
    .map((file) => ({ file, label: phoneModelLabel(file), size: 'téléchargement', modes: ['chat', 'code'], note: 'Modèle ajouté à la main.' }));
  return [...PHONE_MODELS, ...extra, ...pending].map((m) => {
    const have = files.find((f) => f.file === m.file);
    const key = 'ph:' + m.file;
    const dl = state.downloads[key];
    const action = have
      ? `<span class="pill ok">sur le téléphone</span><button class="btn danger" type="button" data-rm="${escapeHtml(m.file)}">Supprimer</button>`
      : dl ? `<button class="btn" type="button" data-cancel="${escapeHtml(m.file)}">Annuler</button>`
      : `<button class="btn" type="button" data-dl="${escapeHtml(m.file)}">Télécharger</button>`;
    return `<div class="model-card" data-key="${escapeHtml(key)}"><div class="top"><span class="name">${escapeHtml(m.label)}</span>` +
      `<span class="size">${m.size} · ${m.modes.join(' / ')}</span></div><div class="note">${escapeHtml(m.note)}</div>` +
      `<div class="row">${action}</div><div class="prog">${progressHtml(key)}</div></div>`;
  }).join('');
}

function genSection(mode) {
  const s = state.settings;
  const name = mode === 'code' ? 'Code' : 'Chat';
  return `<div class="section"><h3>Mode ${name}</h3>
    <label class="field"><span>Créativité (température) : <b data-temp-label="${mode}">${s.temperature[mode]}</b></span>
      <input type="range" min="0" max="1.5" step="0.05" value="${s.temperature[mode]}" data-temp="${mode}"></label>
    <label class="toggle"><span>Laisser le modèle réfléchir avant de répondre<br><small class="hint">Meilleures réponses, mais plus lent. Seulement pour les modèles qui savent le faire (Qwen 3.5…).</small></span>
      <input type="checkbox" data-think="${mode}" ${s.think[mode] ? 'checked' : ''}></label>
    <label class="field"><span>Longueur maximale d'une réponse (tokens)</span>
      <input type="number" min="128" max="32768" step="128" value="${s.maxTokens[mode]}" data-maxtok="${mode}"></label>
    <label class="field"><span>Consignes données au modèle</span>
      <textarea class="setting" data-system="${mode}">${escapeHtml(s.system[mode])}</textarea></label>
    <button class="btn" type="button" data-resetsys="${mode}">Remettre les consignes par défaut</button>
  </div>`;
}

function renderSettings() {
  const s = state.settings;
  const body = $('#settings-body');
  let html = '';

  if (isAndroid) {
    html += `<div class="section"><h3>Où faire tourner l'IA</h3>
      <p class="hint">« Auto » utilise le PC quand il est joignable (bien plus puissant), sinon le téléphone.</p>
      ${seg('priority', s.priority, [['auto', 'Auto'], ['pc', 'Toujours le PC'], ['phone', 'Toujours le téléphone']])}
    </div>`;
  }

  const pcHint = isAndroid
    ? 'Adresse d’Ollama sur ton PC, par exemple http://192.168.1.20:11434 à la maison, ou l’adresse du PC à travers ton VPN quand tu es dehors.'
    : 'Ollama doit être installé et lancé sur ce PC (ollama.com/download).';
  html += `<div class="section"><h3>Ordinateur (Ollama)</h3><p class="hint">${pcHint}</p>
    <label class="field"><span>Adresse</span><div class="row">
      <input type="url" value="${escapeHtml(s.pcUrl)}" data-pcurl spellcheck="false">
      <button class="btn" type="button" data-test>Tester</button></div></label>
    <div class="row"><span class="pill" id="pc-status">…</span>
      ${desktop ? '<button class="btn" type="button" data-startollama>Démarrer Ollama</button><button class="btn" type="button" data-getollama>Installer Ollama</button>' : ''}</div>
    <label class="field"><span>Modèle Chat</span><select data-pcmodel="chat">${pcModelOptions('chat')}</select></label>
    <label class="field"><span>Modèle Code</span><select data-pcmodel="code">${pcModelOptions('code')}</select></label>
    <div class="field"><span>Modèles en mémoire sur le PC</span><div id="pc-loaded" class="loaded"><span class="hint">…</span></div></div>
    <label class="field"><span>Garder le modèle en mémoire après une réponse</span>
      <select data-keepalive>${[['5m', '5 minutes'], ['30m', '30 minutes'], ['2h', '2 heures'], ['-1', 'tant qu’Ollama tourne'], ['0', 'non, le libérer tout de suite']]
        .map(([v, l]) => `<option value="${v}" ${v === s.keepAlive ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <div id="ollama-config"></div>
    <label class="field"><span>Mémoire de conversation (contexte, en tokens)</span>
      <select data-pcctx>${[4096, 8192, 16384, 32768].map((n) => `<option ${n === s.pcCtx ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    <p class="hint">Modèles conseillés selon la mémoire de ta carte graphique (VRAM). Tant que le modèle tient dedans, la réponse s’affiche sous chaque message avec « 100 % GPU » : c’est le plus rapide.</p>
    <div id="pc-catalog">${pcCatalogHtml()}</div>
    <h3 style="margin-top:18px">Gros modèles MoE (beaucoup de RAM)</h3>
    <p class="hint">Un MoE contient beaucoup d’« experts » mais n’en utilise que quelques-uns par mot : il lui faut beaucoup de mémoire (RAM + VRAM), mais il calcule peu. Ils débordent de la carte graphique, donc une partie tourne sur le processeur : plus lents, mais bien plus capables. Le téléchargement est long (13 à 65 Go).</p>
    <div id="pc-moe-catalog">${pcCatalogHtml(PC_MOE_MODELS)}</div>
    <label class="field"><span>Autre modèle Ollama (nom exact, ex. gemma3:12b)</span><div class="row">
      <input type="text" data-custompull placeholder="nom:taille" spellcheck="false">
      <button class="btn" type="button" data-custompullbtn>Télécharger</button></div></label>
    <div id="pc-custom-catalog">${pcCatalogHtml(pcCustomList())}</div>
  </div>`;

  if (isAndroid) {
    const ram = state.phone.ramMb ? ` (${(state.phone.ramMb / 1024).toFixed(1).replace('.', ',')} Go de RAM détectés)` : '';
    html += `<div class="section"><h3>Téléphone (hors ligne)</h3>
      <p class="hint">Les modèles sont téléchargés une fois, puis tout marche sans réseau${ram}. Garde l’appli ouverte pendant le téléchargement.</p>
      <label class="field"><span>Modèle Chat</span><select data-phonemodel="chat">${phoneModelOptions('chat')}</select></label>
      <label class="field"><span>Modèle Code</span><select data-phonemodel="code">${phoneModelOptions('code')}</select></label>
      <label class="field"><span>Mémoire de conversation (contexte)</span>
        <select data-phonectx>${[2048, 4096, 8192].map((n) => `<option ${n === s.phoneCtx ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <div id="phone-catalog">${phoneCatalogHtml()}</div>
      <label class="field"><span>Autre modèle GGUF (lien direct « resolve » Hugging Face)</span><div class="row">
        <input type="url" data-customurl placeholder="https://huggingface.co/…/resolve/main/…gguf" spellcheck="false">
        <button class="btn" type="button" data-customdl>Ajouter</button></div></label>
    </div>`;
  }

  if (isAndroid) {
    html += `<div class="section"><h3>Partager avec les autres applis</h3>
      <p class="hint">Les autres applis du téléphone (par exemple <b>Mon Budget</b>) peuvent utiliser le modèle Chat ci-dessus, sans le retélécharger, à l'adresse <code>http://127.0.0.1:11434</code> (même fonctionnement qu'Ollama). Accessible uniquement depuis ce téléphone. Une notification reste affichée tant que c'est actif.</p>
      <label class="field row"><input type="checkbox" data-localserver ${s.localServer ? 'checked' : ''}> <span>Activer le serveur local</span></label>
      <div class="row"><span class="pill" id="srv-status">…</span></div>
    </div>`;
  }

  html += genSection('chat') + genSection('code');
  html += `<div class="section"><h3>Données</h3>
    <p class="hint">Les conversations sont enregistrées uniquement sur cet appareil.</p>
    <button class="btn danger" type="button" data-wipe>Effacer toutes les conversations</button></div>
    <div class="section"><p class="hint">IA Locale 1.1 — Ollama sur PC, llama.cpp sur Android.</p></div>`;

  body.innerHTML = html;
  testPc(false);
  renderLoaded();
  renderOllamaConfig();
  if (isAndroid) refreshServerPill();
}

/* ---------- Mémoire du PC (modèles chargés) ---------- */

async function renderLoaded() {
  const box = $('#pc-loaded');
  if (!box) return;
  const list = state.probe.ok ? await ollamaPs(state.settings.pcUrl) : null;
  if (!$('#pc-loaded')) return;
  if (list === null) { box.innerHTML = '<span class="hint">PC injoignable.</span>'; return; }
  if (!list.length) { box.innerHTML = '<span class="hint">Aucun modèle chargé : la mémoire est libre.</span>'; return; }
  box.innerHTML = list.map((m) => {
    const gpu = m.size ? Math.round((100 * m.sizeVram) / m.size) : 0;
    const where = gpu >= 100 ? '100 % GPU' : `${gpu} % GPU / ${100 - gpu} % CPU`;
    return `<div class="row loaded-row"><span class="pill ok">${escapeHtml(m.name)}</span><span class="hint">${fmtSize(m.size)} · ${where}</span>` +
      `<button class="btn" type="button" data-unload="${escapeHtml(m.name)}">Libérer</button></div>`;
  }).join('') + (list.length > 1 ? '<button class="btn" type="button" data-unloadall>Tout libérer</button>' : '');
}

/* ---------- Réglages d'Ollama (version Windows sans installation) ---------- */

const launcherToken = document.querySelector('meta[name="ialocale-token"]')?.content || '';

async function launcherApi(method, body) {
  const res = await fetch('/local/ollama-config', {
    method,
    headers: { 'X-IALocale-Token': launcherToken, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.error) throw new Error(j.error || `erreur ${res.status}`);
  return j;
}

async function renderOllamaConfig() {
  const box = $('#ollama-config');
  if (!box || !launcherToken) return;
  let c;
  try { c = await launcherApi('GET'); } catch { return; }
  const timeouts = [['5m', '5 minutes (défaut)'], ['15m', '15 minutes'], ['30m', '30 minutes'], ['60m', '1 heure']];
  const cur = c.loadTimeout || '5m';
  box.innerHTML = `<div class="field"><h3 style="margin:14px 0 0">Réglages d’Ollama sur ce PC</h3>
    <label class="field"><span>Délai maximum de chargement d’un modèle (allonge-le pour les très gros, ex. gpt-oss 120B)</span>
      <select data-cfg-timeout>${timeouts.map(([v, l]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${l}</option>`).join('')}
      ${timeouts.some(([v]) => v === cur) ? '' : `<option value="${escapeHtml(cur)}" selected>${escapeHtml(cur)}</option>`}</select></label>
    <label class="field"><span>Dossier des modèles (vide = dossier par défaut d’Ollama)</span>
      <input type="text" data-cfg-models value="${escapeHtml(c.models || '')}" placeholder="ex. D:\\Ollama\\models" spellcheck="false"></label>
    <p class="hint">Changer de dossier ne déplace pas les modèles déjà téléchargés : ils resteront dans l’ancien (le script liberer-place-C peut les déplacer).</p>
    <div class="row"><button class="btn primary" type="button" data-cfg-save>Enregistrer et redémarrer Ollama</button><span class="pill" id="cfg-status" hidden></span></div></div>`;
}

async function saveOllamaConfig(btn) {
  const status = $('#cfg-status');
  const models = $('[data-cfg-models]').value.trim();
  if (models && !/^[A-Za-z]:\\/.test(models)) { flash('Le dossier doit être un chemin complet, par exemple D:\\Ollama\\models'); return; }
  btn.disabled = true;
  status.hidden = false; status.className = 'pill'; status.textContent = 'redémarrage d’Ollama…';
  try {
    await launcherApi('POST', { loadTimeout: $('[data-cfg-timeout]').value, models });
    // laisse Ollama redémarrer
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      if (await pcReachable(true)) break;
    }
    status.className = 'pill ' + (state.probe.ok ? 'ok' : 'bad');
    status.textContent = state.probe.ok ? 'enregistré, Ollama redémarré' : 'enregistré, mais Ollama ne répond pas encore';
    await loadPcModels();
  } catch (e) {
    status.className = 'pill bad'; status.textContent = e.message || String(e);
  }
  btn.disabled = false;
  refreshEngine(true);
}

async function loadPcModels() {
  try {
    state.pcModels = await ollamaListModels(state.settings.pcUrl);
  } catch {
    state.pcModels = [];
  }
}

async function loadPhoneModels() {
  if (!isAndroid) return;
  try {
    state.phone = await deviceStatus();
  } catch {
    state.phone = { models: [], loaded: null, ramMb: 0 };
  }
}

async function testPc(rerender = true) {
  const pill = $('#pc-status');
  if (pill) { pill.textContent = 'test…'; pill.className = 'pill'; }
  const ok = await pcReachable(true);
  if (ok) await loadPcModels();
  const p = $('#pc-status');
  if (p) {
    p.textContent = ok ? `connecté · Ollama ${state.probe.version}` : 'injoignable';
    p.className = 'pill ' + (ok ? 'ok' : 'bad');
  }
  if (rerender && $('#settings').getAttribute('aria-hidden') === 'false') rerenderSettingsKeepScroll();
  refreshEngine();
}

function rerenderSettingsKeepScroll() {
  const body = $('#settings-body');
  const y = body.scrollTop;
  renderSettings();
  body.scrollTop = y;
}

function updateProgress(key) {
  const card = document.querySelector(`.model-card[data-key="${CSS.escape(key)}"] .prog`);
  if (card) card.innerHTML = progressHtml(key);
}

/** Explique en clair les erreurs d'Ollama pendant un téléchargement. */
function pullErrorText(msg) {
  const m = String(msg || '');
  if (/412|newer version/i.test(m)) {
    const v = state.probe.version ? ` (version ${state.probe.version})` : '';
    return `Ton Ollama${v} est trop ancien pour ce modèle. Mets-le à jour depuis ollama.com/download (il garde tes modèles), puis relance le téléchargement.`;
  }
  if (/file does not exist|manifest unknown|not found|404/i.test(m)) {
    return 'Ce nom n’existe pas sur ollama.com/library. Vérifie l’orthographe et la taille (ex. lfm3-omni:2b-q4_K_M).';
  }
  if (/no space|disk/i.test(m)) return 'Plus assez de place sur le disque des modèles.';
  if (/Failed to fetch|NetworkError|network/i.test(m)) return 'Connexion à Ollama perdue pendant le téléchargement. Relance : il reprendra où il s’est arrêté.';
  return m;
}

async function pullPc(model) {
  model = String(model || '').trim();
  if (!model) return;
  const key = 'pc:' + model;
  if (state.downloads[key]) { flash(`${model} est déjà en cours de téléchargement.`); return; }
  delete state.pcErrors[key];
  state.downloads[key] = { status: 'connexion à Ollama…', total: 0, completed: 0 };
  rerenderSettingsKeepScroll();
  let ok = false;
  try {
    let success = false;
    await ollamaPull(state.settings.pcUrl, model, (p) => {
      if (p.status === 'success') success = true;
      state.downloads[key] = { ...p, status: pullStatusText(p.status) };
      updateProgress(key);
    });
    await loadPcModels();
    ok = success || state.pcModels.some((m) => m.name === model || m.name === model + ':latest');
    if (!ok) throw new Error('Le téléchargement s’est arrêté avant la fin. Relance : il reprendra où il s’est arrêté.');
    flash(`${model} est installé.`);
  } catch (e) {
    state.pcErrors[key] = pullErrorText(e?.message || e);
    flash(`${model} : ${state.pcErrors[key]}`);
  }
  delete state.downloads[key];
  if (ok) await loadPcModels();
  rerenderSettingsKeepScroll();
}

function pullStatusText(st) {
  if (!st) return 'préparation…';
  if (st === 'pulling manifest') return 'lecture de la fiche du modèle…';
  if (/^pulling /.test(st)) return 'téléchargement…';
  if (/verifying/.test(st)) return 'vérification du fichier…';
  if (/writing manifest/.test(st)) return 'enregistrement…';
  if (st === 'success') return 'terminé';
  return st;
}

async function downloadPhone(url, file) {
  const key = 'ph:' + file;
  if (state.downloads[key]) return;
  state.downloads[key] = { status: 'connexion…', total: 0, completed: 0 };
  rerenderSettingsKeepScroll();
  try {
    await deviceDownload(url, file, (e) => {
      state.downloads[key] = { total: e.total, completed: e.received };
      updateProgress(key);
    });
    // premier modèle téléchargé : on le sélectionne automatiquement
    for (const mode of ['chat', 'code']) {
      const want = state.settings.phoneModel[mode];
      const haveWanted = (await deviceStatus()).models.some((x) => x.file === want);
      if (!haveWanted) state.settings.phoneModel[mode] = file;
    }
    saveSettings(state.settings);
    if (!PHONE_MODELS.some((m) => m.file === file)) flash(`${file} est téléchargé. Choisis-le dans « Modèle Chat » ou « Modèle Code ».`);
  } catch (e) {
    const msg = e?.message || String(e);
    if (!/annul/i.test(msg)) flash(`Téléchargement impossible : ${msg}`);
  }
  delete state.downloads[key];
  await loadPhoneModels();
  rerenderSettingsKeepScroll();
  refreshEngine();
}

function bindSettings() {
  const body = $('#settings-body');
  const s = state.settings;
  const save = () => { saveSettings(s); refreshEngine(); };

  body.addEventListener('click', async (ev) => {
    const t = ev.target.closest('button');
    if (!t) return;
    if (t.closest('[data-seg="priority"]')) {
      s.priority = t.dataset.v; save(); rerenderSettingsKeepScroll(); return;
    }
    if (t.hasAttribute('data-test')) { testPc(true); return; }
    if (t.hasAttribute('data-startollama')) {
      t.disabled = true; t.textContent = 'Démarrage…';
      await desktop.startOllama();
      setTimeout(() => testPc(true), 2500);
      return;
    }
    if (t.hasAttribute('data-getollama')) {
      desktop.openExternal(desktop.platform === 'linux' ? 'https://ollama.com/download/linux' : 'https://ollama.com/download/windows');
      return;
    }
    if (t.dataset.pull) { pullPc(t.dataset.pull); return; }
    if (t.dataset.unload || t.hasAttribute('data-unloadall')) {
      t.disabled = true;
      try {
        const names = t.dataset.unload ? [t.dataset.unload] : (await ollamaPs(s.pcUrl)).map((m) => m.name);
        for (const n of names) await ollamaUnload(s.pcUrl, n);
      } catch (e) { flash(`Impossible de libérer : ${e.message || e}`); }
      renderLoaded();
      return;
    }
    if (t.dataset.delpc) {
      if (!confirm(`Supprimer ${t.dataset.delpc} du PC ? Il faudra le retélécharger pour s’en resservir.`)) return;
      try { await ollamaUnload(s.pcUrl, t.dataset.delpc).catch(() => {}); await ollamaDelete(s.pcUrl, t.dataset.delpc); }
      catch (e) { flash(`Suppression impossible : ${e.message || e}`); }
      await loadPcModels();
      rerenderSettingsKeepScroll();
      return;
    }
    if (t.hasAttribute('data-cfg-save')) { saveOllamaConfig(t); return; }
    if (t.hasAttribute('data-custompullbtn')) {
      let name = $('[data-custompull]', body).value.trim();
      // accepte aussi « ollama run nom », « ollama pull nom » ou un lien ollama.com/library/nom
      name = name.replace(/^ollama\s+(run|pull)\s+/i, '').replace(/^https?:\/\/(www\.)?ollama\.com\/(library\/)?/i, '').split(/[\s?#]/)[0];
      if (!name) { flash('Écris le nom du modèle, par exemple lfm3-omni:2b-q4_K_M'); return; }
      $('[data-custompull]', body).value = '';
      pullPc(name);
      return;
    }
    if (t.dataset.dl) {
      const m = PHONE_MODELS.find((x) => x.file === t.dataset.dl);
      if (m) downloadPhone(m.url, m.file);
      return;
    }
    if (t.hasAttribute('data-customdl')) {
      let url = $('[data-customurl]', body).value.trim();
      // un lien « blob » (page du fichier) est converti en lien direct « resolve »
      url = url.replace(/^(https:\/\/huggingface\.co\/[^/]+\/[^/]+)\/blob\//, '$1/resolve/');
      let file = '';
      try { file = decodeURIComponent(url.split('?')[0].split('#')[0].split('/').pop() || ''); } catch { file = ''; }
      if (!/^https:\/\//.test(url) || !/\.gguf$/i.test(file)) { flash('Il faut un lien direct https vers un fichier .gguf (bouton « download » sur Hugging Face).'); return; }
      if (!/^[A-Za-z0-9._+-]+\.gguf$/.test(file)) { flash('Nom de fichier non pris en charge : ' + file); return; }
      if (/^mmproj/i.test(file)) { flash('Ce fichier « mmproj » sert seulement aux images/au son : il faut le fichier du modèle lui-même.'); return; }
      if (state.phone.models.some((f) => f.file === file)) { flash('Ce modèle est déjà sur le téléphone.'); return; }
      if (state.downloads['ph:' + file]) { flash('Ce modèle est déjà en cours de téléchargement.'); return; }
      if (/(^|[-_.])(b?f16|f32)\./i.test(file) &&
          !confirm('Ce fichier est en pleine précision (F16) : il est environ 3 fois plus gros et plus lent qu’une version Q4_K_M, pour une qualité presque identique. Le télécharger quand même ?')) return;
      $('[data-customurl]', body).value = '';
      flash('Téléchargement lancé : ' + file + ' (la progression s’affiche dans la liste au-dessus).');
      downloadPhone(url, file);
      return;
    }
    if (t.dataset.cancel) { deviceCancelDownload(t.dataset.cancel); return; }
    if (t.dataset.rm) {
      if (!confirm(`Supprimer ${phoneModelLabel(t.dataset.rm)} du téléphone ?`)) return;
      await deviceDelete(t.dataset.rm);
      await loadPhoneModels();
      rerenderSettingsKeepScroll();
      return;
    }
    if (t.dataset.resetsys) {
      resetSystemPrompt(s, t.dataset.resetsys); save(); rerenderSettingsKeepScroll(); return;
    }
    if (t.hasAttribute('data-wipe')) {
      if (!confirm('Effacer toutes les conversations ?')) return;
      state.convs = [];
      persist();
      startNew(state.mode);
      openSettings(false);
    }
  });

  body.addEventListener('input', (ev) => {
    const t = ev.target;
    if (t.dataset.temp) {
      s.temperature[t.dataset.temp] = parseFloat(t.value);
      const l = body.querySelector(`[data-temp-label="${t.dataset.temp}"]`);
      if (l) l.textContent = t.value;
      save();
    } else if (t.dataset.system) {
      s.system[t.dataset.system] = t.value; save();
    }
  });

  body.addEventListener('change', (ev) => {
    const t = ev.target;
    if (t.hasAttribute('data-pcurl')) {
      s.pcUrl = t.value.trim().replace(/\/+$/, '') || 'http://localhost:11434';
      if (!/^https?:\/\//.test(s.pcUrl)) s.pcUrl = 'http://' + s.pcUrl;
      if (!/:\d+$/.test(s.pcUrl.replace(/^https?:\/\//, ''))) s.pcUrl += ':11434';
      t.value = s.pcUrl;
      save(); testPc(true);
    } else if (t.dataset.pcmodel) { s.pcModel[t.dataset.pcmodel] = t.value; save(); }
    else if (t.dataset.phonemodel) {
      s.phoneModel[t.dataset.phonemodel] = t.value; save();
      if (t.dataset.phonemodel === 'chat' && s.localServer) deviceServerModel(t.value).catch(() => {});
    }
    else if (t.hasAttribute('data-localserver')) {
      s.localServer = t.checked; save();
      applyLocalServer().then(refreshServerPill);
    }
    else if (t.hasAttribute('data-pcctx')) { s.pcCtx = parseInt(t.value, 10); save(); }
    else if (t.hasAttribute('data-keepalive')) { s.keepAlive = t.value; save(); }
    else if (t.hasAttribute('data-phonectx')) { s.phoneCtx = parseInt(t.value, 10); save(); }
    else if (t.dataset.think) { s.think[t.dataset.think] = t.checked; save(); }
    else if (t.dataset.maxtok) {
      s.maxTokens[t.dataset.maxtok] = Math.max(128, parseInt(t.value, 10) || 2048); save();
    }
  });
}

/* ---------- Serveur local pour les autres applis ---------- */

async function applyLocalServer() {
  if (!isAndroid) return;
  const s = state.settings;
  try {
    if (s.localServer) {
      const r = await deviceServerStart(s.phoneModel.chat, s.phoneCtx);
      if (r && r.error) alert(r.error);
    } else {
      await deviceServerStop();
    }
  } catch (e) {
    alert(e.message || String(e));
  }
}

async function refreshServerPill() {
  const pill = document.getElementById('srv-status');
  if (!pill) return;
  try {
    const st = await deviceServerStatus();
    pill.textContent = st.running ? `Actif · 127.0.0.1:${st.port}` : st.error ? `Arrêté · ${st.error}` : 'Arrêté';
    pill.className = 'pill' + (st.running ? ' ok' : '');
  } catch {
    pill.textContent = 'Indisponible';
  }
}

/* ---------- Pièces jointes ---------- */

const fmtBytes = (b) => (b >= 1e6 ? (b / 1e6).toFixed(1).replace('.', ',') + ' Mo' : b >= 1e3 ? Math.round(b / 1e3) + ' Ko' : b + ' o');

let flashTimer = null;
function flash(msg) {
  let el = document.getElementById('flash');
  if (!el) {
    el = document.createElement('div');
    el.id = 'flash';
    el.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:30;max-width:min(560px,92vw);' +
      'background:var(--bg-3);border:1px solid var(--line);border-radius:12px;padding:10px 14px;font-size:14px;box-shadow:0 6px 24px rgba(0,0,0,.35)';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { el.hidden = true; }, 6000);
}

function renderAttachments() {
  const box = $('#attachments');
  box.hidden = state.pending.length === 0;
  box.innerHTML = state.pending.map((f) => {
    const icon = f.kind === 'image' && f.thumb ? `<img src="${f.thumb}" alt="">` : `<span>${f.status === 'error' ? '⚠️' : '📎'}</span>`;
    const info = f.status === 'reading' ? (f.progress || 'lecture…')
      : f.status === 'error' ? escapeHtml(f.error)
      : f.kind === 'image' ? 'image' : `${(f.text.length).toLocaleString('fr-FR')} car.`;
    return `<span class="chip${f.status === 'error' ? ' err' : ''}" data-id="${f.id}">${icon}<span class="n">${escapeHtml(f.name)}</span>` +
      `<span class="s">${info}</span><button type="button" aria-label="Retirer">✕</button></span>`;
  }).join('');
}

async function addFiles(list) {
  const files = [...(list || [])];
  if (!files.length) return;
  for (const file of files) {
    const item = { id: ++attachSeq, name: file.name || 'fichier', size: file.size, kind: 'text', status: 'reading' };
    state.pending.push(item);
    renderAttachments();
    try {
      const r = await readAttachment(file, (p, n) => { item.progress = `page ${p}/${n}`; renderAttachments(); });
      Object.assign(item, r, { status: 'ready' });
      if (item.kind !== 'image' && !item.text.trim()) throw new Error('fichier vide');
    } catch (err) {
      item.status = 'error';
      item.error = err?.message || String(err);
    }
    renderAttachments();
  }
}

/* ---------- Démarrage ---------- */

function autosize() {
  const ta = $('#input');
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight, window.innerHeight * 0.4) + 'px';
}

function bind() {
  document.querySelectorAll('.mode-btn').forEach((b) => b.addEventListener('click', () => {
    if (!state.busy) setMode(b.dataset.mode);
  }));

  const input = $('#input');
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => {
    // Entrée = envoyer sur ordinateur ; Maj+Entrée = nouvelle ligne.
    if (e.key === 'Enter' && !e.shiftKey && !isAndroid && !e.isComposing) {
      e.preventDefault();
      $('#composer').requestSubmit();
    }
  });
  $('#composer').addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.busy) { state.abort?.abort(); return; }
    const text = input.value;
    if (!text.trim() && !state.pending.some((f) => f.status === 'ready')) return;
    const saved = text;
    input.value = '';
    autosize();
    send(text).then((ok) => { if (!ok && !input.value) { input.value = saved; autosize(); } });
  });

  // fichiers : trombone, glisser-déposer, coller
  $('#attach').addEventListener('click', () => $('#file-input').click());
  $('#file-input').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  $('#attachments').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const id = +b.closest('.chip').dataset.id;
    state.pending = state.pending.filter((f) => f.id !== id);
    renderAttachments();
  });
  let dragDepth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  document.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('#dropzone').hidden = false; });
  document.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  document.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('#dropzone').hidden = true; });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    $('#dropzone').hidden = true;
    addFiles(e.dataTransfer.files);
  });
  input.addEventListener('paste', (e) => {
    const files = e.clipboardData?.files;
    if (files && files.length) { e.preventDefault(); addFiles(files); }
  });

  $('#messages').addEventListener('click', (e) => {
    const tip = e.target.closest('.tip');
    if (tip) { input.value = tip.textContent + (tip.textContent.endsWith(':') ? '\n' : ''); autosize(); input.focus(); return; }
    const copy = e.target.closest('.copy');
    if (copy) { copyText(copy.closest('.code').querySelector('code').textContent, copy); return; }
    const act = e.target.closest('[data-act]');
    if (act) {
      const i = +act.closest('.msg').dataset.i;
      const m = currentConv()?.messages[i];
      if (act.dataset.act === 'copy' && m) copyText(m.content, act);
      if (act.dataset.act === 'retry') retry();
    }
  });

  $('#btn-drawer').addEventListener('click', () => openDrawer(true));
  $('#btn-new').addEventListener('click', () => { if (!state.busy) { startNew(state.mode); openDrawer(false); input.focus(); } });
  $('#drawer').addEventListener('click', (e) => {
    if (e.target.hasAttribute('data-close')) { openDrawer(false); return; }
    const row = e.target.closest('.conv');
    if (!row) return;
    if (e.target.closest('.del')) {
      if (state.busy && row.dataset.id === state.current) return;
      state.convs = state.convs.filter((c) => c.id !== row.dataset.id);
      if (state.current === row.dataset.id) {
        const next = state.convs.find((c) => c.mode === state.mode);
        if (next) state.current = next.id; else startNew(state.mode);
      }
      persist();
      renderConvList();
      renderMessages();
      return;
    }
    if (!state.busy) { openConv(row.dataset.id); openDrawer(false); }
  });

  $('#btn-settings').addEventListener('click', () => openSettings(true));
  $('#engine-badge').addEventListener('click', () => openSettings(true));
  $('#settings').addEventListener('click', (e) => { if (e.target.closest('[data-close]')) openSettings(false); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { openSettings(false); openDrawer(false); }
  });
  bindSettings();

  // Quand l'appli revient au premier plan, on revérifie si le PC est joignable.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshEngine(true);
  });
}

async function init() {
  bind();
  const mode = state.settings.lastMode === 'code' ? 'code' : 'chat';
  const last = state.convs.find((c) => c.mode === mode && c.messages.length === 0) || state.convs.find((c) => c.mode === mode);
  if (last) state.current = last.id;
  else { const c = newConversation(mode); state.convs.unshift(c); state.current = c.id; }
  setMode(mode, { keepConv: true });
  renderMessages();

  if (desktop) {
    // Sur Windows : on lance Ollama s'il est installé mais pas démarré.
    if (!(await pcReachable(true))) {
      await desktop.startOllama();
      await new Promise((r) => setTimeout(r, 2500));
    }
  }
  await Promise.all([loadPhoneModels(), refreshEngine(true)]);
  if (isAndroid && state.settings.localServer) applyLocalServer();
  if (state.probe.ok) loadPcModels();
}

init();
