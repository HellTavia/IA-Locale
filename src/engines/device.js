// Moteur « téléphone » : llama.cpp compilé dans l'appli Android,
// exposé par le plugin natif LocalLlm (voir android-native/).
import { Capacitor, registerPlugin } from '@capacitor/core';

const LocalLlm = registerPlugin('LocalLlm');

export const hasDevice = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

export async function deviceStatus() {
  return LocalLlm.status(); // { models: [{file,size}], loaded, ramMb }
}

export async function deviceDownload(url, file, onProgress) {
  const sub = await LocalLlm.addListener('download', (e) => {
    if (e.file === file) onProgress(e);
  });
  try {
    await LocalLlm.download({ url, file });
  } finally {
    sub.remove();
  }
}

// Serveur local compatible Ollama (127.0.0.1:11434) pour les autres applis du téléphone (ex. Mon Budget)
export const deviceServerStart = (model, nCtx) => LocalLlm.startServer({ model, nCtx });
export const deviceServerStop = () => LocalLlm.stopServer();
export const deviceServerStatus = () => LocalLlm.serverStatus();
export const deviceServerModel = (model) => LocalLlm.setServerModel({ model });

export const deviceCancelDownload = (file) => LocalLlm.cancelDownload({ file });
export const deviceDelete = (file) => LocalLlm.remove({ file });

/**
 * Sépare la partie « réflexion » (<think>…</think>) du texte, au fil de l'eau.
 */
function thinkSplitter(onDelta) {
  let mode = 'start'; // start | think | answer
  let pending = '';
  const push = (piece) => {
    pending += piece;
    for (;;) {
      if (mode === 'start') {
        const t = pending.trimStart();
        if (t.length < 7 && '<think>'.startsWith(t)) return; // attend la suite
        if (t.startsWith('<think>')) { pending = t.slice(7); mode = 'think'; continue; }
        mode = 'answer';
      }
      if (mode === 'think') {
        const end = pending.indexOf('</think>');
        if (end >= 0) {
          onDelta({ thinking: pending.slice(0, end), content: '' });
          pending = pending.slice(end + 8).replace(/^\s+/, '');
          mode = 'answer';
          continue;
        }
        // garde de côté une éventuelle balise coupée en deux
        const keep = Math.max(0, pending.length - 8);
        if (keep) { onDelta({ thinking: pending.slice(0, keep), content: '' }); pending = pending.slice(keep); }
        return;
      }
      if (pending) { onDelta({ content: pending, thinking: '' }); pending = ''; }
      return;
    }
  };
  const end = () => {
    if (!pending) return;
    if (mode === 'think') onDelta({ thinking: pending, content: '' });
    else onDelta({ content: pending, thinking: '' });
    pending = '';
  };
  return { push, end };
}

export async function deviceChat({ file, nCtx, messages, temperature, maxTokens, think, signal, onDelta }) {
  await LocalLlm.load({ file, nCtx });
  const split = thinkSplitter(onDelta);
  const sub = await LocalLlm.addListener('token', (e) => split.push(e.text || ''));
  const onAbort = () => LocalLlm.stop();
  signal?.addEventListener('abort', onAbort);
  try {
    const r = await LocalLlm.generate({
      roles: messages.map((m) => m.role),
      contents: messages.map((m) => m.content),
      temperature,
      maxTokens,
      think: !!think,
    });
    split.end(); // vide le tampon
    return { tokens: r.tokens || 0, tps: r.tps || 0, promptMs: r.promptMs || 0 };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    sub.remove();
  }
}
