/**
 * Bounded-memory CSV utilities for the browser and workers. No network or Node
 * imports. Files are read exclusively through slice().arrayBuffer(); neither
 * file.arrayBuffer() nor file.text() is used.
 *
 * Fingerprint v1 is NOT SHA-256(file). For fixed, ordered 2 MiB chunks, compute
 * SHA-256(chunk), then SHA-256(UTF-8(manifest)) of this exact newline-terminated
 * manifest (decimal integers, zero-based chunk indices, lowercase hex):
 *
 *   granjita-file-fingerprint\nversion:1\nalgorithm:sha256\n
 *   chunkBytes:2097152\nsize:<bytes>\nchunks:<count>\n
 *   <index>:<chunk-byte-length>:<chunk-sha256>\n ...
 *
 * Its prefix is sha256-chunks-v1:. Size, chunk order and boundaries are bound
 * into the manifest; name and modification time deliberately are not. This
 * identifies renamed byte-identical files without reading them into one buffer.
 * It is deliberately distinct from legacy sha256:<whole-file-hash> signatures.
 */

const CSV_DEFAULT_CHUNK_BYTES = 1024 * 1024;
const CSV_HASH_CHUNK_BYTES = 2 * 1024 * 1024;
const CSV_PROBE_BYTES = 128 * 1024;
const CSV_MAX_FIELD_CHARS = 16 * 1024 * 1024;
const CSV_MAX_RECORD_CHARS = 32 * 1024 * 1024;
const CSV_DELIMITERS = [';', ',', '\t'];

function csvAbortError() {
  if (typeof DOMException === 'function') return new DOMException('La lectura del archivo se canceló.', 'AbortError');
  const error = new Error('La lectura del archivo se canceló.');
  error.name = 'AbortError';
  return error;
}

function csvCheckAbort(signal) {
  if (signal?.aborted) throw csvAbortError();
}

function csvFile(file) {
  if (!file || !Number.isSafeInteger(file.size) || file.size < 0 || typeof file.slice !== 'function') {
    throw new Error('Selecciona un archivo CSV válido.');
  }
  return file;
}

function csvPositiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${label} debe ser un entero mayor que cero.`);
  return value;
}

function csvEncodingName(value) {
  const name = String(value || '').trim().toLowerCase().replace(/[ _]/g, '-');
  if (['utf8', 'utf-8', 'utf-8-sig'].includes(name)) return 'utf-8';
  if (['cp1252', 'windows1252', 'windows-1252', 'latin1', 'iso-8859-1'].includes(name)) return 'windows-1252';
  if (['utf16le', 'utf-16le', 'utf-16-le', 'utf-16'].includes(name)) return 'utf-16le';
  if (['utf16be', 'utf-16be', 'utf-16-be'].includes(name)) return 'utf-16be';
  throw new Error('La codificación CSV no es UTF-8, Windows-1252 o UTF-16.');
}

async function csvReadSlice(file, start, end, signal) {
  csvCheckAbort(signal);
  const part = file.slice(start, end);
  if (!part || typeof part.arrayBuffer !== 'function') throw new Error('El navegador no permite leer este archivo por partes.');
  const bytes = await part.arrayBuffer();
  csvCheckAbort(signal);
  if (bytes.byteLength !== end - start) throw new Error('La lectura del archivo quedó incompleta. Selecciónalo de nuevo.');
  return bytes;
}

function csvProgress(callback, phase, bytesRead, totalBytes, rowsRead = 0) {
  if (typeof callback === 'function') callback({ phase, bytesRead, totalBytes, rowsRead });
}

function csvIsEmpty(values) {
  return values.every(value => value.trim() === '');
}

function csvHeaders(values) {
  const warnings = [], used = new Set();
  const headers = values.map((value, index) => {
    const raw = value.replace(/^\uFEFF/, '').trim();
    if (raw.includes('\u0000')) throw new Error('El encabezado contiene caracteres nulos. Revisa que el archivo sea CSV y tenga la codificación correcta.');
    const base = raw || `columna_${index + 1}`;
    let unique = base, count = 1;
    while (used.has(unique)) unique = `${base}.${++count}`;
    used.add(unique);
    if (unique !== base) warnings.push(`La columna repetida «${base}» se identifica como «${unique}».`);
    return unique;
  });
  return { headers, warnings };
}

function csvIsSeparatorRecord(values) {
  return (values.length === 2 && values[0].trim().toLowerCase() === 'sep=' && values[1] === '')
    || (values.length === 1 && /^sep=[;,\t]$/i.test(values[0].replace(/^\uFEFF/, '').trim()));
}

/** Stateful parser; quoted fields and CRLF may cross arbitrary byte chunks. */
class CSVChunkParser {
  constructor(delimiter) {
    this.delimiter = delimiter;
    this.outside = delimiter === ';' ? /[;"\r\n]/g : delimiter === ',' ? /[,"\r\n]/g : /[\t"\r\n]/g;
    this.inside = /["\r\n]/g;
    this.field = '';
    this.values = [];
    this.state = 'field';
    this.quotePadding = false;
    this.skipLF = false;
    this.recordChars = 0;
    this.recordNumber = 0;
  }

  addLength(length) {
    this.recordChars += length;
    if (this.recordChars > CSV_MAX_RECORD_CHARS) throw new Error('Un registro CSV es demasiado largo. Revisa si tiene comillas sin cerrar.');
  }

  append(value) {
    this.addLength(value.length);
    if (this.field.length + value.length > CSV_MAX_FIELD_CHARS) throw new Error('Un campo CSV es demasiado largo. Revisa sus comillas o reduce ese campo.');
    this.field += value;
  }

  finishField() {
    this.values.push(this.field);
    this.field = '';
    this.state = 'field';
    this.quotePadding = false;
  }

  finishRecord() {
    this.finishField();
    const record = { values: this.values, recordNumber: ++this.recordNumber };
    this.values = [];
    this.recordChars = 0;
    return record;
  }

  *write(text) {
    let cursor = 0;
    while (cursor < text.length) {
      if (this.skipLF) {
        this.skipLF = false;
        if (text[cursor] === '\n') { cursor++; continue; }
      }
      const special = this.state === 'quoted' ? this.inside : this.outside;
      special.lastIndex = cursor;
      const match = special.exec(text);
      const end = match ? match.index : text.length;
      if (end > cursor) {
        const segment = text.slice(cursor, end);
        if (this.state === 'afterQuote') {
          this.addLength(segment.length);
          if (!/^\s*$/.test(segment)) throw new Error('Hay texto después del cierre de comillas de un campo CSV.');
          this.quotePadding = true;
        } else this.append(segment);
      }
      if (!match) return;
      const char = match[0];
      cursor = end + 1;
      if (this.state === 'quoted') {
        if (char === '"') {
          this.addLength(1);
          this.state = 'afterQuote';
          this.quotePadding = false;
        } else {
          this.append('\n');
          if (char === '\r') this.skipLF = true;
        }
      } else if (char === '"') {
        if (this.state === 'afterQuote') {
          if (this.quotePadding) throw new Error('Hay comillas después del cierre de un campo CSV.');
          this.append('"');
          this.state = 'quoted';
        } else if (this.field.trim() === '') {
          this.field = '';
          this.addLength(1);
          this.state = 'quoted';
        } else this.append('"');
      } else if (char === this.delimiter) {
        this.addLength(1);
        this.finishField();
      } else {
        if (char === '\r') this.skipLF = true;
        yield this.finishRecord();
      }
    }
  }

  *finish() {
    if (this.state === 'quoted') throw new Error('El archivo contiene un campo con comillas sin cerrar.');
    if (this.field !== '' || this.values.length || this.state === 'afterQuote') yield this.finishRecord();
  }
}

async function csvDetectEncoding(file, { signal, onProgress } = {}) {
  const prefix = new Uint8Array(await csvReadSlice(file, 0, Math.min(4, file.size), signal));
  const utf8BOM = prefix[0] === 0xEF && prefix[1] === 0xBB && prefix[2] === 0xBF;
  const encoding = prefix[0] === 0xFF && prefix[1] === 0xFE ? 'utf-16le'
    : prefix[0] === 0xFE && prefix[1] === 0xFF ? 'utf-16be' : 'utf-8';
  const decoder = new TextDecoder(encoding, { fatal: true });
  const invalidSequence = error => {
    csvCheckAbort(signal);
    if (!(error instanceof TypeError)) throw error;
    if (encoding !== 'utf-8' || utf8BOM) throw new Error('El archivo tiene una secuencia de texto inválida para la codificación indicada por su BOM.');
    return { encoding: 'windows-1252', warnings: ['Se interpretó el CSV como Windows-1252 al encontrar bytes no válidos como UTF-8. Revisa los acentos de los nombres.'] };
  };
  for (let start = 0; start < file.size; start += CSV_DEFAULT_CHUNK_BYTES) {
    const end = Math.min(start + CSV_DEFAULT_CHUNK_BYTES, file.size);
    const bytes = await csvReadSlice(file, start, end, signal);
    try { decoder.decode(bytes, { stream: true }); }
    catch (error) { return invalidSequence(error); }
    csvProgress(onProgress, 'encoding', end, file.size);
    csvCheckAbort(signal);
  }
  try { decoder.decode(); }
  catch (error) { return invalidSequence(error); }
  csvProgress(onProgress, 'encoding', file.size, file.size);
  return { encoding, warnings: [] };
}

function csvProbeRows(text, delimiter, complete) {
  const parser = new CSVChunkParser(delimiter);
  const records = [];
  let error = false;
  try {
    for (const item of parser.write(text)) {
      if (!csvIsEmpty(item.values) && !csvIsSeparatorRecord(item.values)) records.push(item.values);
      if (records.length >= 12) break;
    }
    if (complete && records.length < 12) {
      for (const item of parser.finish()) if (!csvIsEmpty(item.values) && !csvIsSeparatorRecord(item.values)) records.push(item.values);
    }
  } catch { error = true; }
  return { records, error };
}

async function csvDetectDelimiter(file, encoding, signal) {
  if (!file.size) throw new Error('El archivo CSV está vacío.');
  let limit = Math.min(CSV_PROBE_BYTES, file.size);
  while (true) {
    const complete = limit === file.size;
    const text = new TextDecoder(encoding, { fatal: true }).decode(await csvReadSlice(file, 0, limit, signal), { stream: !complete });
    const hint = text.match(/^\uFEFF?(?:\r\n|\r|\n| )*sep=([;,\t])[ \t]*(?:\r\n|\r|\n|$)/i);
    if (hint) return hint[1];
    let best = null;
    for (const delimiter of CSV_DELIMITERS) {
      const { records, error } = csvProbeRows(text, delimiter, complete);
      if (!records.length) continue;
      const width = records[0].length;
      const consistent = records.filter(row => row.length === width).length / records.length;
      const score = (width > 1 ? width + 100 * consistent : -1) - (error ? 10 : 0);
      if (!best || score > best.score) best = { delimiter, score };
    }
    if (best) return best.delimiter;
    if (complete) throw new Error('El CSV no contiene un encabezado interpretable. Revisa las comillas y el separador.');
    if (limit >= CSV_MAX_RECORD_CHARS) throw new Error('El encabezado CSV es demasiado largo o tiene comillas sin cerrar.');
    limit = Math.min(file.size, limit * 2);
  }
}

/**
 * Returns canonical encoding names suitable for TextDecoder. UTF-8 is checked
 * through the entire file incrementally, so CP1252 bytes after the preview do
 * not silently break a later import. Preview rows are never the whole dataset.
 */
export async function inspectCSV(file, { signal, onProgress } = {}) {
  csvFile(file);
  csvCheckAbort(signal);
  const detected = await csvDetectEncoding(file, { signal, onProgress });
  const delimiter = await csvDetectDelimiter(file, detected.encoding, signal);
  const previewRows = [];
  let headers = [], warnings = [...detected.warnings];
  for await (const batch of csvStreamKnown(file, {
    delimiter, encoding: detected.encoding, signal, batchSize: 5,
    chunkBytes: CSV_DEFAULT_CHUNK_BYTES,
    onHeader: information => { headers = information.headers; warnings.push(...information.warnings); },
  })) {
    previewRows.push(...batch.rows.slice(0, 5 - previewRows.length));
    if (previewRows.length >= 5) break;
  }
  if (!headers.length) throw new Error('El archivo CSV está vacío o no contiene encabezados.');
  if (!previewRows.length) warnings.push('El archivo contiene encabezados, pero no tiene filas de datos.');
  return { headers, previewRows, delimiter, encoding: detected.encoding, warnings };
}

async function* csvStreamKnown(file, { delimiter, encoding, signal, batchSize, chunkBytes, onProgress, onHeader } = {}) {
  const parser = new CSVChunkParser(delimiter), decoder = new TextDecoder(encoding, { fatal: true });
  const decode = (bytes, stream) => {
    try { return bytes === undefined ? decoder.decode() : decoder.decode(bytes, { stream }); }
    catch (error) {
      if (error instanceof TypeError) throw new Error('Un carácter no corresponde a la codificación elegida. Inspecciona de nuevo el archivo antes de importarlo.');
      throw error;
    }
  };
  let headers = null, headerRecordNumber = null, batch = [], rowsRead = 0, bytesRead = 0;
  function consume(item) {
    if (csvIsEmpty(item.values)) return null;
    if (!headers) {
      if (csvIsSeparatorRecord(item.values)) return null;
      const information = csvHeaders(item.values);
      headers = information.headers;
      headerRecordNumber = item.recordNumber;
      onHeader?.(information);
      return null;
    }
    const sourceRow = item.recordNumber - headerRecordNumber + 1;
    if (item.values.length !== headers.length) {
      throw new Error(`El renglón ${sourceRow} tiene ${item.values.length} campos y el encabezado ${headers.length}. Revisa celdas vacías, separadores y comillas; no se desplazaron columnas.`);
    }
    const row = Object.create(null);
    headers.forEach((name, index) => { row[name] = item.values[index]; });
    row.__sourceRow = sourceRow;
    if (typeof file.name === 'string') row.__sourceName = file.name;
    rowsRead++;
    return row;
  }
  try {
    for (let start = 0; start < file.size; start += chunkBytes) {
      csvCheckAbort(signal);
      const end = Math.min(start + chunkBytes, file.size);
      const text = decode(await csvReadSlice(file, start, end, signal), true);
      bytesRead = end;
      for (const item of parser.write(text)) {
        csvCheckAbort(signal);
        const row = consume(item);
        if (row) batch.push(row);
        if (batch.length >= batchSize) {
          yield { rows: batch, bytesRead, rowsRead };
          batch = [];
          csvCheckAbort(signal);
        }
      }
      csvProgress(onProgress, 'stream', bytesRead, file.size, rowsRead);
    }
    const trailing = decode();
    for (const item of parser.write(trailing)) {
      const row = consume(item);
      if (row) batch.push(row);
      if (batch.length >= batchSize) {
        yield { rows: batch, bytesRead, rowsRead };
        batch = [];
        csvCheckAbort(signal);
      }
    }
    for (const item of parser.finish()) {
      csvCheckAbort(signal);
      const row = consume(item);
      if (row) batch.push(row);
    }
    if (!headers) throw new Error('El archivo CSV está vacío o no contiene encabezados.');
    if (batch.length) { yield { rows: batch, bytesRead, rowsRead }; csvCheckAbort(signal); }
    csvProgress(onProgress, 'stream', file.size, file.size, rowsRead);
  } catch (error) {
    csvCheckAbort(signal);
    throw error;
  }
}

/**
 * Yields {rows,bytesRead,rowsRead}. Rows retain source strings, use unique
 * headers, and contain __sourceRow (logical CSV record, header=1; intervening
 * blank records count). A quoted multiline field is one logical record.
 * No file-size or row-count cap is applied; memory is a chunk plus one batch
 * and the current CSV record. Absent cells are errors, never shifted/repaired.
 */
export async function* streamCSV(file, options = {}) {
  csvFile(file);
  const { signal, onProgress } = options;
  csvCheckAbort(signal);
  const batchSize = csvPositiveInteger(options.batchSize ?? 2000, 'El tamaño del lote');
  const chunkBytes = csvPositiveInteger(options.chunkBytes ?? CSV_DEFAULT_CHUNK_BYTES, 'El tamaño de lectura');
  let { delimiter, encoding } = options;
  if (!encoding) encoding = (await csvDetectEncoding(file, { signal, onProgress })).encoding;
  else encoding = csvEncodingName(encoding);
  if (!delimiter) delimiter = await csvDetectDelimiter(file, encoding, signal);
  if (!CSV_DELIMITERS.includes(delimiter)) throw new Error('El separador CSV debe ser coma, punto y coma o tabulador.');
  yield* csvStreamKnown(file, { delimiter, encoding, signal, onProgress, batchSize, chunkBytes });
}

/** Ordered-chunk fingerprint; see the exact versioned manifest at file top. */
export async function hashFile(file, { signal, onProgress } = {}) {
  csvFile(file);
  csvCheckAbort(signal);
  if (!globalThis.crypto?.subtle) throw new Error('Este navegador no permite calcular una firma segura. Abre el sistema en HTTPS o localhost.');
  const chunks = Math.ceil(file.size / CSV_HASH_CHUNK_BYTES);
  const manifest = [
    'granjita-file-fingerprint', 'version:1', 'algorithm:sha256',
    `chunkBytes:${CSV_HASH_CHUNK_BYTES}`, `size:${file.size}`, `chunks:${chunks}`,
  ];
  const hex = buffer => Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
  for (let index = 0; index < chunks; index++) {
    const start = index * CSV_HASH_CHUNK_BYTES, end = Math.min(start + CSV_HASH_CHUNK_BYTES, file.size);
    const bytes = await csvReadSlice(file, start, end, signal);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    csvCheckAbort(signal);
    manifest.push(`${index}:${bytes.byteLength}:${hex(digest)}`);
    csvProgress(onProgress, 'hash', end, file.size);
  }
  const final = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${manifest.join('\n')}\n`));
  csvCheckAbort(signal);
  csvProgress(onProgress, 'hash', file.size, file.size);
  return `sha256-chunks-v1:${hex(final)}`;
}
