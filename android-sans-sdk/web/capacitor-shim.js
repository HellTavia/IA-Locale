// Remplace @capacitor/core dans l'APK compilé sans SDK : même API
// (Capacitor.isNativePlatform, registerPlugin) mais branchée sur le pont Java
// window.IALocaleNative (voir NativeBridge.java).
const native = window.IALocaleNative;
const pending = new Map();
const listeners = {};
let seq = 0;

window.__ialocale = {
  _resolve(id, ok, data) {
    const p = pending.get(String(id));
    if (!p) return;
    pending.delete(String(id));
    if (ok) p.res(data);
    else p.rej(new Error(typeof data === 'string' ? data : (data && data.message) || 'Erreur'));
  },
  _emit(event, data) {
    for (const f of (listeners[event] || []).slice()) {
      try { f(data); } catch (e) { console.error(e); }
    }
  },
};

export const Capacitor = {
  isNativePlatform: () => !!native,
  getPlatform: () => (native ? 'android' : 'web'),
};

export function registerPlugin() {
  return new Proxy({}, {
    get(_target, method) {
      if (method === 'then') return undefined; // ce n'est pas une promesse
      if (method === 'addListener') {
        return async (event, fn) => {
          (listeners[event] ||= []).push(fn);
          return { remove() { listeners[event] = (listeners[event] || []).filter((x) => x !== fn); } };
        };
      }
      return (args = {}) => new Promise((res, rej) => {
        if (!native) { rej(new Error('Pont natif absent')); return; }
        const id = String(++seq);
        pending.set(id, { res, rej });
        native.call(id, String(method), JSON.stringify(args ?? {}));
      });
    },
  });
}
