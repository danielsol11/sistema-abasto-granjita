/**
 * Immutable historical versions backed by IndexedDB. A single atomic pointer
 * selects the active version. Appending reuses existing storage IDs; replacing
 * never erases the previous version. In-progress data belongs to its session.
 * No network, runtime dependency or all-history in-memory materialization.
 */
let archiveDatabaseName = 'granjita-antecedentes-archive';
const ARCHIVE_VERSION = 1;
const ARCHIVE_QUERY_LIMIT = 200000;
const ARCHIVE_MAX_ROW = Number.MAX_SAFE_INTEGER;
let archiveDatabasePromise = null;

export function useNotesArchive() {
  if (archiveDatabasePromise) throw new Error('El almacenamiento ya está abierto.');
  archiveDatabaseName = 'granjita-notas-de-venta-archive';
}

function archiveError(message, code = 'ARCHIVE_ERROR', cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.code = code;
  return error;
}

function archiveAbortError() {
  if (typeof DOMException === 'function') return new DOMException('La consulta del histórico se canceló.', 'AbortError');
  const error = new Error('La consulta del histórico se canceló.'); error.name = 'AbortError'; return error;
}

function checkAbort(signal) { if (signal?.aborted) throw archiveAbortError(); }
function clone(value) { return structuredClone(value); }
function plain(value) { return !!value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value)); }
function text(value, label, max = 4096, empty = false) {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim())) throw archiveError(`${label} no es válido.`, 'ARCHIVE_INVALID');
  return value;
}
function positive(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0) throw archiveError(`${label} debe ser un entero mayor que cero.`, 'ARCHIVE_INVALID');
  return value;
}
function storageFailure(error) {
  if (error?.name === 'QuotaExceededError') return archiveError('El navegador no tiene espacio suficiente para incorporar este histórico. La versión anterior se conserva.', 'ARCHIVE_QUOTA', error);
  return archiveError('No se pudo completar el cambio en el archivo local. La versión activa anterior se conserva.', 'ARCHIVE_STORAGE', error);
}

function openArchiveDatabase() {
  if (archiveDatabasePromise) return archiveDatabasePromise;
  if (!globalThis.indexedDB || !globalThis.IDBKeyRange) return Promise.reject(archiveError('Este navegador no permite almacenar históricos grandes con IndexedDB.', 'ARCHIVE_UNAVAILABLE'));
  archiveDatabasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(archiveDatabaseName, ARCHIVE_VERSION);
    let settled = false;
    const fail = error => { if (!settled) { settled = true; archiveDatabasePromise = null; reject(error); } };
    const timer = setTimeout(() => fail(archiveError('El archivo local no respondió. Cierra otras pestañas del sistema y vuelve a intentar.', 'ARCHIVE_BLOCKED')), 10000);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('metadata')) db.createObjectStore('metadata', { keyPath: 'id' });
      const records = db.objectStoreNames.contains('records') ? request.transaction.objectStore('records') : db.createObjectStore('records', { keyPath: ['storageId', 'row'] });
      if (!records.indexNames.contains('storageId')) records.createIndex('storageId', 'storageId', { unique: false });
      if (!records.indexNames.contains('storageDate')) records.createIndex('storageDate', ['storageId', 'date'], { unique: false });
      if (!records.indexNames.contains('identity')) records.createIndex('identity', 'identity', { unique: false });
    };
    request.onerror = () => { clearTimeout(timer); fail(storageFailure(request.error)); };
    request.onblocked = () => { clearTimeout(timer); fail(archiveError('Otra pestaña está bloqueando el archivo local. Ciérrala y vuelve a intentar.', 'ARCHIVE_BLOCKED')); };
    request.onsuccess = () => {
      clearTimeout(timer);
      if (settled) { request.result.close(); return; }
      settled = true;
      const db = request.result;
      db.onversionchange = () => { db.close(); archiveDatabasePromise = null; };
      db.onclose = () => { archiveDatabasePromise = null; };
      resolve(db);
    };
  });
  return archiveDatabasePromise;
}

async function transaction(stores, mode, body, { signal } = {}) {
  checkAbort(signal);
  const db = await openArchiveDatabase();
  checkAbort(signal);
  return new Promise((resolve, reject) => {
    let tx;
    try { tx = db.transaction(stores, mode); } catch (error) { reject(storageFailure(error)); return; }
    let problem, result;
    const fail = error => {
      if (!problem) problem = error;
      try { tx.abort(); } catch { /* A completed/aborted transaction cannot mutate further. */ }
    };
    const abort = () => fail(archiveAbortError());
    const guard = fn => event => { try { fn(event); } catch (error) { fail(error); } };
    signal?.addEventListener('abort', abort, { once: true });
    tx.onerror = event => { if (!problem) problem = storageFailure(event.target?.error || tx.error); };
    tx.onabort = () => { signal?.removeEventListener('abort', abort); reject(problem || storageFailure(tx.error)); };
    tx.oncomplete = () => { signal?.removeEventListener('abort', abort); resolve(result); };
    try { body(tx, { fail, guard, result: value => { result = value; } }); } catch (error) { fail(error); }
    if (signal?.aborted) abort();
  });
}

function pointer(value) {
  if (!value) return { archiveId: null, revision: 0 };
  if (value.kind !== 'pointer' || (value.archiveId !== null && typeof value.archiveId !== 'string') || !Number.isSafeInteger(value.revision) || value.revision < 0) {
    throw archiveError('La referencia del histórico activo no tiene el formato esperado.', 'ARCHIVE_INVALID');
  }
  return value;
}
function nextRevision(value) {
  if (value.revision >= Number.MAX_SAFE_INTEGER) throw archiveError('La revisión del archivo local no puede incrementarse.', 'ARCHIVE_INVALID');
  return value.revision + 1;
}
function sessionKey(id) { return `session:${id}`; }
function storageKey(id) { return `storage:${id}`; }
function sourceIds(metadata) {
  if (!plain(metadata) || !Array.isArray(metadata.sources)) throw archiveError('Las fuentes del histórico no tienen el formato esperado.', 'ARCHIVE_INVALID');
  const ids = metadata.sources.map(source => text(source?.storageId, 'La ubicación del archivo', 2048));
  if (new Set(ids).size !== ids.length) throw archiveError('El histórico repite una ubicación de archivo.', 'ARCHIVE_INVALID');
  return ids;
}
function sessionInput(session) {
  if (!plain(session) || typeof session.id !== 'string' || !session.id || !Array.isArray(session.storageIds)) throw archiveError('La sesión de importación no es válida.', 'ARCHIVE_INVALID');
  return session;
}
function storedSession(value, session, { terminal = false } = {}) {
  if (!value || value.kind !== 'session' || value.sessionId !== session.id) throw archiveError('No se encontró la sesión de importación.', 'ARCHIVE_SESSION');
  if (!terminal && value.status !== 'staging') throw archiveError('Esta sesión de importación ya terminó.', 'ARCHIVE_SESSION');
  return value;
}
function changedArchive() { return archiveError('El histórico activo cambió en otra pestaña. Vuelve a seleccionar los archivos para incorporar los datos sobre la versión actual.', 'ARCHIVE_CHANGED'); }
function sameBase(current, session) { return current.archiveId === session.baseId && current.revision === session.baseRevision; }

export async function getActiveArchive() {
  return transaction(['metadata'], 'readonly', (tx, context) => {
    const store = tx.objectStore('metadata'), request = store.get('active');
    request.onsuccess = context.guard(() => {
      const active = pointer(request.result);
      if (!active.archiveId) { context.result(null); return; }
      const archive = store.get(active.archiveId);
      archive.onsuccess = context.guard(() => {
        if (archive.result?.kind !== 'archive' || archive.result.metadata?.id !== active.archiveId) throw archiveError('No se encontró la versión del histórico activo.', 'ARCHIVE_INVALID');
        context.result(archive.result.metadata);
      });
    });
  });
}

export async function beginArchiveImport({ mode = 'append' } = {}) {
  if (!['append', 'replace'].includes(mode)) throw archiveError('El modo de importación debe ser append o replace.', 'ARCHIVE_INVALID');
  const id = crypto.randomUUID();
  return transaction(['metadata'], 'readwrite', (tx, context) => {
    const store = tx.objectStore('metadata'), request = store.get('active');
    request.onsuccess = context.guard(() => {
      const active = pointer(request.result);
      const finish = previous => {
        const existingSources = mode === 'append' && previous ? clone(previous.sources) : [];
        const existingStorageIds = previous && mode === 'append' ? sourceIds(previous) : [];
        store.add({ id: sessionKey(id), kind: 'session', sessionId: id, status: 'staging', mode,
          baseId: active.archiveId, baseRevision: active.revision, existingStorageIds, storageIds: [], createdAt: new Date().toISOString() });
        context.result({ id, mode, baseId: active.archiveId, baseRevision: active.revision, existingSources, previous: previous ? clone(previous) : null, storageIds: [] });
      };
      if (!active.archiveId) { finish(null); return; }
      const archive = store.get(active.archiveId);
      archive.onsuccess = context.guard(() => {
        if (archive.result?.kind !== 'archive') throw archiveError('No se encontró la versión anterior del histórico.', 'ARCHIVE_INVALID');
        finish(archive.result.metadata);
      });
    });
  });
}

function canonicalRecord(value) {
  if (!plain(value)) throw archiveError('Un renglón no contiene una venta normalizada.', 'ARCHIVE_RECORD');
  const r = value;
  const id = text(r.id, 'El identificador de renglón', 4096);
  const match = id.match(/:(\d+)$/);
  const row = Number.isSafeInteger(r.__sourceRow) ? r.__sourceRow : match ? Number(match[1]) : NaN;
  positive(row, 'El número de renglón');
  const date = text(r.date, 'La fecha de venta', 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) throw archiveError('Una venta no tiene una fecha normalizada válida.', 'ARCHIVE_RECORD');
  if (!['001', '002', '003'].includes(r.branch)) throw archiveError('Una venta no tiene una sucursal normalizada válida.', 'ARCHIVE_RECORD');
  if (r.hour !== null && (!Number.isInteger(r.hour) || r.hour < 0 || r.hour > 23)) throw archiveError('Una venta no tiene una hora válida.', 'ARCHIVE_RECORD');
  const measure = (value, label) => {
    if (value !== null && (typeof value !== 'number' || !Number.isFinite(value))) throw archiveError(`${label} no es un número válido.`, 'ARCHIVE_RECORD');
    return value;
  };
  const record = { id, date, hour: r.hour, branch: r.branch, code: text(r.code, 'El código', 4096), product: text(r.product, 'El producto', 16384),
    kg: measure(r.kg, 'El peso'), amount: measure(r.amount, 'El importe'), unit: text(r.unit, 'La presentación', 1024, true),
    ticket: r.ticket === null ? null : text(r.ticket, 'El folio', 4096), sourceId: text(r.sourceId, 'El origen', 4096) };
  if (record.kg === null && record.amount === null) throw archiveError('Una venta no contiene peso ni importe para guardar.', 'ARCHIVE_RECORD');
  if (r.lineId !== undefined) record.lineId = text(r.lineId, 'El identificador de línea', 4096);
  if (r.measureUnit !== undefined) record.measureUnit = text(r.measureUnit, 'La unidad de la cantidad', 1024, true);
  if (r.quantity !== undefined) record.quantity = measure(r.quantity, 'La cantidad');
  const identity = record.ticket && record.lineId ? JSON.stringify([record.branch, record.date, record.ticket, record.lineId]) : null;
  return { row, record, identity };
}

// Provenance IDs differ between files; every business field is compared.
function businessSignature(r) {
  return JSON.stringify([r.date, r.hour, r.branch, r.code, r.product, r.kg, r.amount, r.unit, r.ticket,
    r.lineId ?? null, r.measureUnit ?? null, r.quantity ?? null]);
}

export async function stageArchiveRecords(session, storageId, inputRecords) {
  sessionInput(session); text(storageId, 'La ubicación del archivo', 2048);
  if (!Array.isArray(inputRecords)) throw archiveError('El lote de ventas no es una lista.', 'ARCHIVE_INVALID');
  const candidates = inputRecords.map(canonicalRecord);
  const staged = await transaction(['metadata', 'records'], 'readwrite', (tx, context) => {
    const metadata = tx.objectStore('metadata'), store = tx.objectStore('records');
    const sessionRequest = metadata.get(sessionKey(session.id));
    sessionRequest.onsuccess = context.guard(() => {
      const registered = storedSession(sessionRequest.result, session);
      if (registered.existingStorageIds.includes(storageId)) throw archiveError('No se puede escribir sobre un archivo ya incorporado.', 'ARCHIVE_OWNERSHIP');
      const ownerRequest = metadata.get(storageKey(storageId));
      ownerRequest.onsuccess = context.guard(() => {
        const found = ownerRequest.result;
        if (found && (found.kind !== 'storage' || found.sessionId !== session.id || found.status !== 'staging')) throw archiveError('La ubicación del archivo pertenece a otra importación.', 'ARCHIVE_OWNERSHIP');
        const owner = found || { id: storageKey(storageId), kind: 'storage', storageId, sessionId: session.id, status: 'staging', rows: 0, maxRow: 0 };
        if (!registered.storageIds.includes(storageId)) registered.storageIds.push(storageId);
        const eligible = new Set([...registered.existingStorageIds, ...registered.storageIds]);
        const primaryCache = new Map(), identityCache = new Map();
        const result = { records: [], duplicates: 0, conflicts: 0 };
        let index = 0;
        const compare = (candidate, previous) => {
          if (businessSignature(candidate.record) === businessSignature(previous)) result.duplicates++;
          else result.conflicts++;
        };
        const insert = candidate => {
          store.add({ storageId, row: candidate.row, date: candidate.record.date, branch: candidate.record.branch, record: candidate.record,
            ...(candidate.identity ? { identity: candidate.identity } : {}) });
          primaryCache.set(candidate.row, candidate.record);
          if (candidate.identity) identityCache.set(candidate.identity, candidate.record);
          owner.rows++;
          owner.maxRow = Math.max(owner.maxRow, candidate.row);
          result.records.push(candidate.record);
        };
        const finish = () => { metadata.put(owner); metadata.put(registered); context.result(result); };
        const afterPrimary = candidate => {
          if (!candidate.identity) { insert(candidate); return false; }
          if (identityCache.has(candidate.identity)) {
            const previous = identityCache.get(candidate.identity);
            if (previous) compare(candidate, previous); else insert(candidate);
            return false;
          }
          const request = store.index('identity').openCursor(IDBKeyRange.only(candidate.identity));
          request.onsuccess = context.guard(() => {
            const cursor = request.result;
            if (cursor && !eligible.has(cursor.value.storageId)) { cursor.continue(); return; }
            const previous = cursor ? cursor.value.record : null;
            identityCache.set(candidate.identity, previous);
            if (previous) compare(candidate, previous); else insert(candidate);
            advance();
          });
          return true;
        };
        const advance = () => {
          while (index < candidates.length) {
            const candidate = candidates[index++];
            if (primaryCache.has(candidate.row)) { compare(candidate, primaryCache.get(candidate.row)); continue; }
            // Streaming source rows normally increase: do not issue an extra
            // IndexedDB read for every new row in the common append-only path.
            if (candidate.row <= owner.maxRow) {
              const request = store.get([storageId, candidate.row]);
              request.onsuccess = context.guard(() => {
                if (request.result) { primaryCache.set(candidate.row, request.result.record); compare(candidate, request.result.record); advance(); }
                else if (!afterPrimary(candidate)) advance();
              });
              return;
            }
            if (afterPrimary(candidate)) return;
          }
          finish();
        };
        advance();
      });
    });
  });
  if (!session.storageIds.includes(storageId)) session.storageIds.push(storageId);
  return staged;
}

export async function commitArchiveImport(session, inputMetadata) {
  sessionInput(session);
  if (!plain(inputMetadata) || inputMetadata.id !== session.id) throw archiveError('La versión a confirmar no corresponde a esta importación.', 'ARCHIVE_INVALID');
  const metadataValue = clone(inputMetadata), includedIds = sourceIds(metadataValue), included = new Set(includedIds);
  return transaction(['metadata', 'records'], 'readwrite', (tx, context) => {
    const metadata = tx.objectStore('metadata'), records = tx.objectStore('records');
    const sessionRequest = metadata.get(sessionKey(session.id));
    sessionRequest.onsuccess = context.guard(() => {
      const registered = storedSession(sessionRequest.result, session);
      const activeRequest = metadata.get('active');
      activeRequest.onsuccess = context.guard(() => {
        const active = pointer(activeRequest.result);
        if (!sameBase(active, registered)) throw changedArchive();
        if (registered.mode === 'append' && registered.existingStorageIds.some(id => !included.has(id))) throw archiveError('Una incorporación no puede omitir fuentes del histórico anterior.', 'ARCHIVE_INVALID');
        const existing = new Set(registered.existingStorageIds);
        const allowedNew = new Set([...registered.storageIds, ...session.storageIds]);
        if (includedIds.some(id => !existing.has(id) && !allowedNew.has(id))) throw archiveError('La versión incluye un archivo que no pertenece a esta importación.', 'ARCHIVE_OWNERSHIP');
        const toCheck = [...new Set([...registered.storageIds, ...includedIds.filter(id => !existing.has(id))])];
        const owners = [];
        let position = 0;
        const finish = () => {
          for (const owner of owners) {
            if (included.has(owner.storageId)) metadata.put({ ...owner, status: 'committed', archiveId: session.id });
            else {
              records.delete(IDBKeyRange.bound([owner.storageId, 0], [owner.storageId, ARCHIVE_MAX_ROW]));
              metadata.delete(owner.id);
            }
          }
          metadata.add({ id: session.id, kind: 'archive', metadata: metadataValue });
          metadata.put({ ...registered, storageIds: owners.filter(owner => included.has(owner.storageId)).map(owner => owner.storageId), status: 'committed', committedAt: new Date().toISOString() });
          metadata.put({ id: 'active', kind: 'pointer', archiveId: session.id, revision: nextRevision(active) });
          context.result(metadataValue);
        };
        const next = () => {
          if (position >= toCheck.length) { finish(); return; }
          const id = toCheck[position++], request = metadata.get(storageKey(id));
          request.onsuccess = context.guard(() => {
            let owner = request.result;
            if (!owner) owner = { id: storageKey(id), kind: 'storage', storageId: id, sessionId: session.id, status: 'staging', rows: 0, maxRow: 0 };
            if (owner.kind !== 'storage' || owner.sessionId !== session.id || owner.status !== 'staging') throw archiveError('Un archivo de esta versión pertenece a otra importación.', 'ARCHIVE_OWNERSHIP');
            if (!included.has(id) && owner.rows > 0) throw archiveError('La versión no incluye todos los renglones preparados. Se conserva la versión anterior.', 'ARCHIVE_INVALID');
            const source = metadataValue.sources.find(source => source.storageId === id);
            if (source && source.accepted !== undefined && source.accepted !== owner.rows) throw archiveError('El conteo de renglones incorporados no coincide con el archivo preparado.', 'ARCHIVE_INVALID');
            owners.push(owner);
            next();
          });
        };
        next();
      });
    });
  });
}

export async function abortArchiveImport(session) {
  sessionInput(session);
  return transaction(['metadata', 'records'], 'readwrite', (tx, context) => {
    const metadata = tx.objectStore('metadata'), records = tx.objectStore('records'), request = metadata.get(sessionKey(session.id));
    request.onsuccess = context.guard(() => {
      if (!request.result) { context.result({ deleted: 0 }); return; }
      const registered = storedSession(request.result, session, { terminal: true });
      if (registered.status !== 'staging') { context.result({ deleted: 0, status: registered.status }); return; }
      const activeRequest = metadata.get('active');
      activeRequest.onsuccess = context.guard(() => {
        const active = pointer(activeRequest.result);
        const proceed = activeIds => {
          let position = 0, deleted = 0;
          const next = () => {
            if (position >= registered.storageIds.length) {
              metadata.put({ ...registered, storageIds: [], status: 'aborted', abortedAt: new Date().toISOString() });
              context.result({ deleted }); return;
            }
            const id = registered.storageIds[position++], ownerRequest = metadata.get(storageKey(id));
            ownerRequest.onsuccess = context.guard(() => {
              const owner = ownerRequest.result;
              if (owner?.kind === 'storage' && owner.sessionId === session.id && owner.status === 'staging') {
                if (activeIds.has(id)) throw archiveError('No se puede eliminar un archivo utilizado por la versión activa.', 'ARCHIVE_OWNERSHIP');
                records.delete(IDBKeyRange.bound([id, 0], [id, ARCHIVE_MAX_ROW]));
                metadata.delete(owner.id);
                deleted += owner.rows;
              }
              next();
            });
          };
          next();
        };
        if (!active.archiveId) { proceed(new Set()); return; }
        const archiveRequest = metadata.get(active.archiveId);
        archiveRequest.onsuccess = context.guard(() => { proceed(new Set(sourceIds(archiveRequest.result.metadata))); });
      });
    });
  });
}

export async function clearActiveArchive() {
  return transaction(['metadata'], 'readwrite', (tx, context) => {
    const store = tx.objectStore('metadata'), request = store.get('active');
    request.onsuccess = context.guard(() => {
      const active = pointer(request.result);
      store.put({ id: 'active', kind: 'pointer', archiveId: null, revision: nextRevision(active) });
      context.result(undefined);
    });
  });
}

function cleanSearch(value) { return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim(); }
function filterDate(value, label) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(`${value}T00:00:00Z`)) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) throw archiveError(`${label} no es una fecha válida.`, 'ARCHIVE_FILTER');
  return value;
}
function compileFilters(filters = {}) {
  const branch = filters.branch && filters.branch !== 'all' ? String(filters.branch) : null;
  const product = filters.product && filters.product !== 'all' ? String(filters.product) : null;
  let start = filterDate(filters.start || filters.dateFrom, 'El inicio del periodo') || '0000-00-00';
  let end = filterDate(filters.end || filters.dateTo, 'El final del periodo') || '9999-99-99';
  if (filters.year && filters.year !== 'all') {
    if (!/^\d{4}$/.test(String(filters.year))) throw archiveError('El año de consulta no es válido.', 'ARCHIVE_FILTER');
    start = start > `${filters.year}-01-01` ? start : `${filters.year}-01-01`;
    end = end < `${filters.year}-12-31` ? end : `${filters.year}-12-31`;
  }
  const search = cleanSearch(filters.search || '');
  return { start, end, possible: start <= end && (!branch || ['001', '002', '003'].includes(branch)),
    test: record => (!branch || record.branch === branch) && (!product || record.code === product)
      && (!search || cleanSearch(`${record.code} ${record.product}`).includes(search)) };
}

export async function queryArchiveRecords(metadata, filters = {}, { limit = ARCHIVE_QUERY_LIMIT, signal, onProgress } = {}) {
  positive(limit, 'El límite de consulta');
  if (limit > ARCHIVE_QUERY_LIMIT) throw archiveError('La consulta interactiva permite hasta 200,000 renglones. Reduce el periodo o exporta el histórico por bloques.', 'ARCHIVE_QUERY_LIMIT');
  const result = [];
  await scanArchiveRecords(metadata, filters, record => {
    if (result.length >= limit) throw archiveError(`La selección supera ${limit.toLocaleString('es-MX')} renglones. Reduce el periodo, la sucursal o el producto. No se muestran cifras parciales.`, 'ARCHIVE_QUERY_LIMIT');
    result.push(record);
  }, {signal,onProgress});
  return result;
}

export async function scanArchiveRecords(metadata, filters, visit, {signal,onProgress}={}) {
  const ids = sourceIds(metadata), compiled = compileFilters(filters);
  let scanned = 0, matched = 0, completedSources = 0;
  const progress = done => onProgress?.({ rowsRead: scanned, scanned, matched, completedSources, totalSources: ids.length, done });
  checkAbort(signal);
  if (!compiled.possible) { progress(true); return; }
  for (const storageId of ids) {
    checkAbort(signal);
    await transaction(['records'], 'readonly', (tx, context) => {
      const index = tx.objectStore('records').index('storageDate');
      const collect = record => {
        scanned++;
        if (compiled.test(record)) {
          visit(record);
          matched++;
        }
      };
      const scanDay = (range, done) => {
        const request = index.openCursor(range);
        request.onsuccess = context.guard(() => {
          checkAbort(signal);
          const cursor = request.result;
          if (!cursor) {done();return;}
          collect(cursor.value.record);
          if (scanned % 1000 === 0) progress(false);
          cursor.continue();
        });
      };
      const readDay = (key,done) => {
        const size = 20_000;
        const range = IDBKeyRange.only(key);
        const batch = index.getAll(range,size);
        batch.onsuccess = context.guard(() => {
          checkAbort(signal);
          if (batch.result.length === size) {scanDay(range,done);return;}
          for (const {record} of batch.result) collect(record);
          progress(false);
          done();
        });
      };
      const nextDay = (date, exclude) => {
        checkAbort(signal);
        if (exclude && date === compiled.end) return;
        const range = IDBKeyRange.bound([storageId,date],[storageId,compiled.end],exclude);
        const request = index.openKeyCursor(range);
        request.onsuccess = context.guard(() => {
          const key = request.result?.key;
          if (key) readDay(key,()=>nextDay(key[1],true));
        });
      };
      if (compiled.start === compiled.end) readDay([storageId,compiled.start],()=>{});
      else nextDay(compiled.start,false);
    }, { signal });
    completedSources++;
    progress(false);
  }
  checkAbort(signal); progress(true);
}

export async function* iterateArchiveRecords(metadata, { batchSize = 2000, signal } = {}) {
  positive(batchSize, 'El tamaño del bloque de exportación');
  const ids = sourceIds(metadata);
  for (const storageId of ids) {
    let after = null;
    while (true) {
      checkAbort(signal);
      const wrappers = await transaction(['records'], 'readonly', (tx, context) => {
        const range = IDBKeyRange.bound([storageId, after ?? 0], [storageId, ARCHIVE_MAX_ROW], after !== null, false);
        const request = tx.objectStore('records').getAll(range, batchSize);
        request.onsuccess = context.guard(() => { context.result(request.result); });
      }, { signal });
      if (!wrappers.length) break;
      after = wrappers.at(-1).row;
      yield wrappers.map(value => value.record);
      checkAbort(signal);
      if (wrappers.length < batchSize) break;
    }
  }
}
