import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateBackup } from '../src/backup.mjs';
import { generateDemo, inferMapping, normalizeRows, analyze } from '../src/engine.mjs';
import { parseCSV } from '../src/files.mjs';

function fixture() {
  return {
    version: 1,
    records: [{ id: 'sha256:abc:2', date: '2026-12-02', hour: 0, branch: '001', code: 'P001', product: 'Pierna', kg: 123.45, amount: 2345.67, unit: 'Caja', ticket: 'N001', sourceId: 'sha256:abc', lineId: '1' }],
    calendar: [{ id: 'c1', branch: '003', start: '2026-01-01', end: '2026-01-31', type: 'cierre', title: 'Cierre', note: 'Periodo confirmado.' }],
    sources: [{ name: 'ventas.csv', signature: 'sha256:abc', rows: 1, accepted: 1, size: 320, encoding: 'UTF-8', delimiter: ';' }],
    meta: { demo: false, importedAt: '2026-12-02T15:30:00.000Z' },
    filters: { branch: 'all', product: 'all', start: '2026-01-01', end: '2026-12-02', metric: 'kg', planningStart: '' },
    lastImport: { stats: { input: 1, accepted: 1, rejected: 0, excluded: 0, duplicates: 0 }, issues: [], warnings: [] },
  };
}

test('canonical backups round-trip with original identities and real midnight', () => {
  const original = fixture(), restored = validateBackup(JSON.parse(JSON.stringify(original)));
  assert.deepEqual(restored, original);
  assert.notEqual(restored.records, original.records);
  assert.notEqual(restored.records[0], original.records[0]);
});

test('real-mode export-shaped data round-trips quantity, measured UM and per-source import timestamp', () => {
  const parsed = parseCSV(readFileSync(new URL('./antecedentes_qa.csv', import.meta.url), 'utf8'));
  const normalized = normalizeRows(parsed.rows, inferMapping(parsed.headers), { sourceId: 'qa-source' });
  const original = {
    ...fixture(), records: normalized.records,
    sources: [{ name: 'antecedentes_qa.csv', signature: 'qa-source', rows: 5, accepted: 5, importedAt: '2026-12-04T16:30:00.123Z' }]
  };
  const restored = validateBackup(JSON.parse(JSON.stringify(original)));
  assert.deepEqual(restored, original);
  assert.equal(restored.records[0].measureUnit, 'kilogramo');
  assert.equal(restored.records[0].unit, 'Cj');
  assert.equal(restored.records[0].quantity, 76.78);
  assert.equal(restored.records[0].hour, 0);
  assert.equal(restored.sources[0].importedAt, '2026-12-04T16:30:00.123Z');
  const report = analyze(restored.records);
  assert.ok(Math.abs(report.summary.kg - 121.68) < 1e-9);
  assert.ok(Math.abs(report.summary.amount - 7818.87) < 1e-9);
  assert.equal(report.summary.operations, 3);
});

test('optional quantity accepts finite numbers and null without coercing malformed values', () => {
  for (const value of [null, 0, -3.5, 123.45]) {
    const raw = fixture(); raw.records[0].quantity = value;
    assert.equal(validateBackup(raw).records[0].quantity, value);
  }
  for (const value of ['76.78', NaN, Infinity, -Infinity, undefined, {}, []]) {
    const raw = fixture(); raw.records[0].quantity = value;
    assert.throws(() => validateBackup(raw), /cantidad.*número finito/);
  }
  const legacy = validateBackup(fixture());
  assert.equal(Object.hasOwn(legacy.records[0], 'quantity'), false);
});

test('optional measured unit is bounded text and stays absent in older backups', () => {
  for (const value of ['', 'kilogramo', 'x'.repeat(256)]) {
    const raw = fixture(); raw.records[0].measureUnit = value;
    assert.equal(validateBackup(raw).records[0].measureUnit, value);
  }
  for (const value of [null, 1, undefined, {}, 'x'.repeat(257)]) {
    const raw = fixture(); raw.records[0].measureUnit = value;
    assert.throws(() => validateBackup(raw), /unidad de la cantidad.*texto/);
  }
  assert.equal(Object.hasOwn(validateBackup(fixture()).records[0], 'measureUnit'), false);
});

test('per-source importedAt is optional and requires an actual ISO timestamp', () => {
  for (const value of ['2026-12-04T16:30:00.000Z', '2026-12-04T10:30:00-06:00']) {
    const raw = fixture(); raw.sources[0].importedAt = value;
    assert.equal(validateBackup(raw).sources[0].importedAt, value);
  }
  for (const value of [null, 1234, undefined, '2026-02-31T12:00:00Z', '2026-12-04T24:00:00Z', '2026-12-04T12:90:00Z', '2026-12-04', 'ayer']) {
    const raw = fixture(); raw.sources[0].importedAt = value;
    assert.throws(() => validateBackup(raw), /fecha de importación/);
  }
  assert.equal(Object.hasOwn(validateBackup(fixture()).sources[0], 'importedAt'), false);
});

test('synthetic demo with empty source list round-trips as demonstration', () => {
  const original = { version: 1, ...generateDemo(), sources: [], lastImport: null };
  assert.deepEqual(validateBackup(original), original);
});

test('invalid and noncanonical dates cannot replace the active dataset', () => {
  for (const value of ['2026-02-31', '02/12/2026', 46358, '2026-12-02T08:00:00Z', null]) {
    const raw = fixture(); raw.records[0].date = value;
    assert.throws(() => validateBackup(raw), /fecha real/);
  }
});

test('measures and hours are not coerced from strings or nonfinite values', () => {
  for (const [field, value] of [['kg', '123.45'], ['amount', '$2,345.67'], ['kg', NaN], ['amount', Infinity], ['hour', '08:00'], ['hour', 24], ['hour', -1], ['hour', 1.5]]) {
    const raw = fixture(); raw.records[0][field] = value;
    assert.throws(() => validateBackup(raw));
  }
  const absent = fixture(); absent.records[0].kg = null; absent.records[0].amount = null;
  assert.throws(() => validateBackup(absent), /no contiene kilos/);
  const negative = fixture(); negative.records[0].kg = -12; negative.records[0].amount = -400; negative.records[0].hour = null;
  assert.equal(validateBackup(negative).records[0].kg, -12);
});

test('branch aliases, empty identities and repeated record IDs are rejected', () => {
  const raw = fixture(); raw.records[0].branch = 'Corralito';
  assert.throws(() => validateBackup(raw), /sucursal/);
  const empty = fixture(); empty.records[0].sourceId = '';
  assert.throws(() => validateBackup(empty), /origen/);
  const duplicate = fixture(); duplicate.records.push({ ...duplicate.records[0] });
  assert.throws(() => validateBackup(duplicate), /identificadores.*repetidos/);
});

test('calendar validates actual dates, order, scope, type and unique IDs', () => {
  for (const extra of [{ start: '2026-02-31' }, { start: '2026-03-01', end: '2026-02-01' }, { branch: 'Granjita' }, { type: 'closed' }, { id: '' }, { title: 123 }]) {
    const raw = fixture(); Object.assign(raw.calendar[0], extra);
    assert.throws(() => validateBackup(raw));
  }
  const duplicate = fixture(); duplicate.calendar.push({ ...duplicate.calendar[0] });
  assert.throws(() => validateBackup(duplicate), /calendario.*repetidos/);
});

test('sources reject nulls, invalid counts and duplicate signatures', () => {
  for (const value of [null, { name: 'file', signature: '', rows: 1 }, { name: 'file', signature: 'a', rows: '1' }, { name: 'file', signature: 'a', rows: 1, accepted: 2 }, { name: 'file', signature: 'a', rows: -1 }]) {
    const raw = fixture(); raw.sources = [value]; assert.throws(() => validateBackup(raw));
  }
  const duplicate = fixture(); duplicate.sources.push({ ...duplicate.sources[0] });
  assert.throws(() => validateBackup(duplicate), /firma.*origen/);
});

test('demo flag and timestamps cannot be loosely coerced', () => {
  for (const value of ['false', 0, null]) { const raw = fixture(); raw.meta.demo = value; assert.throws(() => validateBackup(raw)); }
  for (const value of ['2026-02-31T12:00:00Z', '2026-12-02T24:00:00Z', 'not-a-date']) {
    const raw = fixture(); raw.meta.importedAt = value; assert.throws(() => validateBackup(raw));
  }
});

test('unknown and prototype-looking fields are stripped without pollution', () => {
  const raw = JSON.parse(JSON.stringify(fixture()));
  Object.defineProperty(raw, '__proto__', { value: { polluted: true }, enumerable: true });
  Object.defineProperty(raw.records[0], '__proto__', { value: { polluted: true }, enumerable: true });
  raw.constructor = { prototype: { polluted: true } };
  raw.records[0].admin = true; raw.meta.token = 'not-retained'; raw.sources[0].html = '<script>bad()</script>'; raw.filters.script = 'not-retained';
  const restored = validateBackup(raw);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(Object.hasOwn(restored, '__proto__'), false);
  assert.equal(Object.hasOwn(restored, 'constructor'), false);
  assert.equal(restored.records[0].admin, undefined);
  assert.equal(restored.meta.token, undefined);
  assert.equal(restored.sources[0].html, undefined);
  assert.equal(restored.filters.script, undefined);
});

test('invalid optional filters are omitted while the dataset survives', () => {
  const raw = fixture(); raw.filters = { branch: 'otra', product: 42, start: '2026-12-02', end: '2026-01-01', metric: 'inventario', planningStart: '2026-02-31' };
  const restored = validateBackup(raw);
  assert.equal(restored.filters, undefined);
  assert.equal(restored.records.length, 1);
});

test('version, lists and strings are bounded', () => {
  for (const extra of [{ version: 2 }, { records: [] }, { calendar: null }, { sources: {} }, { records: new Array(750001) }]) assert.throws(() => validateBackup({ ...fixture(), ...extra }));
  const long = fixture(); long.records[0].unit = 'x'.repeat(257);
  assert.throws(() => validateBackup(long), /caracteres/);
});
