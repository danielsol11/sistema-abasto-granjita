import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inspectCSV, streamCSV, hashFile } from '../src/csv-stream.mjs';

function fileOf(value, name = 'fixture.csv') {
  const blob = new Blob([value]);
  const reads = [];
  return {
    name, size: blob.size, reads,
    arrayBuffer() { throw new Error('Whole-file arrayBuffer must never be used.'); },
    text() { throw new Error('Whole-file text must never be used.'); },
    slice(start, end) { reads.push([start, end]); return blob.slice(start, end); },
  };
}

function virtualCSV(header, line, repetitions, name = 'large.csv') {
  const encoder = new TextEncoder(), prefix = encoder.encode(header), repeated = encoder.encode(line);
  const stats = { maxSlice: 0, reads: 0, wholeReads: 0 };
  const file = {
    name, size: prefix.length + repeated.length * repetitions, stats,
    arrayBuffer() { stats.wholeReads++; throw new Error('Whole-file read is prohibited.'); },
    text() { stats.wholeReads++; throw new Error('Whole-file read is prohibited.'); },
    slice(start, end) {
      stats.reads++;
      stats.maxSlice = Math.max(stats.maxSlice, end - start);
      return { async arrayBuffer() {
        const bytes = new Uint8Array(end - start);
        let absolute = start, position = 0;
        while (position < bytes.length) {
          const source = absolute < prefix.length ? prefix : repeated;
          const sourceOffset = absolute < prefix.length ? absolute : (absolute - prefix.length) % repeated.length;
          const length = Math.min(source.length - sourceOffset, bytes.length - position);
          bytes.set(source.subarray(sourceOffset, sourceOffset + length), position);
          position += length;
          absolute += length;
        }
        return bytes.buffer;
      } };
    },
  };
  return file;
}

async function collect(file, options = {}) {
  const result = [], batches = [];
  for await (const batch of streamCSV(file, options)) {
    batches.push(batch);
    result.push(...batch.rows);
  }
  return { rows: result, batches };
}

test('inspection returns only five preview rows and detects semicolon without coercing values', async () => {
  const file = fileOf('\uFEFFfecha;producto;kilos;importe\r\n' + Array.from({ length: 9 }, (_, index) => `2025-01-0${index + 1};Cerdo;12,5;1.250,50\r\n`).join(''));
  const info = await inspectCSV(file);
  assert.equal(info.delimiter, ';');
  assert.equal(info.encoding, 'utf-8');
  assert.deepEqual(info.headers, ['fecha', 'producto', 'kilos', 'importe']);
  assert.equal(info.previewRows.length, 5);
  assert.equal(info.previewRows[0].kilos, '12,5');
  assert.equal(info.previewRows[0].importe, '1.250,50');
  assert.equal(info.previewRows[0].__sourceRow, 2);
  assert.equal(info.previewRows[4].__sourceRow, 6);
});

test('one-byte chunks preserve UTF-8, quoted delimiters, escaped quotes, multiline fields and split CRLF', async () => {
  const text = 'codigo,producto,nota\r\nA,"México, cerdo 🐷","Primera\r\nSegunda ""especial"""\r\nB,Alitas,"última"';
  const file = fileOf(text);
  const { rows, batches } = await collect(file, { delimiter: ',', encoding: 'utf-8', chunkBytes: 1, batchSize: 1 });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].producto, 'México, cerdo 🐷');
  assert.equal(rows[0].nota, 'Primera\nSegunda "especial"');
  assert.equal(rows[1].nota, 'última');
  assert.equal(rows[1].__sourceRow, 3);
  assert.equal(batches.at(-1).rowsRead, 2);
  assert.equal(batches.at(-1).bytesRead, file.size);
});

test('all Excel sep hints work and duplicate headers match the existing unique-name policy', async () => {
  for (const delimiter of [';', ',', '\t']) {
    const file = fileOf(`sep=${delimiter}\r\na${delimiter}a${delimiter}a.2\r\n1${delimiter}2${delimiter}3\r\n`);
    const info = await inspectCSV(file);
    assert.equal(info.delimiter, delimiter);
    assert.deepEqual(info.headers, ['a', 'a.2', 'a.2.2']);
    assert.equal(info.warnings.length, 2);
    const { rows } = await collect(file, { ...info, chunkBytes: 1, batchSize: 1 });
    assert.deepEqual(info.headers.map(key => rows[0][key]), ['1', '2', '3']);
    assert.equal(rows[0].__sourceRow, 2);
  }
});

test('late legacy byte is detected beyond the initial preview and decoded without reading the whole file at once', async () => {
  const ascii = new TextEncoder().encode('producto;kilos\n' + 'Carne;1\n'.repeat(20000) + 'M');
  const tail = new TextEncoder().encode('xico;2\n');
  const bytes = new Uint8Array(ascii.length + 1 + tail.length);
  bytes.set(ascii); bytes[ascii.length] = 0xE9; bytes.set(tail, ascii.length + 1);
  const file = fileOf(bytes);
  const info = await inspectCSV(file);
  assert.equal(info.encoding, 'windows-1252');
  assert.ok(info.warnings.some(message => message.includes('Windows-1252')));
  let count = 0, last;
  for await (const batch of streamCSV(file, { ...info, chunkBytes: 101 })) { count += batch.rows.length; last = batch.rows.at(-1); }
  assert.equal(count, 20001);
  assert.equal(last.producto, 'México');
});

test('UTF-16 LE and BE BOMs survive odd byte chunk boundaries', async () => {
  const text = 'producto\tkilos\r\nMéxico\t12.5\r\n';
  for (const bigEndian of [false, true]) {
    const body = Buffer.from(text, 'utf16le');
    if (bigEndian) body.swap16();
    const bytes = Buffer.concat([Buffer.from(bigEndian ? [0xFE, 0xFF] : [0xFF, 0xFE]), body]);
    const file = fileOf(bytes);
    const info = await inspectCSV(file);
    assert.equal(info.encoding, bigEndian ? 'utf-16be' : 'utf-16le');
    assert.equal(info.delimiter, '\t');
    const { rows } = await collect(file, { ...info, chunkBytes: 3 });
    assert.equal(rows[0].producto, 'México');
    assert.equal(rows[0].kilos, '12.5');
  }
});

test('extra or omitted cells and invalid quoting fail instead of shifting or filling columns', async () => {
  for (const text of ['a;b;c\n1;2\n', 'a;b;c\n1;2;3;4\n', 'a;b\n"sin cierre;2', 'a;b\n"cerrada"texto;2\n']) {
    await assert.rejects(collect(fileOf(text), { delimiter: ';', encoding: 'utf-8', chunkBytes: 2 }), /campos|comillas/);
  }
  const { rows } = await collect(fileOf('a;b;c\n1;;3\n'), { delimiter: ';', encoding: 'utf-8', chunkBytes: 2 });
  assert.equal(rows[0].b, '');
});

test('blank logical records are omitted without losing source provenance', async () => {
  const { rows } = await collect(fileOf('\r\na;b\r\n\r\n"x\r\ny";1\r\n;;\r\nz;2\r\n'), { delimiter: ';', encoding: 'utf-8', chunkBytes: 2 });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].a, 'x\ny');
  assert.equal(rows[0].__sourceRow, 3);
  assert.equal(rows[1].__sourceRow, 5);
});

test('header-only files remain inspectable and empty input fails clearly', async () => {
  const info = await inspectCSV(fileOf('fecha;kilos'));
  assert.deepEqual(info.headers, ['fecha', 'kilos']);
  assert.equal(info.previewRows.length, 0);
  assert.ok(info.warnings.some(message => message.includes('no tiene filas')));
  await assert.rejects(inspectCSV(fileOf('')), /vacío|encabezado/);
});

test('fingerprint matches independently calculated ordered-chunk manifest and ignores a rename', async () => {
  const size = 2 * 1024 * 1024, bytes = Buffer.concat([Buffer.alloc(size, 65), Buffer.from('fin')]);
  const sha = value => createHash('sha256').update(value).digest('hex');
  const manifest = ['granjita-file-fingerprint', 'version:1', 'algorithm:sha256', `chunkBytes:${size}`, `size:${bytes.length}`, 'chunks:2', `0:${size}:${sha(bytes.subarray(0, size))}`, `1:3:${sha(bytes.subarray(size))}`].join('\n') + '\n';
  const a = fileOf(bytes, 'a.csv'), b = fileOf(bytes, 'otro-nombre.csv');
  const fingerprint = await hashFile(a);
  assert.equal(fingerprint, `sha256-chunks-v1:${sha(manifest)}`);
  assert.equal(await hashFile(b), fingerprint);
  const reversed = fileOf(Buffer.concat([bytes.subarray(size), bytes.subarray(0, size)]));
  assert.notEqual(await hashFile(reversed), fingerprint);
  assert.ok(a.reads.every(([start, end]) => end - start <= size));
});

test('abort interrupts inspection, hashing and an iterator between batches', async () => {
  const file = virtualCSV('a;b\n', 'uno;dos\n', 500000);
  const inspectController = new AbortController();
  await assert.rejects(inspectCSV(file, { signal: inspectController.signal, onProgress: () => inspectController.abort() }), error => error.name === 'AbortError');
  const hashController = new AbortController();
  await assert.rejects(hashFile(file, { signal: hashController.signal, onProgress: () => hashController.abort() }), error => error.name === 'AbortError');
  const controller = new AbortController();
  const iterator = streamCSV(file, { delimiter: ';', encoding: 'utf-8', signal: controller.signal, batchSize: 2 });
  assert.equal((await iterator.next()).value.rows.length, 2);
  controller.abort();
  await assert.rejects(iterator.next(), error => error.name === 'AbortError');
});

test('progress callback failures are not misclassified as encoding errors', async () => {
  const failure = new TypeError('Progress callback failed.');
  const failProgress = () => { throw failure; };
  await assert.rejects(inspectCSV(fileOf('a;b\n1;2\n'), { onProgress: failProgress }), error => error === failure);
  await assert.rejects(collect(fileOf('a;b\n1;2\n'), { delimiter: ';', encoding: 'utf-8', onProgress: failProgress }), error => error === failure);
});

test('row count can exceed 750,000 while batches and slices remain bounded', async () => {
  const file = virtualCSV('codigo;kilos\n', 'A;1\n', 750005);
  let count = 0, largestBatch = 0, finalRowsRead = 0;
  for await (const batch of streamCSV(file, { delimiter: ';', encoding: 'utf-8', batchSize: 2000, chunkBytes: 16384 })) {
    count += batch.rows.length; largestBatch = Math.max(largestBatch, batch.rows.length); finalRowsRead = batch.rowsRead;
  }
  assert.equal(count, 750005);
  assert.equal(finalRowsRead, count);
  assert.equal(largestBatch, 2000);
  assert.equal(file.stats.wholeReads, 0);
  assert.ok(file.stats.maxSlice <= 16384);
});

test('a virtual CSV above 64 MiB is hashed and streamed without a whole-file buffer', async () => {
  const file = virtualCSV('producto;kilos\n', `${'P'.repeat(1000)};1\n`, 70000);
  assert.ok(file.size > 64 * 1024 * 1024);
  const fingerprint = await hashFile(file);
  assert.match(fingerprint, /^sha256-chunks-v1:[a-f0-9]{64}$/);
  let count = 0;
  for await (const batch of streamCSV(file, { delimiter: ';', encoding: 'utf-8', batchSize: 500 })) count += batch.rows.length;
  assert.equal(count, 70000);
  assert.equal(file.stats.wholeReads, 0);
  assert.ok(file.stats.maxSlice <= 2 * 1024 * 1024);
});
