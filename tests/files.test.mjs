import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { parseCSV, toCSV, escapeCSVCell, csvTemplate, readFiles } from '../src/files.mjs';
import { loadState, saveState, clearState } from '../src/storage.mjs';

test('semicolon CSV preserves decimal commas and accents', () => {
  const parsed = parseCSV('\uFEFFfecha;producto;kilos;importe\r\n02/01/2025;Pierna de cerdo;12,5;1.250,50\r\n');
  assert.equal(parsed.delimiter, ';');
  assert.deepEqual(parsed.headers, ['fecha', 'producto', 'kilos', 'importe']);
  assert.equal(parsed.rows[0].kilos, '12,5');
  assert.equal(parsed.rows[0].importe, '1.250,50');
});

test('quoted comma values, escaped quotes and multiline cells are preserved', () => {
  const parsed = parseCSV('codigo,producto,nota\nA,"Carne, cerdo","Primera línea\nSegunda ""especial"""\n');
  assert.equal(parsed.delimiter, ',');
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].producto, 'Carne, cerdo');
  assert.equal(parsed.rows[0].nota, 'Primera línea\nSegunda "especial"');
});

test('tab delimiters, Excel sep hints and empty rows work', () => {
  const tsv = parseCSV('fecha\tkilos\n2025-01-01\t15\n\t\n');
  assert.equal(tsv.delimiter, '\t');
  assert.equal(tsv.rows.length, 1);
  const excel = parseCSV('sep=;\r\nfecha;kilos\r\n2025-01-01;15');
  assert.equal(excel.rows[0].kilos, '15');
});

test('duplicate headers are retained without overwriting values', () => {
  const parsed = parseCSV('producto;producto;\nA;B;C');
  assert.deepEqual(parsed.headers, ['producto', 'producto.2', 'columna_3']);
  assert.equal(parsed.rows[0]['producto.2'], 'B');
  assert.equal(parsed.warnings.length, 1);
  const collision = parseCSV('a;a;a.2\n1;2;3');
  assert.equal(new Set(collision.headers).size, 3);
  assert.deepEqual(Object.values(collision.rows[0]), ['1', '2', '3']);
});

test('prototype-like headers remain plain data and malformed quoting is rejected', () => {
  const parsed = parseCSV('__proto__;constructor\na;b');
  assert.equal(parsed.rows[0].__proto__, 'a');
  assert.equal(Object.getPrototypeOf(parsed.rows[0]), null);
  assert.throws(() => parseCSV('producto,kilos\n"sin cierre,20'), /comillas/);
});

test('CSV export guards textual formulas but keeps actual negative numbers', () => {
  assert.equal(escapeCSVCell('=HYPERLINK("bad")'), '"\'=HYPERLINK(""bad"")"');
  assert.equal(escapeCSVCell('  +SUM(A1)'), "'  +SUM(A1)");
  assert.equal(escapeCSVCell('-10'), "'-10");
  assert.equal(escapeCSVCell(-10), '-10');
  assert.equal(escapeCSVCell('normal'), 'normal');
  const csv = toCSV([{ producto: 'A;B', kilos: -2, __sourceId: 'internal' }]);
  assert.ok(csv.startsWith('\uFEFFproducto;kilos\r\n'));
  assert.ok(!csv.includes('internal'));
  assert.equal(parseCSV(csv).rows[0].producto, 'A;B');
});

test('template includes kg and presentation as separate fields', () => {
  const parsed = parseCSV(csvTemplate());
  assert.ok(parsed.headers.includes('kilos'));
  assert.ok(parsed.headers.includes('presentacion'));
  assert.equal(parsed.rows.length, 2);
});

test('file signatures deduplicate only identical file content and preserve source metadata', async () => {
  const bytes = new TextEncoder().encode('fecha;kilos\n2025-01-01;12');
  const makeFile = name => ({ name, size: bytes.length, arrayBuffer: async () => bytes.buffer });
  const parsed = await readFiles([makeFile('primero.csv'), makeFile('renombrado.csv')]);
  assert.equal(parsed.sources.length, 1);
  assert.equal(parsed.rows.length, 1);
  assert.match(parsed.sources[0].signature, /^sha256:[a-f0-9]{64}$/);
  assert.equal(parsed.rows[0].__sourceName, 'primero.csv');
  assert.equal(parsed.rows[0].__sourceRow, 2);
  assert.ok(parsed.warnings.some(message => message.includes('se omitió')));
});

test('legacy Windows-1252 CSV decodes Mexican accented names', async () => {
  const bytes = Uint8Array.from([...new TextEncoder().encode('producto;kilos\nM'), 0xE9, ...new TextEncoder().encode('xico;2')]);
  const parsed = await readFiles([{ name: 'antiguo.csv', size: bytes.length, arrayBuffer: async () => bytes.buffer }]);
  assert.equal(parsed.rows[0].producto, 'México');
  assert.equal(parsed.sources[0].encoding, 'Windows-1252');
});

test('bundled Excel reader selects Datos, preserves units and tags the 1904 epoch', async () => {
  const sandbox = { console };
  vm.runInNewContext(await fs.readFile(new URL('../vendor/xlsx.full.min.js', import.meta.url), 'utf8'), sandbox);
  const XLSX = sandbox.XLSX;
  const original = globalThis.XLSX;
  globalThis.XLSX = XLSX;
  try {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['nota'], ['No importar esta hoja']]), 'Notas');
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
      ['fecha', 'sucursal', 'cantidad', 'um', 'kilos', 'importe'],
      [44500, '001 Corralito', 1, 'COMBO', 987.5, 95000]
    ]), 'Datos');
    book.Workbook = { WBProps: { date1904: true } };
    const bytes = XLSX.write(book, { bookType: 'xlsx', type: 'array' });
    const parsed = await readFiles([{ name: 'ventas.xlsx', size: bytes.byteLength, arrayBuffer: async () => bytes }]);
    assert.equal(parsed.sources[0].sheet, 'Datos');
    assert.equal(parsed.rows.length, 1);
    assert.equal(parsed.rows[0].cantidad, 1);
    assert.equal(parsed.rows[0].um, 'COMBO');
    assert.equal(parsed.rows[0].kilos, 987.5);
    assert.equal(parsed.rows[0].fecha, 44500);
    assert.equal(parsed.rows[0].__date1904, true);
    assert.ok(parsed.warnings.some(message => message.includes('otras 1 hojas')));
  } finally { globalThis.XLSX = original; }
});

test('storage fallback restores and clears state, and never claims quota failures succeeded', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const indexed = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const data = new Map();
  const mock = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: key => { data.delete(key); }
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: mock });
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: undefined });
  try {
    assert.equal(await loadState(), null);
    const state = { mode: 'real', records: [{ kg: 987.5, unit: 'COMBO' }] };
    assert.deepEqual(await saveState(state), { storage: 'localstorage' });
    assert.deepEqual(await loadState(), state);
    await clearState();
    assert.equal(await loadState(), null);
    mock.setItem = () => { throw new Error('QuotaExceededError'); };
    await assert.rejects(saveState(state), /espacio suficiente/);
    await assert.rejects(saveState({ value: 'x'.repeat(4 * 1024 * 1024 + 1) }), /demasiado grande/);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor); else delete globalThis.localStorage;
    if (indexed) Object.defineProperty(globalThis, 'indexedDB', indexed); else delete globalThis.indexedDB;
  }
});
