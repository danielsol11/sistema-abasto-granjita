// Manual, synthetic-only capacity check. Not part of the automatic test suite.
// Run: node --expose-gc tests/benchmark-engine.mjs [rowCount]
import { analyze, generateDemo } from '../src/engine.mjs';
import { performance } from 'node:perf_hooks';

const count = Number(process.argv[2] || 250000);
if (!Number.isSafeInteger(count) || count < 1 || count > 2000000) throw new Error('Usa entre1y2000000 renglones sintéticos.');
const mb = value => Math.round(value / 1024 / 1024 * 10) / 10;
globalThis.gc?.();
const baseline = process.memoryUsage();
const demo = generateDemo(), catalog = Array.from({ length: 320 }, (_, i) => ({ code: `B${String(i).padStart(4, '0')}`, product: `Producto sintético ${i}` }));
const start = performance.now();
const records = Array.from({ length: count }, (_, i) => ({
  ...demo.records[i % demo.records.length], ...catalog[i % catalog.length],
  id: `benchmark:${i}`, sourceId: 'benchmark-sintetico', ticket: `N${Math.floor(i / 4)}`,
}));
globalThis.gc?.();
const prepared = process.memoryUsage();
const generationMs = performance.now() - start;
const timings = [];
for (const [name, filters] of [
  ['completo', {}],
  ['sucursal', { branch: '003', start: '2026-01-01', end: '2026-11-30' }],
  ['producto', { product: 'B0001' }],
]) {
  const begin = performance.now();
  const result = analyze(records, demo.calendar, filters);
  const elapsed = performance.now() - begin;
  if (name === 'completo' && result.summary.rows !== count) throw new Error('El análisis no conservó todos los renglones.');
  timings.push({ name, ms: Math.round(elapsed), rows: result.summary.rows, products: result.products.length, hourlyCells: result.hourly.length, heapAfterMB: mb(process.memoryUsage().heapUsed) });
}
globalThis.gc?.();
const settled = process.memoryUsage();
console.log(JSON.stringify({ synthetic: true, rows: count, generationMs: Math.round(generationMs), baselineHeapMB: mb(baseline.heapUsed), dataHeapMB: mb(prepared.heapUsed), settledHeapMB: mb(settled.heapUsed), rssMB: mb(settled.rss), timings }, null, 2));
