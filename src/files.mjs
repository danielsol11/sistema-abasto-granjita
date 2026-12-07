// File handling is entirely local. No upload, analytics endpoint or remote dependency.
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_ROWS = 750000;
const MAX_COLUMNS = 256;
const META_PREFIX = '__';

function nonEmpty(row) {
  return row.some(value => value != null && String(value).trim() !== '');
}

function matrixToRows(matrix) {
  const populated = matrix.filter(nonEmpty);
  if (!populated.length) return { headers: [], rows: [], warnings: [] };
  if (populated.length > MAX_ROWS + 1) throw new Error(`El archivo supera ${MAX_ROWS.toLocaleString('es-MX')} renglones. Divide la base en archivos más pequeños.`);
  const width = Math.max(...populated.slice(0, 100).map(row => row.length), populated[0].length);
  if (width > MAX_COLUMNS) throw new Error(`El archivo tiene más de ${MAX_COLUMNS} columnas. Revisa el separador o la hoja elegida.`);
  const warnings = [];
  const usedHeaders = new Set();
  const headers = Array.from({ length: width }, (_, index) => {
    const raw = String(populated[0][index] ?? '').replace(/^\uFEFF/, '').trim();
    const base = raw || `columna_${index + 1}`;
    let unique = base;
    let n = 1;
    while (usedHeaders.has(unique)) unique = `${base}.${++n}`;
    usedHeaders.add(unique);
    if (unique !== base) warnings.push(`La columna repetida «${base}» se identifica como «${unique}».`);
    return unique;
  });
  const rows = populated.slice(1).map((values, rowIndex) => {
    if (values.length > headers.length) {
      throw new Error(`El renglón ${rowIndex + 2} tiene más campos que el encabezado. Revisa las comillas o el separador del archivo.`);
    }
    const row = Object.create(null);
    headers.forEach((header, column) => { row[header] = values[column] ?? ''; });
    return row;
  });
  return { headers, rows, warnings };
}

function splitDelimited(text, delimiter, maxRecords = Infinity) {
  const matrix = [];
  let row = [];
  let field = '';
  let quoted = false;
  let afterQuote = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else { quoted = false; afterQuote = true; }
      } else if (char === '\r') {
        field += '\n';
        if (text[i + 1] === '\n') i++;
      } else field += char;
      continue;
    }
    if (char === '"' && field.trim() === '' && !afterQuote) {
      quoted = true;
      field = '';
    } else if (char === delimiter) {
      row.push(field);
      field = '';
      afterQuote = false;
    } else if (char === '\n' || char === '\r') {
      row.push(field);
      matrix.push(row);
      row = [];
      field = '';
      afterQuote = false;
      if (char === '\r' && text[i + 1] === '\n') i++;
      if (matrix.length >= maxRecords) return matrix;
    } else if (afterQuote && /\s/.test(char)) {
      // Ignore padding outside a quoted value.
    } else {
      if (afterQuote) throw new Error('Hay texto después del cierre de comillas de un campo. Revisa el formato CSV.');
      field += char;
    }
  }
  if (quoted) throw new Error('El archivo contiene un campo con comillas sin cerrar.');
  if (field !== '' || row.length) { row.push(field); matrix.push(row); }
  return matrix;
}

function detectDelimiter(text) {
  const candidates = [';', ',', '\t'];
  let best = { delimiter: ',', score: -Infinity };
  for (const delimiter of candidates) {
    try {
      const rows = splitDelimited(text, delimiter, 12).filter(nonEmpty);
      if (!rows.length) continue;
      const firstWidth = rows[0].length;
      const widths = rows.map(row => row.length);
      const matches = widths.filter(width => width === firstWidth).length;
      const score = firstWidth > 1 ? firstWidth + 100 * matches / widths.length : -1;
      if (score > best.score) best = { delimiter, score };
    } catch {
      // A different separator may correctly recognize quoted fields.
    }
  }
  return best.delimiter;
}

/** Parse CSV, semicolon-separated CSV or TSV without coercing commercial values. */
export function parseCSV(input) {
  let text = String(input ?? '').replace(/^\uFEFF/, '');
  let delimiter;
  const excelSeparator = text.match(/^sep=([;,\t])\s*(?:\r\n|\r|\n)/i);
  if (excelSeparator) {
    delimiter = excelSeparator[1];
    text = text.slice(excelSeparator[0].length);
  }
  delimiter ||= detectDelimiter(text);
  const parsed = matrixToRows(splitDelimited(text, delimiter));
  return { ...parsed, delimiter };
}

function decodeText(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xFF && bytes[1] === 0xFE) return { text: new TextDecoder('utf-16le').decode(bytes), encoding: 'UTF-16 LE', warning: null };
  if (bytes[0] === 0xFE && bytes[1] === 0xFF) return { text: new TextDecoder('utf-16be').decode(bytes), encoding: 'UTF-16 BE', warning: null };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'UTF-8', warning: null };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'Windows-1252', warning: 'Se interpretó el texto como Windows-1252 para conservar acentos. Revisa los nombres de productos.' };
  }
}

async function sha256(buffer) {
  if (!globalThis.crypto?.subtle) throw new Error('Abre el sistema mediante HTTPS o localhost para identificar los archivos de forma segura.');
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', buffer));
  return `sha256:${Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

function readWorkbook(buffer, name) {
  const XLSX = globalThis.XLSX;
  if (!XLSX?.read || !XLSX?.utils?.sheet_to_json) throw new Error('No se cargó el lector de Excel. Recarga la página o guarda temporalmente tu base como CSV.');
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: false, cellFormula: false, cellHTML: false, sheetRows: MAX_ROWS + 2 });
  const names = workbook.SheetNames || [];
  if (!names.length) throw new Error(`«${name}» no contiene hojas de cálculo.`);
  const sheet = names.find(value => value.trim().toLowerCase() === 'datos') || names[0];
  const worksheet = workbook.Sheets[sheet];
  const range = worksheet['!fullref'] || worksheet['!ref'];
  if (range) {
    const bounds = XLSX.utils.decode_range(range);
    if (bounds.e.r - bounds.s.r > MAX_ROWS) throw new Error(`La hoja «${sheet}» supera ${MAX_ROWS.toLocaleString('es-MX')} renglones. Divide la base.`);
    if (bounds.e.c - bounds.s.c + 1 > MAX_COLUMNS) throw new Error(`La hoja «${sheet}» tiene más de ${MAX_COLUMNS} columnas. Revisa el área usada de Excel.`);
  }
  const matrix = XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: '', raw: true, blankrows: false });
  const parsed = matrixToRows(matrix);
  const warnings = [...parsed.warnings];
  if (names.length > 1) warnings.push(`«${name}»: se leyó la hoja «${sheet}». Las otras ${names.length - 1} hojas no se incorporaron.`);
  const date1904 = !!workbook.Workbook?.WBProps?.date1904;
  if (date1904) warnings.push(`«${name}» utiliza el calendario Excel 1904; se conserva esta marca para interpretar sus fechas.`);
  return { ...parsed, sheet, warnings, date1904 };
}

/** Read selected files locally; returned source IDs prevent exact reimports. */
export async function readFiles(inputFiles) {
  const files = Array.from(inputFiles || []);
  if (!files.length) throw new Error('Selecciona al menos un archivo CSV, XLS o XLSX.');
  const headers = [];
  const headerSet = new Set();
  const rows = [];
  const sources = [];
  const warnings = [];
  const signatures = new Set();
  for (const file of files) {
    const name = String(file.name || 'archivo.csv');
    const extension = name.split('.').pop().toLowerCase();
    if (!['csv', 'tsv', 'txt', 'xlsx', 'xls'].includes(extension)) throw new Error(`«${name}» no es CSV, TSV, XLS o XLSX.`);
    if (file.size > MAX_BYTES) throw new Error(`«${name}» rebasa el límite de esta modalidad. Si es CSV o TSV, selecciónalo en una carga aparte de los archivos de Excel. Si es Excel, guárdalo como CSV para cargarlo por bloques.`);
    const buffer = await file.arrayBuffer();
    const signature = await sha256(buffer);
    if (signatures.has(signature)) {
      warnings.push(`«${name}» repite un archivo de esta selección y se omitió.`);
      continue;
    }
    signatures.add(signature);
    let parsed;
    let encoding;
    if (extension === 'xls' || extension === 'xlsx') {
      parsed = readWorkbook(buffer, name);
    } else {
      const decoded = decodeText(buffer);
      encoding = decoded.encoding;
      parsed = parseCSV(decoded.text);
      if (decoded.warning) warnings.push(`«${name}»: ${decoded.warning}`);
    }
    warnings.push(...parsed.warnings.map(message => message.startsWith('«') ? message : `«${name}»: ${message}`));
    for (const header of parsed.headers) {
      if (!headerSet.has(header)) { headerSet.add(header); headers.push(header); }
    }
    parsed.rows.forEach((row, index) => {
      row.__sourceName = name;
      row.__sourceId = signature;
      row.__sourceRow = index + 2;
      if (parsed.date1904) row.__date1904 = true;
      rows.push(row);
    });
    sources.push({ name, size: file.size ?? buffer.byteLength, signature, rows: parsed.rows.length, ...(parsed.sheet ? { sheet: parsed.sheet } : {}), ...(encoding ? { encoding } : {}), ...(parsed.delimiter ? { delimiter: parsed.delimiter } : {}), ...(parsed.date1904 ? { date1904: true } : {}) });
  }
  return { headers, rows, sources, warnings };
}

/** Protect textual values from becoming formulas when a CSV is opened in Excel. */
export function escapeCSVCell(value) {
  let text;
  if (value == null) text = '';
  else if (typeof value === 'number') text = Number.isFinite(value) ? String(value) : '';
  else {
    text = value instanceof Date ? value.toISOString() : String(value);
    if (/^[\s\u0000-\u001F]*[=+@-]/.test(text) || /^[\t\r\n]/.test(text)) text = `'${text}`;
  }
  return /[;"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCSV(rows, { headers: explicitHeaders } = {}) {
  const list = Array.from(rows || []);
  const headers = explicitHeaders || Array.from(new Set(list.flatMap(row => Object.keys(row).filter(key => !key.startsWith(META_PREFIX)))));
  const lines = [headers.map(escapeCSVCell).join(';'), ...list.map(row => headers.map(header => escapeCSVCell(row[header])).join(';'))];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function csvTemplate() {
  const headers = ['fecha', 'hora', 'sucursal', 'codigo', 'producto', 'kilos', 'importe', 'presentacion', 'folio'];
  return toCSV([
    { fecha: '2025-01-02', hora: '08:35', sucursal: '001 Corralito', codigo: 'EJEMPLO-01', producto: 'Producto de ejemplo', kilos: 125.5, importe: 7529.5, presentacion: 'Caja', folio: 'EJEMPLO-001' },
    { fecha: '2025-01-02', hora: '10:15', sucursal: '003 Granja Calle 7', codigo: 'EJEMPLO-01', producto: 'Producto de ejemplo', kilos: 30, importe: 1800, presentacion: 'Mesa', folio: 'EJEMPLO-002' }
  ], { headers });
}

export function downloadCSV(rowsOrText, filename = 'granjita-reporte.csv', options = {}) {
  if (!globalThis.document || !globalThis.URL?.createObjectURL) throw new Error('La descarga debe iniciarse desde el navegador.');
  const text = typeof rowsOrText === 'string' ? rowsOrText : toCSV(rowsOrText, options);
  const blob = new Blob([text.startsWith('\uFEFF') ? text : `\uFEFF${text}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_');
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
