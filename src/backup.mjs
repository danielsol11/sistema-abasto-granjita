import { BRANCHES, parseDate } from './engine.mjs';

const IDS = new Set(BRANCHES.map(b => b.id));
const MAX_ROWS = 750000;
const own = (o, key) => Object.prototype.hasOwnProperty.call(o, key);
const fail = message => { throw new Error(message); };

function object(v, label) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || ![Object.prototype, null].includes(Object.getPrototypeOf(v))) fail(`${label} no tiene el formato esperado.`);
  return v;
}
function text(v, label, limit = 1024, required = false) {
  if (typeof v !== 'string' || v.length > limit || (required && !v.trim())) fail(`${label} debe ser texto${required ? ' no vacío' : ''} de hasta ${limit} caracteres.`);
  return v;
}
function integer(v, label, limit = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(v) || v < 0 || v > limit) fail(`${label} debe ser un entero válido mayor o igual a cero.`);
  return v;
}
function date(v, label) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || parseDate(v) !== v) fail(`${label} debe ser una fecha real con formato AAAA-MM-DD.`);
  return v;
}
function dateTime(v, label) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(v) || parseDate(v.slice(0, 10)) !== v.slice(0, 10) || !Number.isFinite(Date.parse(v))) fail(`${label} debe contener una fecha y hora ISO válidas.`);
  const [h, m, s] = v.slice(11, 19).split(':').map(Number);
  if (h > 23 || m > 59 || s > 59) fail(`${label} contiene una hora no válida.`);
  return v;
}
function measure(v, label) {
  if (v !== null && (typeof v !== 'number' || !Number.isFinite(v))) fail(`${label} debe ser un número finito o null.`);
  return v;
}
function list(v, label, limit = 10000, required = false) {
  if (!Array.isArray(v) || v.length > limit || (required && !v.length)) fail(`${label} debe ser una lista${required ? ' no vacía' : ''} de hasta ${limit.toLocaleString('es-MX')} elementos.`);
  return v;
}
function record(value, index) {
  const r = object(value, `El registro ${index + 1}`), label = `El registro ${index + 1}`;
  if (!IDS.has(r.branch)) fail(`${label}: la sucursal debe ser 001, 002 o 003.`);
  if (r.hour !== null && (!Number.isInteger(r.hour) || r.hour < 0 || r.hour > 23)) fail(`${label}: la hora debe ser null o un entero de 0 a 23.`);
  const out = { id: text(r.id, `${label}: identificador`, 1024, true), date: date(r.date, `${label}: fecha`), hour: r.hour, branch: r.branch,
    code: text(r.code, `${label}: código`, 1024, true), product: text(r.product, `${label}: producto`, 4096, true),
    kg: measure(r.kg, `${label}: kilos`), amount: measure(r.amount, `${label}: importe`), unit: text(r.unit, `${label}: presentación`, 256),
    ticket: r.ticket === null ? null : text(r.ticket, `${label}: folio`), sourceId: text(r.sourceId, `${label}: origen`, 1024, true) };
  if (out.kg === null && out.amount === null) fail(`${label} no contiene kilos ni importe para analizar.`);
  if (own(r, 'lineId')) out.lineId = text(r.lineId, `${label}: identificador de renglón`);
  if (own(r, 'measureUnit')) out.measureUnit = text(r.measureUnit, `${label}: unidad de la cantidad`, 256);
  if (own(r, 'quantity')) out.quantity = measure(r.quantity, `${label}: cantidad`);
  return out;
}
function event(value, index) {
  const r = object(value, `La fecha de calendario ${index + 1}`), label = `La fecha de calendario ${index + 1}`;
  if (r.branch !== 'all' && !IDS.has(r.branch)) fail(`${label}: la sucursal no es válida.`);
  if (!['cierre', 'evento'].includes(r.type)) fail(`${label}: el tipo no es válido.`);
  const start = date(r.start, `${label}: inicio`), end = date(r.end, `${label}: fin`);
  if (start > end) fail(`${label}: la fecha final es anterior a la inicial.`);
  return { id: text(r.id, `${label}: identificador`, 1024, true), branch: r.branch, start, end, type: r.type,
    title: text(r.title, `${label}: título`, 512, true), note: own(r, 'note') ? text(r.note, `${label}: nota`, 10000) : '' };
}
function source(value, index) {
  const r = object(value, `El archivo de origen ${index + 1}`), label = `El archivo de origen ${index + 1}`;
  const out = { name: text(r.name, `${label}: nombre`, 1024, true), signature: text(r.signature, `${label}: firma`, 1024, true), rows: integer(r.rows, `${label}: renglones`, MAX_ROWS) };
  if (own(r, 'accepted')) { out.accepted = integer(r.accepted, `${label}: renglones incorporados`, MAX_ROWS); if (out.accepted > out.rows) fail(`${label}: los renglones incorporados superan los leídos.`); }
  if (own(r, 'size')) out.size = integer(r.size, `${label}: tamaño`);
  if (own(r, 'sheet')) out.sheet = text(r.sheet, `${label}: hoja`);
  if (own(r, 'encoding')) out.encoding = text(r.encoding, `${label}: codificación`, 128);
  if (own(r, 'delimiter')) { if (![',', ';', '\t'].includes(r.delimiter)) fail(`${label}: el separador no es válido.`); out.delimiter = r.delimiter; }
  if (own(r, 'date1904')) { if (typeof r.date1904 !== 'boolean') fail(`${label}: el indicador de calendario no es válido.`); out.date1904 = r.date1904; }
  if (own(r, 'importedAt')) out.importedAt = dateTime(r.importedAt, `${label}: fecha de importación`);
  return out;
}
function metadata(value, rowCount) {
  const r = object(value, 'La información del conjunto');
  if (typeof r.demo !== 'boolean') fail('El indicador de demostración debe ser verdadero o falso.');
  const out = { demo: r.demo };
  if (own(r, 'synthetic')) { if (typeof r.synthetic !== 'boolean') fail('El indicador de datos sintéticos no es válido.'); out.synthetic = r.synthetic; }
  if (own(r, 'importedAt')) out.importedAt = dateTime(r.importedAt, 'La fecha de importación');
  if (own(r, 'createdAt')) out.createdAt = typeof r.createdAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.createdAt) ? date(r.createdAt, 'La fecha de creación') : dateTime(r.createdAt, 'La fecha de creación');
  for (const key of ['title', 'source']) if (own(r, key)) out[key] = text(r[key], `La información ${key}`, 4096);
  for (const key of ['start', 'end']) if (own(r, key)) out[key] = date(r[key], `El periodo ${key}`);
  if (out.start && out.end && out.start > out.end) fail('El periodo del conjunto no es válido.');
  if (own(r, 'rows')) { out.rows = integer(r.rows, 'El número de renglones del conjunto', MAX_ROWS); if (out.rows !== rowCount) fail('El número de renglones declarado no coincide con el respaldo.'); }
  return out;
}
function filters(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return undefined;
  const out = {};
  if (value.branch === 'all' || IDS.has(value.branch)) out.branch = value.branch;
  if (typeof value.product === 'string' && value.product.length <= 1024) out.product = value.product;
  if (['kg', 'amount'].includes(value.metric)) out.metric = value.metric;
  for (const key of ['start', 'end', 'planningStart']) {
    if (value[key] === '') out[key] = '';
    else if (typeof value[key] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value[key]) && parseDate(value[key]) === value[key]) out[key] = value[key];
  }
  if (out.start && out.end && out.start > out.end) { delete out.start; delete out.end; }
  return Object.keys(out).length ? out : undefined;
}
function lastImport(value) {
  if (value == null) return null;
  const r = object(value, 'El resumen de importación'), out = {};
  if (r.stats != null) { const stats = object(r.stats, 'Las cifras de importación'); out.stats = {}; for (const key of ['input', 'accepted', 'rejected', 'excluded', 'duplicates', 'missingKg', 'missingAmount', 'missingHour', 'issueCount']) if (own(stats, key)) out.stats[key] = integer(stats[key], `La cifra de importación ${key}`); }
  if (r.warnings != null) out.warnings = list(r.warnings, 'Las advertencias').map(v => text(v, 'La advertencia', 10000));
  if (r.issues != null) out.issues = list(r.issues, 'Las observaciones').map((value, i) => {
    const item = object(value, `La observación ${i + 1}`), sanitized = {};
    if (own(item, 'row')) sanitized.row = integer(item.row, 'El número de fila de la observación');
    for (const key of ['field', 'id', 'existingId']) if (own(item, key)) sanitized[key] = text(item[key], 'El campo de la observación');
    if (own(item, 'reason')) sanitized.reason = text(item.reason, 'El motivo de la observación', 10000);
    if (own(item, 'severity')) { if (!['info', 'warning', 'error'].includes(item.severity)) fail('El nivel de una observación no es válido.'); sanitized.severity = item.severity; }
    return sanitized;
  });
  return out;
}

/** Strict validation: never replace a live dataset with coerced or corrupt values. */
export function validateBackup(value) {
  const r = object(value, 'El respaldo');
  if (r.version !== 1) fail('El archivo no corresponde a la versión 1 de un respaldo de Granjita.');
  const records = list(r.records, 'Las ventas del respaldo', MAX_ROWS, true).map(record);
  if (new Set(records.map(v => v.id)).size !== records.length) fail('El respaldo contiene identificadores de venta repetidos.');
  const calendar = list(r.calendar, 'El calendario').map(event);
  if (new Set(calendar.map(v => v.id)).size !== calendar.length) fail('El calendario contiene identificadores repetidos.');
  const sources = list(r.sources, 'Los archivos de origen').map(source);
  if (new Set(sources.map(v => v.signature)).size !== sources.length) fail('El respaldo repite una firma de archivo de origen.');
  const out = { version: 1, records, calendar, sources, meta: metadata(r.meta, records.length), lastImport: lastImport(r.lastImport) };
  const selected = filters(r.filters); if (selected) out.filters = selected;
  return out;
}
