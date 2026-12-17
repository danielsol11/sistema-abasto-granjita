/** Historical sales engine. No network, browser storage, stock or order writes. */
export const BRANCHES = Object.freeze([
  { id: '001', name: 'Corralito', color: '#BD414C' },
  { id: '002', name: 'Calpulalpan', color: '#447FC1' },
  { id: '003', name: 'Calle 7', color: '#4EAA66' },
]);

const WEEKDAYS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const MONTHS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const DAY = 86_400_000;
const clean = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const header = (v) => clean(v).replace(/[^a-z0-9]/g, '');
const missing = (v) => v == null || (typeof v === 'string' && /^(?:\s*|n\/?a|null|s\/?d|sin dato|-)$/i.test(v.trim()));
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const sum = (values) => values.reduce((a, b) => a + b, 0);
const mean = (values) => values.length ? sum(values) / values.length : null;
const unique = (values) => [...new Set(values)];
const stamp = (date) => Date.parse(`${date}T00:00:00Z`);
const dateString = (milliseconds) => new Date(milliseconds).toISOString().slice(0, 10);
const addDays = (date, count) => dateString(stamp(date) + count * DAY);
const weekdayCache = new Map();
const weekday = (date) => {
  if (!weekdayCache.has(date)) weekdayCache.set(date, (new Date(stamp(date)).getUTCDay() + 6) % 7);
  return weekdayCache.get(date);
};

function validDate(y, m, d) {
  if (!Number.isInteger(y) || y < 1900 || y > 2199 || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  const value = new Date(Date.UTC(y, m - 1, d));
  if (value.getUTCFullYear() !== y || value.getUTCMonth() !== m - 1 || value.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function parseDate(value, options = {}) {
  if (missing(value)) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : validDate(value.getFullYear(), value.getMonth() + 1, value.getDate());
  if (typeof value === 'number') {
    const offset = options.date1904 ? 1462 : 0;
    if (!Number.isFinite(value) || value < (options.date1904 ? 0 : 1) || value + offset > 109_574) return null;
    return dateString(Date.UTC(1899, 11, 30) + (Math.floor(value) + offset) * DAY);
  }
  const text = String(value).trim();
  let match = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T].*)?$/);
  if (match) return validDate(+match[1], +match[2], +match[3]);
  match = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s.*)?$/);
  if (match) return validDate(+match[3], +match[2], +match[1]);
  if ((options.date1904 ? /^\d{1,6}(?:\.\d+)?$/ : /^\d{4,6}(?:\.\d+)?$/).test(text)) return parseDate(Number(text), options);
  return null;
}

export function parseHour(value) {
  if (missing(value)) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getHours();
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null;
    if (value < 1) return Math.min(23, Math.floor(value * 24 + 1e-7));
    return Number.isInteger(value) && value < 24 ? value : null;
  }
  let text = clean(value).replace(/\s*([ap])\.?\s*m\.?$/, ' $1m');
  const iso = text.match(/[t ](\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(?:z|[+-]\d\d:?\d\d)?$/i);
  if (iso) text = iso[1];
  const match = text.match(/^(\d{1,2})(?::(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(am|pm)?$/);
  if (match) {
    let hour = +match[1];
    if (+(match[2] || 0) > 59 || +(match[3] || 0) > 59) return null;
    if (match[4]) {
      if (hour < 1 || hour > 12) return null;
      hour = hour % 12 + (match[4] === 'pm' ? 12 : 0);
    }
    return hour >= 0 && hour <= 23 ? hour : null;
  }
  if (/^0?[.,]\d+$/.test(text)) return parseHour(Number(text.replace(',', '.')));
  return null;
}

/** Parses numbers without treating absent or malformed values as zero. */
export function parseNumber(value) {
  if (missing(value)) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  let text = String(value).trim();
  let negative = false;
  if (/^\(.*\)$/.test(text)) { negative = true; text = text.slice(1, -1); }
  text = text.replace(/(?:MXN|USD|EUR|CAD)/ig, '').replace(/[$€£\s\u00a0]/g, '');
  if (!/^[+-]?[\d.,]+$/.test(text)) return NaN;
  if (text.includes(',') && text.includes('.')) {
    const commaDecimal = text.lastIndexOf(',') > text.lastIndexOf('.');
    if (commaDecimal) {
      if (!/^[+-]?(?:\d{1,3}(?:\.\d{3})+|\d+),\d+$/.test(text)) return NaN;
      text = text.replace(/\./g, '').replace(',', '.');
    } else {
      if (!/^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d+$/.test(text)) return NaN;
      text = text.replace(/,/g, '');
    }
  } else if (text.includes(',')) {
    if (/^[+-]?\d{1,3}(?:,\d{3})+$/.test(text)) text = text.replace(/,/g, '');
    else if (/^[+-]?\d+,\d+$/.test(text)) text = text.replace(',', '.');
    else return NaN;
  }
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return NaN;
  const number = Number(text);
  return Number.isFinite(number) ? (negative ? -number : number) : NaN;
}

export function normalizeBranch(value) {
  const text = clean(value).replace(/[\s_]+/g, ' ');
  if (/^0*1(?:\.0+)?$/.test(text) || /\bcorral(?:ito)?\b/.test(text) || /^001\b/.test(text)) return '001';
  if (/^0*2(?:\.0+)?$/.test(text) || /calpulalpan|\bcalpu\b/.test(text) || /^002\b/.test(text)) return '002';
  if (/^0*3(?:\.0+)?$/.test(text) || /calle\s*0?7\b/.test(text) || /^003\b/.test(text)) return '003';
  return null;
}

export function inferMapping(headers) {
  const byKey = new Map(headers.map((name) => [header(name), name]));
  const pick = (...names) => names.map(header).map((name) => byKey.get(name)).find(Boolean) || '';
  const hasDescription = pick('descripcion', 'nombre_producto', 'descripcion_sin_clasificacion');
  return {
    date: pick('fecha_solo_dia', 'fecha_sin_hora', 'fecha_venta', 'fecha', 'date'),
    // A timestamp in fecha may supply the hour even when date uses fecha_sin_hora.
    // Parseability alone does not establish that this is the customer's purchase time.
    hour: pick('hora_venta', 'hora', 'hour') || pick('fecha'),
    branch: pick('sucursal_codigo', 'codigo_sucursal', 'sucursal', 'sucursal_nombre', 'branch', 'almacen_nombre', 'almacen'),
    // Warehouse database IDs are not branch codes. Keep this separate for an
    // explicit catalog/override; never reinterpret database IDs as branch codes.
    warehouseId: pick('almacen_id', 'id_almacen'),
    code: pick('codigo_producto_base', 'codigo_producto', 'codigo_sap', 'codigo', 'sku', ...(hasDescription ? ['producto'] : [])),
    product: hasDescription || pick('nombre_producto', 'producto', 'product', 'articulo'),
    kg: pick('kilos', 'kilogramos', 'kg', 'peso_kg', 'cantidad_kg', 'kilos_vendidos', 'peso_real'),
    amount: pick('importe', 'ventas', 'importe_total', 'total_venta', 'venta_total', 'monto', 'amount'),
    // Commercial presentation and quantity measurement are separate. A Cj,
    // Mesa or C line can still have its quantity explicitly measured in kg.
    unit: pick('presentacion', 'clasificacion', 'um', 'unidad_medida', 'unidad_de_medida', 'unidad', 'unit'),
    measureUnit: pick('um', 'unidad_medida', 'unidad_de_medida', 'unidad', 'measure_unit', 'unidad_cantidad'),
    quantity: pick('cantidad', 'quantity', 'cant'),
    ticket: pick('folio_nota_de_venta', 'folio_nota', 'folio_venta', 'ticket', 'folio', 'nota'),
    movement: pick('tipo_movimiento', 'tipo_venta', 'movimiento'),
    cancelled: pick('cancelada', 'cancelado', 'cancelled', 'anulada'),
    origin: pick('origen', 'sistema_origen', 'source_system'),
    // linea in the supplied schema is a commercial category, not a unique row.
    lineId: pick('detalle_id', 'id_detalle', 'id_renglon', 'id_linea', 'numero_linea', 'renglon'),
  };
}

function hash(text) {
  let value = 2166136261;
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 16777619);
  return (value >>> 0).toString(36);
}

export function normalizeRows(rows, mapping = inferMapping(Object.keys(rows[0] || {})), options = {}) {
  const records = [], issues = [], seenLines = new Map();
  const overrideRequested = options.branchOverride != null && options.branchOverride !== '';
  const branchOverride = overrideRequested ? normalizeBranch(options.branchOverride) : null;
  if (overrideRequested && !branchOverride) throw new Error('La sucursal confirmada para el archivo no es válida.');
  const inferredOrigin = mapping.origin === undefined ? inferMapping(Object.keys(rows[0] || {})).origin : '';
  const stats = { input: rows.length, accepted: 0, rejected: 0, excluded: 0, duplicates: 0, missingKg: 0, missingAmount: 0, missingHour: 0, issueCount: 0 };
  const issue = (row, field, reason, severity = 'error') => {
    stats.issueCount++;
    if (issues.length < (options.maxIssues ?? 2000)) issues.push({ row, field, reason, severity });
  };
  const read = (row, key) => mapping[key] ? row[mapping[key]] : null;
  rows.forEach((row, index) => {
    const rowNumber = Number.isInteger(row.__sourceRow) && row.__sourceRow > 0 ? row.__sourceRow : index + 2;
    const sourceId = String(row.__sourceId || options.sourceId || 'archivo');
    const cancelled = clean(read(row, 'cancelled'));
    const movement = clean(read(row, 'movement'));
    if (['1', 'true', 'si', 'yes', 's', 'cancelada', 'cancelado', 'anulada', 'anulado'].includes(cancelled)) {
      stats.excluded++; issue(rowNumber, 'cancelled', 'Venta cancelada excluida.', 'info'); return;
    }
    if (/traspas|transfer|movimiento interno|ajuste(?: de)? inventario/.test(movement)) {
      stats.excluded++; issue(rowNumber, 'movement', 'Movimiento interno excluido de las ventas.', 'info'); return;
    }
    const date = parseDate(read(row, 'date'), { date1904: row.__date1904 === true });
    const branch = branchOverride || normalizeBranch(read(row, 'branch'));
    const code = String(read(row, 'code') ?? '').trim();
    const product = String(read(row, 'product') ?? code).trim();
    let bad = false;
    if (!date) { bad = true; issue(rowNumber, 'date', 'Fecha ausente o inválida.'); }
    if (!branch) { bad = true; issue(rowNumber, 'branch', 'Sucursal ausente, desconocida o ambigua.'); }
    if (!code && !product) { bad = true; issue(rowNumber, 'product', 'Producto y código ausentes.'); }
    const unit = String(read(row, 'unit') ?? '').trim();
    const measureUnit = String(read(row, 'measureUnit') ?? unit).trim();
    const unitIsKg = /^(?:kg|kgs|kilo|kilos|kilogramo|kilogramos)$/.test(clean(measureUnit).replace(/\./g, ''));
    let kgRaw = read(row, 'kg');
    const quantityRaw = read(row, 'quantity');
    const quantity = parseNumber(quantityRaw);
    const kgIsQuantity = ['cantidad', 'quantity', 'cant'].includes(header(mapping.kg || ''));
    if (kgIsQuantity && !(options.quantityIsKg || unitIsKg)) kgRaw = null;
    const deriveKg = missing(kgRaw) && (options.quantityIsKg || unitIsKg);
    if (deriveKg) kgRaw = quantityRaw;
    if (Number.isNaN(quantity)) {
      // Reject malformed driving quantities rather than shifting an export's
      // columns to guess where an omitted empty cell should have been.
      const quantityRequired = !mapping.kg || kgIsQuantity || deriveKg;
      if (quantityRequired) bad = true;
      issue(rowNumber, 'quantity', 'Cantidad con formato no numérico; revisa la estructura del renglón.', quantityRequired ? 'error' : 'warning');
    }
    const kg = parseNumber(kgRaw), amount = parseNumber(read(row, 'amount'));
    if (Number.isNaN(kg)) { bad = true; issue(rowNumber, 'kg', 'Kilos con formato no numérico.'); }
    if (Number.isNaN(amount)) { bad = true; issue(rowNumber, 'amount', 'Importe con formato no numérico.'); }
    if (kg == null && amount == null) { bad = true; issue(rowNumber, 'measures', 'No hay kilos ni importe válidos para analizar.'); }
    if (bad) { stats.rejected++; return; }
    const rawHour = read(row, 'hour');
    const dateHourColumn = ['fecha', 'fechaventa', 'fechafactura', 'date'].includes(header(mapping.hour || ''));
    let hour = parseHour(rawHour);
    if (dateHourColumn && finite(rawHour)) {
      const fraction = rawHour - Math.floor(rawHour);
      hour = fraction > 0 ? parseHour(fraction) : null;
    }
    if (!mapping.hour && typeof read(row, 'date') === 'string' && /[t ]\d{1,2}:\d{2}/i.test(read(row, 'date'))) hour = parseHour(read(row, 'date'));
    const dateOnlyHour = dateHourColumn && (finite(rawHour) || (typeof rawHour === 'string' && !/[t ]\d{1,2}:\d{2}/i.test(rawHour) && parseDate(rawHour)));
    if (hour == null && !missing(rawHour) && !dateOnlyHour) issue(rowNumber, 'hour', 'Hora no interpretable; se conserva la venta sin hora.', 'warning');
    const ticket = missing(read(row, 'ticket')) ? null : String(read(row, 'ticket')).trim();
    const rawLineId = missing(read(row, 'lineId')) ? null : String(read(row, 'lineId')).trim();
    const origin = String(read(row, 'origin') ?? (inferredOrigin ? row[inferredOrigin] : '') ?? '').trim();
    // JSON tuple avoids ambiguous delimiters while preserving separate table IDs.
    const lineId = rawLineId && origin ? JSON.stringify([origin, rawLineId]) : rawLineId;
    if (ticket && lineId) {
      const key = `${branch}\u001f${date}\u001f${ticket}\u001f${lineId}`;
      if (seenLines.has(key)) {
        stats.duplicates++;
        issue(rowNumber, 'lineId', `Línea ya identificada en la fila ${seenLines.get(key)}; se conserva la primera.`, 'warning');
        return;
      }
      seenLines.set(key, rowNumber);
    }
    const productCode = code || `sin-codigo-${hash(product)}`;
    records.push({
      id: `${sourceId}:${rowNumber}`, date, hour, branch, code: productCode,
      product: product || code, kg, amount, unit, ticket, sourceId,
      ...(measureUnit ? { measureUnit } : {}),
      ...(finite(quantity) ? { quantity } : {}),
      ...(lineId ? { lineId } : {}),
    });
    stats.accepted++;
    if (kg == null) stats.missingKg++;
    if (amount == null) stats.missingAmount++;
    if (hour == null) stats.missingHour++;
  });
  return { records, issues, stats };
}

export function filterRecords(records, filters = {}) {
  const branch = filters.branch && filters.branch !== 'all' ? normalizeBranch(filters.branch) : null;
  if (filters.branch && filters.branch !== 'all' && !branch) return [];
  const product = filters.product && filters.product !== 'all' ? String(filters.product) : null;
  const start = parseDate(filters.start || filters.dateFrom), end = parseDate(filters.end || filters.dateTo);
  const query = clean(filters.search || '');
  return records.filter((r) => (!branch || r.branch === branch)
    && (!product || r.code === product)
    && (!start || r.date >= start) && (!end || r.date <= end)
    && (!filters.year || filters.year === 'all' || r.date.slice(0, 4) === String(filters.year))
    && (!query || clean(`${r.code} ${r.product}`).includes(query)));
}

/** Only source-row IDs or explicit document-line identities establish duplicates. */
export function mergeRecords(existing, incoming) {
  const records = [...existing], issues = [], identity = new Map();
  let duplicates = 0, conflicts = 0;
  const key = (record) => record.ticket && record.lineId
    ? `line|${record.branch}|${record.date}|${record.ticket}|${record.lineId}`
    : record.sourceId && record.id ? `source|${record.sourceId}|${record.id}` : null;
  const signature = (record) => JSON.stringify([record.date, record.hour, record.branch, record.code, record.product, record.kg, record.amount, record.unit, record.ticket, record.lineId, record.measureUnit ?? null, record.quantity ?? null]);
  for (const record of existing) if (key(record)) identity.set(key(record), record);
  for (const record of incoming) {
    const recordKey = key(record), previous = recordKey ? identity.get(recordKey) : null;
    if (previous) {
      if (signature(previous) === signature(record)) duplicates++;
      else {
        conflicts++;
        issues.push({ id: record.id, existingId: previous.id, reason: 'La misma identidad de línea contiene valores diferentes. Se conserva el registro existente para revisión.', severity: 'warning' });
      }
      continue;
    }
    records.push(record);
    if (recordKey) identity.set(recordKey, record);
  }
  return { records, duplicates, conflicts, issues };
}

function group(records, keyOf) {
  const groups = new Map();
  for (const record of records) {
    const key = keyOf(record);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
  }
  return groups;
}

function totals(records, ticketKeyCache) {
  let kgTotal = 0, amountTotal = 0, kgRows = 0, amountRows = 0, ticketRows = 0, missingHours = 0;
  const tickets = new Set();
  for (const r of records) {
    if (finite(r.kg)) { kgTotal += r.kg; kgRows++; }
    if (finite(r.amount)) { amountTotal += r.amount; amountRows++; }
    if (r.hour == null) missingHours++;
    if (r.ticket) {
      ticketRows++;
      let key = ticketKeyCache?.get(r);
      if (key === undefined) { key = `${r.branch}|${r.date}|${r.ticket}`; ticketKeyCache?.set(r, key); }
      tickets.add(key);
    }
  }
  const ticketCount = tickets.size;
  return {
    kg: kgRows ? kgTotal : null,
    amount: amountRows ? amountTotal : null,
    rows: records.length, operations: ticketRows && ticketRows === records.length ? ticketCount : null,
    ticketCount, ticketRows, missingKgRows: records.length - kgRows,
    missingAmountRows: records.length - amountRows,
    missingHourRows: missingHours,
  };
}

function calendarEntries(calendar) {
  return (calendar || []).map((entry) => ({ ...entry, start: parseDate(entry.start), end: parseDate(entry.end),
    branch: !entry.branch || entry.branch === 'all' ? 'all' : normalizeBranch(entry.branch) }))
    .filter((entry) => entry.start && entry.end && entry.branch && entry.start <= entry.end);
}

function isClosed(date, branch, calendar) {
  return calendar.some((entry) => entry.type === 'cierre' && (entry.branch === 'all' || entry.branch === branch) && entry.start <= date && entry.end >= date);
}

function dayGroups(records, ticketKeyCache) {
  return [...group(records, (r) => `${r.date}|${r.branch}`).entries()].map(([key, rows]) => {
    const [date, branch] = key.split('|');
    return { date, branch, weekday: weekday(date), ...totals(rows, ticketKeyCache) };
  }).sort((a, b) => a.date.localeCompare(b.date) || a.branch.localeCompare(b.branch));
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function datesBetween(start, end) {
  if (!start || !end || end < start) return [];
  const count = Math.floor((stamp(end) - stamp(start)) / DAY) + 1;
  if (count > 11_000) return [];
  return Array.from({ length: count }, (_, i) => addDays(start, i));
}

// The archive sends matching rows once. Only grouped measures, names and folio keys are retained.
export function createSalesSummary(calendar = [], filters = {}) {
  const entries = calendarEntries(calendar), days = new Map(), products = new Map();
  const measures = () => ({rows:0,kg:null,amount:null,missingKgRows:0,missingAmountRows:0});
  const getGroup = (groups,key,initialize) => {
    if (!groups.has(key)) groups.set(key,initialize());
    return groups.get(key);
  };
  function add(target, source) {
    target.rows += source.rows;
    target.missingKgRows += source.missingKgRows;
    target.missingAmountRows += source.missingAmountRows;
    for (const metric of ['kg','amount']) {
      if (finite(source[metric])) target[metric] = (target[metric] ?? 0) + source[metric];
    }
  }
  function visit(record) {
    const {date,branch,code,product,ticket,kg,amount} = record;
    const line = {rows:1,kg,amount,missingKgRows:Number(!finite(kg)),missingAmountRows:Number(!finite(amount))};
    const day = getGroup(days,`${date}|${branch}`,()=>({...measures(),date,branch,ticketRows:0,tickets:new Set()}));
    const item = getGroup(products,code,()=>({...measures(),code,names:new Map()}));
    add(day,line);
    add(item,line);
    item.names.set(product,(item.names.get(product) ?? 0)+1);
    if (ticket) {day.ticketRows++;day.tickets.add(ticket);}
  }
  function finish() {
    const totals = measures(), allDates = new Set(), months = new Map(), branches = new Map();
    const weekdays = WEEKDAYS.map(label=>({...measures(),label,days:0,kgDays:0,amountDays:0}));
    let ticketCount = 0, ticketRows = 0;
    for (const day of days.values()) {
      allDates.add(day.date);
      ticketRows += day.ticketRows;
      ticketCount += day.tickets.size;
      add(totals,day);
      add(getGroup(months,day.date.slice(0,7),measures),day);
      const branch = getGroup(branches,day.branch,()=>({...measures(),dates:new Set()}));
      branch.dates.add(day.date);
      add(branch,day);
      if (isClosed(day.date,day.branch,entries)) continue;
      const group = weekdays[weekday(day.date)];
      add(group,day);
      group.days++;
      if (finite(day.kg)) group.kgDays++;
      if (finite(day.amount)) group.amountDays++;
    }
    const dates = [...allDates].sort();
    const start = parseDate(filters.start || filters.dateFrom) || dates[0] || null;
    const end = parseDate(filters.end || filters.dateTo) || dates.at(-1) || null;
    const range = datesBetween(start,end), selected = normalizeBranch(filters.branch);
    const coverage = BRANCHES.filter(branch=>!selected || branch.id===selected).map(({id,name,color})=>{
      const {dates:seen=new Set(),...values} = branches.get(id) ?? measures();
      const observed = [...seen].sort(), closed = new Set(range.filter(date=>isClosed(date,id,entries)));
      return {...values,branch:id,name,color,first:observed[0] ?? null,last:observed.at(-1) ?? null,
        days:seen.size,closedDays:closed.size,missingDates:range.filter(date=>!seen.has(date) && !closed.has(date)).length};
    });
    const monthly = [...months.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([month,values])=>({
      ...values,date:month+'-01',year:Number(month.slice(0,4)),month:Number(month.slice(5)),
    }));
    return {meta:{start,end},summary:{...totals,dates:dates.length,branches:branches.size,products:products.size,
      operations:ticketRows && ticketRows===totals.rows ? ticketCount : null,ticketCount},monthly,coverage,
      weekdays:weekdays.map(group=>({...group,avgKg:group.kgDays ? group.kg/group.kgDays : null,
        avgAmount:group.amountDays ? group.amount/group.amountDays : null})),
      products:[...products.values()].map(({names,...item})=>({...item,
        product:[...names].sort((a,b)=>b[1]-a[1])[0]?.[0] || item.code}))};
  }
  return {visit,finish};
}

export function createSalesComparison(filters = {}) {
  const {start,end,product='all'} = filters;
  const annualOnly = filters.scope==='years';
  if (!annualOnly && (!start || !end || parseDate(start)!==start || parseDate(end)!==end || start>end)) {
    throw new Error('Elige un rango de fechas válido.');
  }
  const branches = ['001','003','002'].filter(id=>filters.branches?.includes(id));
  if (!branches.length) throw new Error('Selecciona al menos una sucursal.');
  const years = [...new Set(filters.years ?? [])].filter(year=>/^\d{4}$/.test(year)).sort();
  const days = annualOnly ? 0 : Math.round((stamp(end)-stamp(start))/DAY)+1;
  const daily = filters.grain==='day' || (filters.grain!=='month' && days<=62);
  if (daily && days>366) throw new Error('Para rangos de más de 366 días, selecciona la vista mensual.');
  const monthlySlots = [];
  for (let month=annualOnly ? '' : start.slice(0,7); month && month<=end.slice(0,7);) {
    monthlySlots.push(month);
    if (monthlySlots.length>360) throw new Error('Selecciona un rango mensual de hasta 30 años.');
    if (month===end.slice(0,7)) break;
    const year = Number(month.slice(0,4)), number = Number(month.slice(5));
    month = number===12 ? `${String(year+1).padStart(4,'0')}-01` : `${month.slice(0,4)}-${String(number+1).padStart(2,'0')}`;
  }
  const periods = annualOnly ? [] : daily ? datesBetween(start,end) : monthlySlots;
  const metric = filters.metric==='amount' ? 'amount' : 'kg';
  const selected = new Set(branches), annualYears = new Set(years);
  const codes = [...new Set((filters.products ?? [product]).filter(code=>typeof code==='string' && code && code!=='all'))].slice(0,3);
  const groups = new Map((codes.length ? codes : [null]).map(code=>[code,{trend:new Map(),annual:new Map()}]));
  const products = new Map();

  function visit(row) {
    if (!selected.has(row.branch)) return;
    const date = row.date, inRange = !annualOnly && date>=start && date<=end;
    const value = row[metric];
    const group = groups.get(codes.length ? row.code : null);
    if (!group || !finite(value)) return;
    if (inRange) {
      if (!products.has(row.code)) products.set(row.code,{code:row.code,name:row.product || row.code,branches:{},total:0});
      const item = products.get(row.code);
      item.branches[row.branch] = (item.branches[row.branch] ?? 0)+value;
      item.total += value;
    }
    if (inRange) {
      const key = `${row.branch}|${daily?date:date.slice(0,7)}`;
      group.trend.set(key,(group.trend.get(key) ?? 0)+value);
    }
    if (annualYears.has(date.slice(0,4))) {
      const month = date.slice(0,7);
      if (!group.annual.has(month)) group.annual.set(month,{value:0,days:new Set(),branches:{}});
      const point = group.annual.get(month);
      point.value += value;
      point.days.add(`${row.branch}|${date}`);
      point.branches[row.branch]=(point.branches[row.branch] ?? 0)+value;
    }
  }

  function finish() {
    const series = [...groups].map(([code,{trend,annual}])=>({code,
      trend:branches.map(branch=>periods.map(period=>trend.get(`${branch}|${period}`) ?? null)),
      annual:years.map(year=>MONTHS.map((label,index)=>{
        const point = annual.get(`${year}-${String(index+1).padStart(2,'0')}`);
        return {label,value:point?.value ?? null,days:point?.days.size ?? 0,branches:point?.branches ?? {}};
      })),
    }));
    const ranked = codes.length ? codes.map(code=>products.get(code) ?? {code,name:code,branches:{},total:null})
      : [...products.values()].sort((a,b)=>b.total-a.total || a.code.localeCompare(b.code,'es')).slice(0,12);
    return {daily,periods,branches,years,series,trend:series[0].trend,annual:series[0].annual,products:ranked};
  }

  const archiveFilters = {branch:branches.length===1 ? branches[0] : 'all',product:codes.length===1 ? codes[0] : 'all'};
  const yearRanges = years.map(year=>({start:year+'-01-01',end:year+'-12-31',...archiveFilters}));
  const archiveRanges = annualOnly ? yearRanges : [{
    start:[start,...yearRanges.map(range=>range.start)].sort()[0],
    end:[end,...yearRanges.map(range=>range.end)].sort().at(-1),...archiveFilters,
  }];
  return {visit,finish,archiveRanges};
}

export function createRotationSummary(branch,{cutoff=null,windowDays=null}={}) {
  if (!BRANCHES.some(item=>item.id===branch)) throw new Error('Selecciona una sucursal válida.');
  const end=parseDate(cutoff);
  const start=end && Number.isInteger(windowDays) && windowDays>0 ? addDays(end,-(windowDays-1)) : null;
  let lastDate=end;
  const sold=new Map();
  return {
    filters:{branch,start,end},
    visit(row) {
      if (row.branch!==branch || start && row.date<start || end && row.date>end) return;
      if (!lastDate || row.date>lastDate) lastDate=row.date;
      if (!row.code || !(row.kg>0 || row.amount>0)) return;
      if (clean(row.code)==='artvendsa' || ['intereses','productos vendidos en el sistema anterior'].includes(clean(row.product))) return;
      const prior=sold.get(row.code);
      if (!prior || row.date>prior.date) sold.set(row.code,{code:row.code,name:row.product || row.code,date:row.date});
    },
    finish() {
      return {lastDate,products:[...sold.values()].map(item=>({...item,days:Math.round((stamp(lastDate)-stamp(item.date))/DAY)}))
        .filter(item=>!Number.isInteger(windowDays) || windowDays<=0 || item.days<windowDays)
        .sort((a,b)=>b.days-a.days || a.name.localeCompare(b.name,'es'))};
    },
  };
}

export function analyze(allRecords, calendar = [], filters = {}) {
  // Cache only during this synchronous analysis. Caller-owned records are not mutated.
  const ticketKeyCache = new WeakMap();
  const records = filterRecords(allRecords, filters), entries = calendarEntries(calendar);
  const closedRows = records.filter((r) => isClosed(r.date, r.branch, entries));
  const comparable = records.filter((r) => !isClosed(r.date, r.branch, entries));
  const observed = dayGroups(comparable, ticketKeyCache), basic = totals(records, ticketKeyCache);
  const kgDays = observed.filter((d) => finite(d.kg)), amountDays = observed.filter((d) => finite(d.amount));
  const dates = unique(records.map((r) => r.date)).sort();
  const start = parseDate(filters.start || filters.dateFrom) || dates[0] || null;
  const end = parseDate(filters.end || filters.dateTo) || dates.at(-1) || null;
  const selectedBranch = filters.branch && filters.branch !== 'all' ? normalizeBranch(filters.branch) : null;
  const selectedBranches = BRANCHES.filter((b) => !selectedBranch || b.id === selectedBranch);
  const summary = {
    ...basic, dates: dates.length, branchDays: observed.length,
    products: unique(records.map((r) => r.code)).length,
    branches: unique(records.map((r) => r.branch)).length,
    avgDailyKg: mean(kgDays.map((d) => d.kg)), avgDailyAmount: mean(amountDays.map((d) => d.amount)),
    first: dates[0] || null, last: dates.at(-1) || null,
  };
  const daily = [...group(records, (r) => r.date).entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, rows]) => ({
    date, label: `${date.slice(8, 10)}/${date.slice(5, 7)}`, weekday: weekday(date), ...totals(rows, ticketKeyCache),
  }));
  const monthly = [...group(records, (r) => r.date.slice(0, 7)).entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, rows]) => ({
    year: +key.slice(0, 4), month: +key.slice(5, 7), date: `${key}-01`,
    label: `${MONTHS[+key.slice(5, 7) - 1]} ${key.slice(0, 4)}`, ...totals(rows, ticketKeyCache), days: unique(rows.map((r) => r.date)).length,
  }));
  const monthlyByYear = unique(monthly.map((m) => m.year)).sort().map((year) => ({ year, values: monthly.filter((m) => m.year === year) }));
  const comparableWeekdays = group(comparable, (r) => weekday(r.date));
  const observedWeekdays = group(observed, (d) => d.weekday);
  const weekdays = WEEKDAYS.map((label, day) => {
    const rows = comparableWeekdays.get(day) || [], days = observedWeekdays.get(day) || [];
    const k = days.filter((d) => finite(d.kg)), a = days.filter((d) => finite(d.amount));
    return { weekday: day, label, ...totals(rows, ticketKeyCache), days: days.length, kgDays: k.length, amountDays: a.length,
      avgKg: mean(k.map((d) => d.kg)), avgAmount: mean(a.map((d) => d.amount)) };
  });
  const timed = comparable.filter((r) => Number.isInteger(r.hour) && r.hour >= 0 && r.hour <= 23);
  const timedDays = timed.length === comparable.length ? observed : dayGroups(timed, ticketKeyCache);
  const timedCells = group(timed, (r) => `${weekday(r.date)}|${r.hour}`);
  const timedWeekdays = group(timedDays, (d) => d.weekday);
  const hourly = WEEKDAYS.flatMap((label, day) => Array.from({ length: 24 }, (_, hour) => {
    const rows = timedCells.get(`${day}|${hour}`) || [];
    const days = timedWeekdays.get(day) || [];
    const kgCount = days.filter((d) => finite(d.kg)).length, amountCount = days.filter((d) => finite(d.amount)).length;
    const result = totals(rows, ticketKeyCache);
    return { weekday: day, hour, label, ...result, days: days.length, kgDays: kgCount, amountDays: amountCount,
      activeDays: new Set(rows.map((r) => `${r.date}|${r.branch}`)).size, hasData: rows.length > 0,
      avgKg: finite(result.kg) && kgCount ? result.kg / kgCount : null,
      avgAmount: finite(result.amount) && amountCount ? result.amount / amountCount : null };
  }));
  const products = [...group(records, (r) => r.code).entries()].map(([code, rows]) => {
    const names = [...group(rows, (r) => r.product).entries()].sort((a, b) => b[1].length - a[1].length);
    return { code, product: names[0]?.[0] || code, ...totals(rows, ticketKeyCache), units: unique(rows.map((r) => r.unit).filter(Boolean)).sort() };
  }).sort((a, b) => ((filters.metric === 'amount' ? b.amount : b.kg) ?? -Infinity) - ((filters.metric === 'amount' ? a.amount : a.kg) ?? -Infinity));
  const range = datesBetween(start, end);
  const coverage = selectedBranches.map((branch) => {
    const rows = records.filter((r) => r.branch === branch.id), observedDates = unique(rows.map((r) => r.date)).sort(), observedSet = new Set(observedDates);
    const closedDays = range.filter((date) => isClosed(date, branch.id, entries)).length;
    return { branch: branch.id, name: branch.name, color: branch.color, first: observedDates[0] || null, last: observedDates.at(-1) || null,
      days: observedDates.length, rows: rows.length, closedDays,
      missingDates: range.filter((date) => !observedSet.has(date) && !isClosed(date, branch.id, entries)).length,
      ...totals(rows, ticketKeyCache) };
  });
  const planningStart = parseDate(filters.planningStart) || (dates.at(-1) ? addDays(dates.at(-1), 1) : null);
  const planning = planningStart ? Array.from({ length: 7 }, (_, index) => addDays(planningStart, index)).flatMap((date) => selectedBranches.map((branch) => {
    const day = weekday(date), closed = isClosed(date, branch.id, entries);
    const samples = observed.filter((d) => d.branch === branch.id && d.weekday === day && d.date < date && (!summary.last || d.date <= summary.last)).slice(-8);
    const kg = samples.filter((d) => finite(d.kg)).map((d) => d.kg), amount = samples.filter((d) => finite(d.amount)).map((d) => d.amount);
    return { date, branch: branch.id, name: branch.name, weekday: day, label: WEEKDAYS[day], closed,
      samples: samples.length, kgSamples: kg.length, amountSamples: amount.length,
      kg: !closed && kg.length >= 3 ? median(kg) : null,
      amount: !closed && amount.length >= 3 ? median(amount) : null,
      hasReference: !closed && (kg.length >= 3 || amount.length >= 3),
      method: 'Mediana de hasta 8 días-sucursal recientes del mismo día de la semana; mínimo 3 observaciones por medida.' };
  })) : [];
  const warnings = [];
  if (basic.missingKgRows) warnings.push(`${basic.missingKgRows} renglones sin kilos: el volumen mostrado es parcial.`);
  if (basic.missingAmountRows) warnings.push(`${basic.missingAmountRows} renglones sin importe: el importe mostrado es parcial.`);
  if (basic.missingHourRows) warnings.push(`${basic.missingHourRows} renglones sin hora válida no participan en el mapa horario.`);
  if (records.length && basic.ticketRows < records.length) warnings.push('Los folios están ausentes o incompletos; los renglones no equivalen a operaciones ni clientes.');
  if (closedRows.length) warnings.push(`${closedRows.length} renglones coinciden con un cierre declarado; se conservan en totales y se excluyen de patrones y referencias.`);
  const unobservedDays = sum(coverage.map((b) => b.missingDates));
  if (unobservedDays) warnings.push(`${unobservedDays} días-sucursal sin registros y sin cierre declarado. No se interpretan como venta cero.`);
  const closedTotals = totals(closedRows, ticketKeyCache);
  const quality = { warnings, closedSalesRows: closedRows.length, closedSalesKg: closedTotals.kg,
    closedSalesAmount: closedTotals.amount, missingHourRows: basic.missingHourRows,
    missingKgRows: basic.missingKgRows, missingAmountRows: basic.missingAmountRows,
    missingTicketRows: records.length - basic.ticketRows, unobservedDays };
  return { records, summary, daily, monthly, monthlyByYear, weekdays, hourly, products, coverage, planning, quality,
    meta: { start, end, planningStart, weekdaysDenominator: 'Días-sucursal con registros fuera de cierres declarados; cada medida requiere datos válidos.',
      hourlyDenominator: 'Días-sucursal del mismo día de la semana con hora y medida registradas. Las celdas sin renglones quedan sin dato.',
      forecastMethod: 'Referencia histórica por mediana, no pedido ni garantía de venta.', currency: 'MXN' } };
}

export function generateDemo() {
  const catalog = [
    ['P001', 'Pierna de cerdo', 65, 0.92], ['P002', 'Pechuga sin hueso', 98, 0.65],
    ['P003', 'Recorte de cerdo', 54, 1.30], ['P004', 'Alitas', 72, 0.72],
    ['P005', 'Menudo', 41, 1.08], ['P006', 'Carne adobada', 83, 0.54],
  ];
  const start = '2025-01-01', end = '2026-11-30';
  const calendar = [
    { id: 'demo-cierre-c7', branch: '003', start: '2026-01-01', end: '2026-01-31', type: 'cierre', title: 'Ejemplo de cierre de Calle 7', note: 'Fechas ilustrativas solo para la demostración. Confirmar el intervalo real antes de usar datos propios.' },
    { id: 'demo-temporada', branch: 'all', start: '2026-12-15', end: '2026-12-31', type: 'evento', title: 'Temporada de diciembre', note: 'Referencia de calendario ilustrativa; la demanda se evaluará con el histórico cargado.' },
  ];
  const records = [];
  let row = 0;
  const dayWeights = [0.88, 0.91, 0.98, 1.03, 1.28, 1.45, 0.64];
  for (const date of datesBetween(start, end)) {
    const dateIndex = Math.floor((stamp(date) - stamp(start)) / DAY), month = +date.slice(5, 7);
    for (const [branchIndex, branch] of BRANCHES.entries()) {
      if (isClosed(date, branch.id, calendar)) continue;
      for (const [productIndex, [code, product, price, factor]] of catalog.entries()) {
        const jitter = 0.84 + ((dateIndex * 17 + branchIndex * 11 + productIndex * 7) % 29) / 100;
        const base = [390, 210, 130][branchIndex];
        const season = month === 12 ? 1.30 : month === 5 ? 1.15 : month === 1 ? 0.88 : 1;
        const yearTrend = date.startsWith('2026') ? 1.06 : 1;
        const outlier = branch.id === '001' && dateIndex % 83 === 0 && productIndex === 2 ? 4.2 : 1;
        const kg = Math.round(base * factor * jitter * dayWeights[weekday(date)] * season * yearTrend * outlier * 10) / 10;
        const amount = Math.round(kg * price * (date.startsWith('2026') ? 1.045 : 1) * 100) / 100;
        const hour = branch.id === '003' ? 7 + ((dateIndex + productIndex * 2) % 10) : 5 + ((dateIndex * 3 + productIndex) % 10);
        row++;
        records.push({ id: `demo:${row}`, date, hour, branch: branch.id, code, product, kg, amount,
          unit: ['Caja', 'Combo', 'Mesa'][productIndex % 3], ticket: `${branch.id}-${date}-${Math.floor(productIndex / 2) + 1}`, sourceId: 'demo' });
      }
    }
  }
  return { records, calendar, meta: { demo: true, synthetic: true, title: 'Datos de demostración', source: 'Datos sintéticos generados para probar funciones. No representan resultados de Granjita.',
    createdAt: '2026-12-02', start, end, rows: records.length } };
}
