// Browser app config: where the demo record and its manifest live.
// Override by setting window.__WV_CONFIG__ before this module loads, or via
// the ?data=<dir> query parameter.
const q = new URLSearchParams(globalThis.location?.search ?? '');
const preset = globalThis.__WV_CONFIG__ ?? {};
export const config = {
  dataDir: q.get('data') ?? preset.dataDir ?? './data/',
  autoLoad: (q.get('load') ?? (preset.autoLoad === false ? '0' : '1')) !== '0',
};
