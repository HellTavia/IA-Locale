// Client Ollama (PC). Les requêtes POST sont envoyées sans en-tête
// Content-Type : ce sont des « requêtes simples » pour le navigateur, donc
// pas de pré-vérification CORS. Ollama lit le JSON quand même.

const clean = (url) => (url || '').trim().replace(/\/+$/, '');

async function withTimeout(promise, ms, ctrl) {
  const t = setTimeout(() => ctrl.abort(), ms);
  try { return await promise; } finally { clearTimeout(t); }
}

export async function ollamaVersion(baseUrl, ms = 2500) {
  const ctrl = new AbortController();
  try {
    const res = await withTimeout(fetch(clean(baseUrl) + '/api/version', { signal: ctrl.signal }), ms, ctrl);
    if (!res.ok) return null;
    const j = await res.json();
    return j.version || '?';
  } catch {
    return null;
  }
}

export async function ollamaListModels(baseUrl) {
  const res = await fetch(clean(baseUrl) + '/api/tags');
  if (!res.ok) throw new Error(`Ollama a répondu ${res.status}`);
  const j = await res.json();
  return (j.models || []).map((m) => ({ name: m.name, size: m.size }));
}

const capsCache = new Map();
async function capabilities(baseUrl, model) {
  const key = clean(baseUrl) + '|' + model;
  if (capsCache.has(key)) return capsCache.get(key);
  let caps = [];
  try {
    const res = await fetch(clean(baseUrl) + '/api/show', { method: 'POST', body: JSON.stringify({ model }) });
    if (res.ok) caps = (await res.json()).capabilities || [];
  } catch { /* ignoré */ }
  capsCache.set(key, caps);
  return caps;
}

/** Modèles chargés en mémoire : [{ name, size, sizeVram }] (pour la part GPU / CPU). */
export async function ollamaPs(baseUrl) {
  try {
    const res = await fetch(clean(baseUrl) + '/api/ps');
    if (!res.ok) return [];
    const j = await res.json();
    return (j.models || []).map((m) => ({ name: m.name || m.model, size: m.size || 0, sizeVram: m.size_vram || 0, expires: m.expires_at || '' }));
  } catch {
    return [];
  }
}

/** Le modèle Ollama accepte-t-il des images ? (capacité « vision ») */
export async function ollamaHasVision(baseUrl, model) {
  return (await capabilities(baseUrl, model)).includes('vision');
}

async function* ndjson(res) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) yield JSON.parse(line);
    }
  }
  if (buf.trim()) yield JSON.parse(buf);
}

async function errorText(res) {
  try {
    const j = await res.json();
    return j.error || res.statusText;
  } catch {
    return res.statusText;
  }
}

/**
 * Discussion en streaming.
 * onDelta({ content, thinking }) est appelé à chaque morceau reçu.
 */
export async function ollamaChat({ baseUrl, model, messages, temperature, numCtx, maxTokens, think, keepAlive, signal, onDelta }) {
  const body = {
    model,
    messages,
    stream: true,
    options: { temperature, num_ctx: numCtx, num_predict: maxTokens },
  };
  // durée pendant laquelle Ollama garde le modèle en mémoire après la réponse
  if (keepAlive !== undefined && keepAlive !== '') body.keep_alive = /^-?\d+$/.test(String(keepAlive)) ? Number(keepAlive) : keepAlive;
  const caps = await capabilities(baseUrl, model);
  if (caps.includes('thinking')) body.think = !!think;

  const res = await fetch(clean(baseUrl) + '/api/chat', { method: 'POST', body: JSON.stringify(body), signal });
  if (!res.ok) {
    const msg = await errorText(res);
    if (res.status === 404) throw new Error(`Le modèle « ${model} » n'est pas installé sur le PC. Télécharge-le dans les réglages.`);
    throw new Error(msg);
  }
  let stats = null;
  for await (const chunk of ndjson(res)) {
    if (chunk.error) throw new Error(chunk.error);
    const m = chunk.message || {};
    if (m.content || m.thinking) onDelta({ content: m.content || '', thinking: m.thinking || '' });
    if (chunk.done) {
      stats = {
        tokens: chunk.eval_count || 0,
        tps: chunk.eval_duration ? chunk.eval_count / (chunk.eval_duration / 1e9) : 0,
      };
    }
  }
  return stats;
}

/** Téléchargement d'un modèle sur le PC (ollama pull), avec progression. */
export async function ollamaPull(baseUrl, model, onProgress, signal) {
  const res = await fetch(clean(baseUrl) + '/api/pull', {
    method: 'POST', body: JSON.stringify({ model, stream: true }), signal,
  });
  if (!res.ok) throw new Error(await errorText(res));
  for await (const chunk of ndjson(res)) {
    if (chunk.error) throw new Error(chunk.error);
    onProgress({ status: chunk.status || '', total: chunk.total || 0, completed: chunk.completed || 0 });
  }
}

/** Retire un modèle de la mémoire (RAM et carte graphique) tout de suite. */
export async function ollamaUnload(baseUrl, model) {
  const res = await fetch(clean(baseUrl) + '/api/generate', { method: 'POST', body: JSON.stringify({ model, keep_alive: 0 }) });
  if (!res.ok) throw new Error(await errorText(res));
  try { await res.text(); } catch { /* ignoré */ }
}

/** Supprime un modèle téléchargé (libère l'espace disque). */
export async function ollamaDelete(baseUrl, model) {
  const res = await fetch(clean(baseUrl) + '/api/delete', { method: 'DELETE', body: JSON.stringify({ model }) });
  if (!res.ok) throw new Error(await errorText(res));
}
