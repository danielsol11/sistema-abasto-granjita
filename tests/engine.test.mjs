import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDate, parseHour, parseNumber, normalizeBranch, inferMapping, normalizeRows, analyze, filterRecords, mergeRecords, generateDemo } from '../src/engine.mjs';
import { parseCSV } from '../src/files.mjs';

const row = (extra = {}) => ({ fecha: '02/12/2026', sucursal: 'Corralito', codigo: 'A', producto: 'Pierna', kilos: '10.5', importe: '$1,050.00', hora: '09:32', folio: 'N1', ...extra });
const normalize = (rows, options) => normalizeRows(rows, inferMapping(Object.keys(rows[0] || {})), options);

test('dates reject rollover and preserve source date rather than timezone-shifting', () => {
  assert.equal(parseDate('2026-12-02T23:59:00-06:00'), '2026-12-02');
  assert.equal(parseDate('02/12/2026'), '2026-12-02');
  assert.equal(parseDate(45658), '2025-01-01');
  assert.equal(parseDate(44196, { date1904: true }), '2025-01-01');
  assert.equal(parseDate(0, { date1904: true }), '1904-01-01');
  assert.equal(parseDate('31/02/2026'), null);
  assert.equal(parseDate(''), null);
});

test('hours retain genuine midnight and never turn missing time into midnight', () => {
  assert.equal(parseHour(''), null);
  assert.equal(parseHour(undefined), null);
  assert.equal(parseHour(0), 0);
  assert.equal(parseHour(0.5), 12);
  assert.equal(parseHour('12:00 am'), 0);
  assert.equal(parseHour('1:45 p. m.'), 13);
  assert.equal(parseHour('24:00'), null);
  assert.equal(parseHour('10:78'), null);
});

test('localized money, negatives and malformed numeric inputs', () => {
  assert.equal(parseNumber('$1,234.50'), 1234.5);
  assert.equal(parseNumber('1.234,50'), 1234.5);
  assert.equal(parseNumber('123,45'), 123.45);
  assert.equal(parseNumber('1234,567'), 1234.567);
  assert.equal(parseNumber('(50.20)'), -50.2);
  assert.equal(parseNumber(''), null);
  assert.equal(parseNumber('0'), 0);
  assert.ok(Number.isNaN(parseNumber('100 kilos')));
  assert.ok(Number.isNaN(parseNumber('1.2.3')));
  assert.ok(Number.isNaN(parseNumber('1,2,3.40')));
  assert.ok(Number.isNaN(parseNumber('1.2.3,40')));
});

test('ambiguous Granjita is not silently mapped to a specific branch', () => {
  assert.equal(normalizeBranch('Granjita'), null);
  assert.equal(normalizeBranch('003 Granja Calle 7'), '003');
  assert.equal(normalizeBranch('Calpu'), '002');
  assert.equal(normalizeBranch(1), '001');
});

test('base aliases choose product code, description and branch correctly', () => {
  const raw = [{ fecha: '2026-02-02', producto: 'AB12', descripcion_sin_clasificacion: 'Pierna', cantidad: 2, um: 'CJ', importe: 100,
    codigo_producto_base: 'AB', sucursal_codigo: '003', sucursal_nombre: 'Granja Calle 7', hora: '08:10', folio_nota_de_venta: 'N-55' }];
  const result = normalize(raw);
  assert.equal(result.records[0].code, 'AB');
  assert.equal(result.records[0].product, 'Pierna');
  assert.equal(result.records[0].branch, '003');
  assert.equal(result.records[0].kg, null);
  assert.equal(result.records[0].unit, 'CJ');
  assert.equal(result.records[0].ticket, 'N-55');
});

const qaExport = () => parseCSV(readFileSync(new URL('./antecedentes_qa.csv', import.meta.url), 'utf8'));

test('real export structure maps SKU, description, commercial presentation and kilogram measure separately', () => {
  const parsed = qaExport();
  const mapping = inferMapping(parsed.headers);
  assert.equal(mapping.code, 'producto');
  assert.equal(mapping.product, 'descripcion');
  assert.equal(mapping.unit, 'clasificacion');
  assert.equal(mapping.measureUnit, 'um');
  assert.equal(mapping.quantity, 'cantidad');
  assert.equal(mapping.ticket, 'folio_nota_de_venta');
  const result = normalizeRows(parsed.rows, mapping, { sourceId: 'antecedentes-qa' });
  assert.equal(result.stats.accepted, 5);
  assert.equal(result.stats.rejected, 0);
  assert.equal(result.stats.missingKg, 0);
  assert.equal(result.stats.missingHour, 0);
  assert.equal(result.records[0].code, '9598');
  assert.equal(result.records[0].product, 'Pecho A/R(Cj)');
  assert.equal(result.records[0].unit, 'Cj');
  assert.equal(result.records[0].measureUnit, 'kilogramo');
  assert.equal(result.records[0].quantity, 76.78);
  assert.equal(result.records[0].kg, 76.78);
  assert.equal(result.records[0].hour, 0);
  const report = analyze(result.records);
  assert.ok(Math.abs(report.summary.kg - 121.68) < 1e-9);
  assert.ok(Math.abs(report.summary.amount - 7818.87) < 1e-9);
  assert.equal(report.summary.operations, 3);
  assert.equal(report.summary.products, 3);
  assert.deepEqual(new Set(report.products.map(product => product.code)), new Set(['9598', '9599', '9600']));
  assert.deepEqual(new Set(report.products.flatMap(product => product.units)), new Set(['Cj', 'Mesa', 'C']));
});

test('credit sales remain included and cancelled real-format lines are excluded', () => {
  const parsed = qaExport();
  const cancelled = { ...parsed.rows[0], cancelada: 'Sí', folio_nota_de_venta: 'QA-CANCELADA' };
  const result = normalizeRows([...parsed.rows, cancelled], inferMapping(parsed.headers));
  assert.equal(result.stats.accepted, 5);
  assert.equal(result.stats.excluded, 1);
  assert.equal(result.records.filter(record => record.ticket === 'QA-100').length, 2);
  assert.ok(Math.abs(analyze(result.records).summary.kg - 121.68) < 1e-9);
});

test('an omitted middle cell is rejected rather than repaired by shifting the export', () => {
  const parsed = qaExport();
  const values = parsed.headers.map(name => parsed.rows[0][name]);
  values.splice(parsed.headers.indexOf('comentarios'), 1);
  const malformed = Object.fromEntries(parsed.headers.map((name, index) => [name, values[index] ?? '']));
  const result = normalizeRows([malformed], inferMapping(parsed.headers));
  assert.equal(result.stats.accepted, 0);
  assert.equal(result.stats.rejected, 1);
  assert.ok(result.issues.some(issue => issue.field === 'quantity' && issue.severity === 'error'));
  assert.equal(malformed.cantidad, 'kilogramo');
});

test('a declared kilogram UM derives weight despite a commercial unit and an empty explicit kg cell', () => {
  const raw = [row({ kilos: '', cantidad: '12.75', clasificacion: 'Mesa', um: 'kilogramo' })];
  const result = normalize(raw);
  assert.equal(result.records[0].kg, 12.75);
  assert.equal(result.records[0].unit, 'Mesa');
  assert.equal(result.records[0].measureUnit, 'kilogramo');
  const box = normalize([row({ kilos: '', cantidad: 2, clasificacion: 'Cj', um: 'caja' })]);
  assert.equal(box.records[0].kg, null);
  assert.equal(box.records[0].quantity, 2);
});

test('import provenance and Excel1904 serials survive normalization', () => {
  const result = normalize([row({ fecha: 44196, __date1904: true, __sourceId: 'file-sha', __sourceRow: 29 })]);
  assert.equal(result.records[0].date, '2025-01-01');
  assert.equal(result.records[0].sourceId, 'file-sha');
  assert.equal(result.records[0].id, 'file-sha:29');
});

test('quantities never become kilograms for boxes or combos by default', () => {
  const raw = [row({ kilos: undefined, cantidad: 2, um: 'Combo' }), row({ kilos: undefined, cantidad: 3, um: 'kg' })];
  const mapping = inferMapping(Object.keys(raw[0]));
  delete mapping.kg;
  const result = normalizeRows(raw, mapping);
  assert.equal(result.records[0].kg, null);
  assert.equal(result.records[1].kg, 3);
  assert.equal(normalizeRows(raw, mapping, { quantityIsKg: true }).records[0].kg, 2);
  assert.equal(normalizeRows(raw, { ...mapping, kg: 'cantidad' }).records[0].kg, null);
});

test('malformed amounts and unknown dates/branches are rejected; negative returns retained', () => {
  const result = normalize([row(), row({ importe: 'hola' }), row({ sucursal: 'Granjita' }), row({ fecha: '99/12/2026' }), row({ kilos: '-3', importe: '-300', folio: 'R1' })]);
  assert.equal(result.stats.accepted, 2);
  assert.equal(result.stats.rejected, 3);
  assert.equal(result.records[1].kg, -3);
  assert.equal(result.records[1].amount, -300);
});

test('cancelled sales and explicit transfers do not inflate sales', () => {
  const result = normalize([row({ cancelada: 'Sí', tipo_venta: 'Venta' }), row({ cancelada: 'No', tipo_venta: 'Traspaso' }), row({ cancelada: 'No', tipo_venta: 'Mayoreo' })]);
  assert.equal(result.stats.excluded, 2);
  assert.equal(result.stats.accepted, 1);
});

test('safe duplicate key requires explicit ticket AND line; repeated legitimate items survive', () => {
  const withoutLine = normalize([row(), row()]);
  assert.equal(withoutLine.records.length, 2);
  const withLine = normalize([row({ id_linea: '1' }), row({ id_linea: '1' }), row({ id_linea: '2' })]);
  assert.equal(withLine.records.length, 2);
  assert.equal(withLine.stats.duplicates, 1);
  assert.equal(analyze(withLine.records).summary.operations, 1);
});

test('incomplete ticket coverage does not pretend to know the operation or client count', () => {
  const result = normalize([row(), row({ folio: '' })]);
  const summary = analyze(result.records).summary;
  assert.equal(summary.operations, null);
  assert.equal(summary.ticketCount, 1);
  assert.equal(summary.ticketRows, 1);
});

test('closures remain visible in actual totals but are excluded from patterns', () => {
  const records = normalize([row({ fecha: '2026-01-05', kilos: 10 }), row({ fecha: '2026-01-12', kilos: 30 })]).records;
  const calendar = [{ type: 'cierre', branch: '001', start: '2026-01-05', end: '2026-01-05' }];
  const result = analyze(records, calendar, { start: '2026-01-05', end: '2026-01-12', branch: '001' });
  assert.equal(result.summary.kg, 40);
  assert.equal(result.weekdays[0].avgKg, 30);
  assert.equal(result.quality.closedSalesRows, 1);
  assert.equal(result.coverage[0].closedDays, 1);
  assert.equal(result.coverage[0].missingDates, 6);
});

test('missing dates are not zero-sale denominators and missing hours are not midnight', () => {
  const records = normalize([row({ fecha: '2026-01-05', kilos: 10, hora: '' }), row({ fecha: '2026-01-19', kilos: 30, hora: '09:10' })]).records;
  const result = analyze(records, [], { start: '2026-01-01', end: '2026-01-31', branch: '001' });
  assert.equal(result.weekdays[0].days, 2);
  assert.equal(result.weekdays[0].avgKg, 20);
  assert.equal(result.hourly.find((h) => h.weekday === 0 && h.hour === 0).hasData, false);
  assert.equal(result.hourly.find((h) => h.weekday === 0 && h.hour === 9).avgKg, 30);
  assert.equal(result.quality.missingHourRows, 1);
});

test('different branches on the same date count separate observations and tickets', () => {
  const records = normalize([row({ fecha: '2026-01-05', kilos: 10 }), row({ fecha: '2026-01-05', sucursal: 'Calle 7', kilos: 30 })]).records;
  const result = analyze(records);
  assert.equal(result.summary.kg, 40);
  assert.equal(result.summary.operations, 2);
  assert.equal(result.weekdays[0].days, 2);
  assert.equal(result.weekdays[0].avgKg, 20);
});

test('filters preserve metric populations and product units', () => {
  const records = normalize([row({ fecha: '2025-12-01', um: 'Caja' }), row({ fecha: '2026-12-02', sucursal: 'Calle 7', um: 'Mesa' })]).records;
  assert.equal(filterRecords(records, { branch: '003', start: '2026-01-01', product: 'A' }).length, 1);
  assert.deepEqual(analyze(records).products[0].units, ['Caja', 'Mesa']);
  assert.equal(analyze(records, [], { branch: '002' }).summary.kg, null);
  assert.equal(filterRecords(records, { branch: 'desconocida' }).length, 0);
});

test('merging cross-file extracts preserves unidentifiable identical lines and flags conflicts', () => {
  const a = normalizeRows([row({ id_linea: '1' })], inferMapping(Object.keys(row({ id_linea: '1' }))), { sourceId: 'a' }).records;
  const b = normalizeRows([row({ id_linea: '1' }), row({ id_linea: '2' })], inferMapping(Object.keys(row({ id_linea: '1' }))), { sourceId: 'b' }).records;
  const merged = mergeRecords(a, b);
  assert.equal(merged.records.length, 2);
  assert.equal(merged.duplicates, 1);
  const c = normalizeRows([row({ id_linea: '1', kilos: 25 })], inferMapping(Object.keys(row({ id_linea: '1' }))), { sourceId: 'c' }).records;
  const conflicting = mergeRecords(a, c);
  assert.equal(conflicting.conflicts, 1);
  assert.equal(conflicting.records[0].kg, 10.5);
  const identicalA = normalizeRows([row()], inferMapping(Object.keys(row())), { sourceId: 'd' }).records;
  const identicalB = normalizeRows([row()], inferMapping(Object.keys(row())), { sourceId: 'e' }).records;
  assert.equal(mergeRecords(identicalA, identicalB).records.length, 2);
  assert.equal(mergeRecords(identicalA, identicalA).duplicates, 1);
});

test('references require three actual comparable weekdays and use a robust median', () => {
  const records = normalize(['2026-01-05', '2026-01-12', '2026-01-19'].map((date, i) => row({ fecha: date, kilos: [10, 12, 1000][i] }))).records;
  const result = analyze(records, [], { branch: '001', planningStart: '2026-01-26' });
  const monday = result.planning[0];
  assert.equal(monday.kg, 12);
  assert.equal(monday.samples, 3);
  assert.equal(result.planning[1].hasReference, false);
  const closed = analyze(records, [{ type: 'cierre', branch: '001', start: '2026-01-26', end: '2026-01-26' }], { branch: '001', planningStart: '2026-01-26' });
  assert.equal(closed.planning[0].closed, true);
  assert.equal(closed.planning[0].kg, null);
});

test('demo is deterministic, visibly synthetic, complete across three branches, and closure-aware', () => {
  const a = generateDemo(), b = generateDemo();
  assert.deepEqual(a, b);
  assert.equal(a.meta.synthetic, true);
  assert.ok(a.records.length > 10_000);
  assert.equal(new Set(a.records.map((r) => r.branch)).size, 3);
  assert.equal(a.records.filter((r) => r.branch === '003' && r.date.startsWith('2026-01')).length, 0);
  const result = analyze(a.records, a.calendar);
  assert.equal(result.quality.closedSalesRows, 0);
  assert.equal(result.quality.unobservedDays, 0);
  assert.ok(result.planning.every((p) => p.hasReference));
});

const EXPORT_HEADERS = ['origen', 'id', 'detalle_id', 'fecha', 'ticket', 'almacen_id', 'poliza_concepto', 'codigo', 'descripcion', 'linea', 'sublinea', 'subsublinea', 'cantidad', 'um', 'importe', 'iva', 'descuento', 'costo_venta', 'precio_venta', 'cancelado', 'almacen_nombre', 'creado', 'modificado', 'clasificacion', 'descripcion_sin_clasificacion', 'nombre_factura', 'dia', 'mes', 'periodo', 'fecha_sin_hora', 'dia_de_la_semana', 'semana', 'año'];
const syntheticExport = (extra = {}) => ({ ...Object.fromEntries(EXPORT_HEADERS.map(name => [name, ''])), origen: 'sistema_sintetico_a', id: 'DEMO-DOC-1', detalle_id: 'DEMO-LINE-1', fecha: '2025-05-05T13:45:30', fecha_sin_hora: '2025-05-05', ticket: 'DEMO-TICKET-1', almacen_id: '99999', almacen_nombre: '001 matriz', codigo: 'DEMO-P01', descripcion: 'Producto sintético', linea: 'CATEGORIA-DEMO', cantidad: '12.5', um: 'kilogramos', clasificacion: 'cj', importe: '1250', cancelado: 'false', creado: '2025-05-06T09:00:00', modificado: '2025-05-07T18:00:00', ...extra });

test('33-column export infers date-only, hour timestamp, warehouse name and actual detail identity', () => {
  const raw = syntheticExport(), mapping = inferMapping(EXPORT_HEADERS);
  assert.equal(mapping.date, 'fecha_sin_hora');
  assert.equal(mapping.hour, 'fecha');
  assert.equal(mapping.branch, 'almacen_nombre');
  assert.equal(mapping.warehouseId, 'almacen_id');
  assert.equal(mapping.lineId, 'detalle_id');
  const result = normalizeRows([raw], mapping).records[0];
  assert.equal(result.date, '2025-05-05');
  assert.equal(result.hour, 13);
  assert.equal(result.branch, '001');
  assert.equal(result.kg, 12.5);
  assert.equal(result.quantity, 12.5);
  assert.equal(result.unit, 'cj');
  assert.equal(result.measureUnit, 'kilogramos');
  assert.equal(result.lineId, JSON.stringify(['sistema_sintetico_a', 'DEMO-LINE-1']));
});

test('an explicit hour wins over fecha and date-only fallback never fabricates midnight', () => {
  const raw = syntheticExport({ hora: '08:12' });
  assert.equal(normalize([raw]).records[0].hour, 8);
  const dateOnly = normalize([syntheticExport({ fecha: '2025-05-05' })]);
  assert.equal(dateOnly.records[0].hour, null);
  assert.equal(dateOnly.stats.missingHour, 1);
  const midnight = normalize([syntheticExport({ fecha: '2025-05-05T00:15:00' })]);
  assert.equal(midnight.records[0].hour, 0);
});

test('warehouse database IDs do not become branch codes without an explicit confirmed override', () => {
  const raw = syntheticExport({ almacen_nombre: '' });
  assert.equal(normalize([raw]).stats.rejected, 1);
  const result = normalizeRows([raw], inferMapping(EXPORT_HEADERS), { branchOverride: '003' });
  assert.equal(result.records[0].branch, '003');
  assert.throws(() => normalizeRows([raw], inferMapping(EXPORT_HEADERS), { branchOverride: 'otra' }), /sucursal/);
  assert.equal(inferMapping(['fecha', 'almacen_id', 'importe']).branch, '');
});

test('commercial linea categories are not inferred as unique sale lines', () => {
  const rows = [row({ linea: 'CARNE' }), row({ linea: 'CARNE' })];
  const result = normalize(rows);
  assert.equal(inferMapping(Object.keys(rows[0])).lineId, '');
  assert.equal(result.records.length, 2);
  assert.equal(result.stats.duplicates, 0);
});

test('detail IDs are namespaced by origin, including when a UI mapping omits the origin field', () => {
  const rows = [syntheticExport(), syntheticExport({ origen: 'sistema_sintetico_b' })];
  const mapping = inferMapping(EXPORT_HEADERS); delete mapping.origin;
  const result = normalizeRows(rows, mapping);
  assert.equal(result.records.length, 2);
  assert.notEqual(result.records[0].lineId, result.records[1].lineId);
  const duplicate = normalizeRows([syntheticExport(), syntheticExport()], mapping);
  assert.equal(duplicate.records.length, 1);
  assert.equal(duplicate.stats.duplicates, 1);
});
