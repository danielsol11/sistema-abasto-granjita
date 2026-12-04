import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_LOCAL_FILE_BYTES = 64 * 1024 * 1024;
export const DEFAULT_WORKSPACE_ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const TYPES = Object.freeze({ '.csv':'text/csv', '.tsv':'text/tab-separated-values', '.xls':'application/vnd.ms-excel', '.xlsx':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });

export class LocalImportError extends Error {
  constructor(status, message) { super(message); this.name = 'LocalImportError'; this.status = status; }
}

function within(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function forbiddenComponent(value) {
  return value.split(/[\\/]+/).some(component => component === '..' || (component.startsWith('.') && component !== '.'));
}

function maxBytesOf(value) {
  const limit = value ?? MAX_LOCAL_FILE_BYTES;
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > MAX_LOCAL_FILE_BYTES) throw new TypeError('El límite de lectura no es válido.');
  return limit;
}

function fileError(error) {
  if (error instanceof LocalImportError) return error;
  if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return new LocalImportError(404, 'No se encontró el archivo. Revisa la ruta y vuelve a intentar.');
  if (error?.code === 'EACCES' || error?.code === 'EPERM') return new LocalImportError(403, 'No hay permiso para leer ese archivo.');
  return new LocalImportError(400, 'No se pudo leer el archivo seleccionado.');
}

/** Resolve a read-only import inside the configured workspace. No file is modified. */
export async function resolveLocalFile(input, { workspaceRoot = DEFAULT_WORKSPACE_ROOT, maxBytes } = {}) {
  const limit = maxBytesOf(maxBytes);
  if (typeof input !== 'string') throw new LocalImportError(400, 'Escribe la ruta del archivo que quieres cargar.');
  let selection = input.trim();
  if (selection.startsWith('"') && selection.endsWith('"') && selection.length > 1) selection = selection.slice(1, -1).trim();
  if (!selection || selection.length > 4096 || /[\0\r\n]/.test(selection)) throw new LocalImportError(400, 'La ruta del archivo no es válida.');
  if (/^[\\/]{2}/.test(selection)) throw new LocalImportError(403, 'Selecciona un archivo local dentro de la carpeta del proyecto.');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(selection)) throw new LocalImportError(400, 'Usa una ruta de archivo local, no una dirección web.');
  if (selection.replace(/^[A-Za-z]:/, '').includes(':')) throw new LocalImportError(403, 'No se permite acceder a ese archivo.');
  if (forbiddenComponent(selection)) throw new LocalImportError(403, 'No se permite acceder a carpetas ocultas o protegidas.');

  const root = path.resolve(workspaceRoot), candidate = path.resolve(root, selection);
  if (!within(root, candidate)) throw new LocalImportError(403, 'El archivo debe estar dentro de la carpeta Empresa_Codex.');
  if (forbiddenComponent(path.relative(root, candidate))) throw new LocalImportError(403, 'No se permite acceder a carpetas ocultas o protegidas.');
  if (!TYPES[path.extname(candidate).toLowerCase()]) throw new LocalImportError(415, 'Selecciona un archivo CSV, TSV, XLS o XLSX.');

  try {
    const [realRoot, realPath] = await Promise.all([fs.realpath(root), fs.realpath(candidate)]);
    if (!within(realRoot, realPath)) throw new LocalImportError(403, 'El archivo debe estar dentro de la carpeta Empresa_Codex.');
    if (forbiddenComponent(path.relative(realRoot, realPath))) throw new LocalImportError(403, 'No se permite acceder a carpetas ocultas o protegidas.');
    const type = TYPES[path.extname(realPath).toLowerCase()];
    if (!type) throw new LocalImportError(415, 'Selecciona un archivo CSV, TSV, XLS o XLSX.');
    const stat = await fs.stat(realPath);
    if (!stat.isFile()) throw new LocalImportError(415, 'La ruta debe señalar un archivo, no una carpeta.');
    if (stat.size > limit) throw new LocalImportError(413, 'El archivo supera el límite de 64 MB. Divide la base antes de cargarla.');
    return { realPath, realRoot, filename:path.basename(realPath), type, size:stat.size, maxBytes:limit, identity:{ dev:stat.dev, ino:stat.ino, size:stat.size, mtimeMs:stat.mtimeMs, ctimeMs:stat.ctimeMs } };
  } catch (error) { throw fileError(error); }
}

function sameFile(before, after) {
  return before.dev === after.dev && before.ino === after.ino && before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs;
}

/** Read at most 64 MiB, checking the canonical path and file identity again. */
export async function readLocalFile(input, options = {}) {
  const resolved = await resolveLocalFile(input, options);
  let handle;
  try {
    handle = await fs.open(resolved.realPath, 'r');
    const opened = await handle.stat();
    if (!opened.isFile() || !sameFile(resolved.identity, opened)) throw new LocalImportError(409, 'El archivo cambió durante la lectura. Vuelve a seleccionarlo.');
    const chunks = [], block = Buffer.allocUnsafe(64 * 1024);
    let total = 0;
    while (true) {
      const { bytesRead } = await handle.read(block, 0, Math.min(block.length, resolved.maxBytes - total + 1), null);
      if (!bytesRead) break;
      total += bytesRead;
      if (total > resolved.maxBytes) throw new LocalImportError(413, 'El archivo supera el límite de 64 MB. Divide la base antes de cargarla.');
      chunks.push(Buffer.from(block.subarray(0, bytesRead)));
    }
    const canonical = await fs.realpath(resolved.realPath);
    if (!within(resolved.realRoot, canonical) || forbiddenComponent(path.relative(resolved.realRoot, canonical))) throw new LocalImportError(403, 'No se permite acceder a ese archivo.');
    const [current, finalHandle] = await Promise.all([fs.stat(canonical), handle.stat()]);
    if (!sameFile(opened, current) || !sameFile(opened, finalHandle) || total !== opened.size) throw new LocalImportError(409, 'El archivo cambió durante la lectura. Vuelve a seleccionarlo.');
    return { bytes:Buffer.concat(chunks, total), filename:resolved.filename, type:resolved.type, size:total };
  } catch (error) { throw fileError(error); }
  finally { if (handle) await handle.close(); }
}
