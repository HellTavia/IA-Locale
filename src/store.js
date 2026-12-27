import { DEFAULT_SETTINGS } from './models.js';

const SETTINGS_KEY = 'ialocale.settings.v1';
const CONV_KEY = 'ialocale.conversations.v1';

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

// Fusion profonde simple : les nouvelles clés par défaut apparaissent
// même si l'utilisateur a déjà des réglages enregistrés.
function merge(base, saved) {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return saved ?? base;
  const out = { ...base };
  for (const k of Object.keys(saved)) {
    out[k] = base && typeof base[k] === 'object' && !Array.isArray(base[k])
      ? merge(base[k], saved[k])
      : saved[k];
  }
  return out;
}

export function loadSettings() {
  return merge(structuredClone(DEFAULT_SETTINGS), read(SETTINGS_KEY, {}));
}

export function saveSettings(s) {
  write(SETTINGS_KEY, s);
}

export function resetSystemPrompt(settings, mode) {
  settings.system[mode] = DEFAULT_SETTINGS.system[mode];
}

export function loadConversations() {
  const list = read(CONV_KEY, []);
  return Array.isArray(list) ? list : [];
}

export function saveConversations(list) {
  // Si le stockage est plein, on retire les plus vieilles conversations.
  let copy = list.slice();
  while (!write(CONV_KEY, copy) && copy.length > 1) copy = copy.slice(0, -1);
  return copy;
}

export function newConversation(mode) {
  return {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    mode,
    title: '',
    created: Date.now(),
    updated: Date.now(),
    messages: [],
  };
}

export function titleFrom(text) {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  return t.length > 48 ? t.slice(0, 47) + '…' : t || 'Nouvelle conversation';
}
