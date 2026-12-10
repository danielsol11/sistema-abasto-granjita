// Historical files and calendar remain in the current browser, not on a server.
const DB_NAME = 'granjita-planeacion-local';
const STORE = 'state';
const STATE_KEY = 'main';
const OPERATIONS_PREFIX = 'operations:';
const FALLBACK_KEY = 'granjita-planeacion-state-v1';
const MODE_KEY = 'granjita-planeacion-storage-mode';
const MAX_FALLBACK_CHARS = 4 * 1024 * 1024;

function local() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) return reject(new Error('IndexedDB no está disponible.'));
    const request = globalThis.indexedDB.open(DB_NAME, 1);
    let settled = false;
    const fail = error => { if (!settled) { settled = true; reject(error); } };
    const timer = setTimeout(() => fail(new Error('El almacenamiento local no respondió. Cierra otras pestañas del sistema y vuelve a intentar.')), 5000);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onerror = () => { clearTimeout(timer); fail(request.error || new Error('No se pudo abrir el almacenamiento local.')); };
    request.onblocked = () => { clearTimeout(timer); fail(new Error('Otra pestaña está bloqueando el almacenamiento local. Ciérrala y vuelve a intentar.')); };
    request.onsuccess = () => {
      clearTimeout(timer);
      if (settled) { request.result.close(); return; }
      settled = true;
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
  });
}

async function transact(mode, operation) {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = operation(tx.objectStore(STORE));
      let result;
      request.onsuccess = () => { result = request.result; };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error || request.error || new Error('No se completó el cambio en el almacenamiento local.'));
      tx.onabort = () => reject(tx.error || new Error('El navegador canceló el guardado local.'));
    });
  } finally { db.close(); }
}

export async function loadOrder(key) {
  return (await transact('readonly', store => store.get(OPERATIONS_PREFIX + key))) ?? null;
}

export async function saveOrder(key, order, expectedRevision) {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      const request = store.get(OPERATIONS_PREFIX + key);
      let conflict = false;
      request.onsuccess = () => {
        if ((request.result?.revision ?? 0) !== expectedRevision) {
          conflict = true;
          tx.abort();
          return;
        }
        store.put(order, OPERATIONS_PREFIX + key);
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(conflict
        ? new Error('Otra pestaña actualizó este pedido. Recarga el borrador y vuelve a aplicar tu cambio.')
        : tx.error || new Error('No se pudo guardar el pedido en este navegador.'));
    });
  } finally { db.close(); }
}

function readFallback() {
  const storage = local();
  if (!storage) return null;
  const raw = storage.getItem(FALLBACK_KEY);
  if (!raw) return null;
  try { return JSON.parse(raw); }
  catch { throw new Error('El respaldo local no se pudo leer. Conserva tus archivos originales y restablece el almacenamiento desde Datos.'); }
}

export async function loadState() {
  const storage = local();
  const mode = storage?.getItem(MODE_KEY);
  if (mode === 'cleared') return null;
  if (mode === 'local') return readFallback();
  try {
    const value = await transact('readonly', store => store.get(STATE_KEY));
    return value ?? readFallback();
  } catch (error) {
    const fallback = readFallback();
    if (fallback !== null) return fallback;
    if (!globalThis.indexedDB && storage) return null;
    throw new Error('No se pudo recuperar el estado guardado en este navegador. Tus archivos originales no se modificaron.', { cause: error });
  }
}

export async function saveState(state) {
  try {
    await transact('readwrite', store => store.put(state, STATE_KEY));
    const storage = local();
    try {
      storage?.removeItem(FALLBACK_KEY);
      storage?.removeItem(MODE_KEY);
    } catch { /* IndexedDB already committed successfully. */ }
    return { storage: 'indexeddb' };
  } catch (error) {
    const storage = local();
    if (!storage) throw new Error('El navegador no permitió guardar. Mantén la pestaña abierta y conserva tus archivos originales.', { cause: error });
    const json = JSON.stringify(state);
    if (json.length > MAX_FALLBACK_CHARS) throw new Error('El respaldo alternativo es demasiado grande. Libera espacio o habilita almacenamiento local; los datos cargados siguen en esta pestaña.', { cause: error });
    try {
      storage.setItem(FALLBACK_KEY, json);
      storage.setItem(MODE_KEY, 'local');
      return { storage: 'localstorage' };
    } catch (fallbackError) {
      throw new Error('No hay espacio suficiente para guardar en este navegador. Los datos siguen en esta pestaña; conserva tus archivos originales.', { cause: fallbackError });
    }
  }
}

export async function clearState() {
  let databaseError;
  try { await transact('readwrite', store => store.delete(STATE_KEY)); }
  catch (error) { databaseError = error; }
  const storage = local();
  let localError;
  try {
    storage?.removeItem(FALLBACK_KEY);
    storage?.setItem(MODE_KEY, 'cleared');
  } catch (error) { localError = error; }
  if (databaseError && globalThis.indexedDB) throw new Error('No se pudo eliminar completamente el respaldo del navegador. Cierra otras pestañas y vuelve a intentar.', { cause: databaseError });
  if (localError || (!globalThis.indexedDB && !storage)) throw new Error('No se pudo restablecer el almacenamiento local.', { cause: localError || databaseError });
}
