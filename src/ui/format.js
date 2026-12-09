// Display formatting. Durations are derived from integer sample counts so
// no floating error accumulates across repeated reads.

export function fmtDuration(totalNs) {
  if (totalNs == null || !Number.isFinite(totalNs)) return '—';
  const ns = Math.round(Math.abs(totalNs));
  const sign = totalNs < 0 ? '-' : '';
  const h = Math.floor(ns / 3.6e12);
  const m = Math.floor((ns % 3.6e12) / 6e10);
  const s = Math.floor((ns % 6e10) / 1e9);
  const ms = Math.floor((ns % 1e9) / 1e6);
  const us = Math.floor((ns % 1e6) / 1e3);
  const parts = [];
  if (h) parts.push(`${h} h`);
  if (m) parts.push(`${m} min`);
  if (s) parts.push(`${s} s`);
  if (ms || (s && !h && !m)) parts.push(`${ms} ms`);
  if (us && !h && !m && !s) parts.push(`${us} µs`);
  if (!parts.length && ns === 0) return '0 µs';
  return sign + parts.join(' ');
}

export function fmtCount(n) {
  return Number.isFinite(n) ? Math.round(n).toLocaleString('zh-CN') : '—';
}

export function fmtInteger(n) {
  if (n == null) return '—';
  return typeof n === 'number' ? Math.round(n).toLocaleString('zh-CN') : String(n);
}

export function fmtSeconds(ns) {
  return ns == null ? '—' : `${(ns / 1e9).toFixed(6)} s`;
}
