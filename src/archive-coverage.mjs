function dateParts(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new TypeError('La cobertura requiere fechas normalizadas AAAA-MM-DD.');
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new TypeError('La cobertura contiene una fecha no válida.');
  return { date:value, year:Number(value.slice(0, 4)), month:Number(value.slice(5, 7)), period:value.slice(0, 7) };
}
function measured(value) { return typeof value === 'number' && Number.isFinite(value); }
function validHour(value) { return Number.isInteger(value) && value >= 0 && value <= 23; }
function numericCount(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) throw new TypeError(`La cobertura contiene un contador ${name} no válido.`);
  return value;
}

/** Compact coverage uses O(branch-days + product/branch/year) rather than O(rows). */
export function createCoverageAccumulator() {
  const days = new Map(), products = new Map(), dates = new Map();
  return {
    add(records) {
      if (!Array.isArray(records)) throw new TypeError('Los registros de cobertura deben ser una lista.');
      for (const record of records) {
        if (!record || typeof record !== 'object' || typeof record.branch !== 'string' || !record.branch) throw new TypeError('La cobertura requiere registros con sucursal.');
        let info = dates.get(record.date);
        if (!info) { info = dateParts(record.date); dates.set(record.date, info); }
        const key = `${record.date}\u001f${record.branch}`;
        let day = days.get(key);
        if (!day) {
          day = { date:record.date, branch:record.branch, rows:0, hours:Array(24).fill(0), missingHourRows:0, missingKgRows:0, missingAmountRows:0 };
          days.set(key, day);
        }
        day.rows++;
        if (validHour(record.hour)) day.hours[record.hour]++; else day.missingHourRows++;
        if (!measured(record.kg)) day.missingKgRows++;
        if (!measured(record.amount)) day.missingAmountRows++;
        if (typeof record.code === 'string' && record.code) {
          const productKey = `${record.code}\u001f${record.branch}\u001f${info.year}`;
          if (!products.has(productKey)) products.set(productKey, { code:record.code, product:String(record.product || record.code), branch:record.branch, year:info.year });
        }
      }
      return this;
    },
    snapshot() {
      return {
        days:[...days.values()].sort((a,b) => a.date.localeCompare(b.date) || a.branch.localeCompare(b.branch)).map(day => ({ ...day, hours:[...day.hours] })),
        products:[...products.values()].sort((a,b) => a.year-b.year || a.branch.localeCompare(b.branch) || a.code.localeCompare(b.code)).map(product => ({ ...product })),
      };
    },
  };
}

function makeBucket() { return { rows:0, first:null, last:null, dates:new Set(), hours:new Set(), years:new Set(), months:new Set() }; }
function bucketOf(map, key) { if (!map.has(key)) map.set(key, makeBucket()); return map.get(key); }
function addDay(bucket, day, info, rows = day.rows, hours = day.hours) {
  if (!rows) return;
  bucket.rows += rows;
  if (bucket.first === null || day.date < bucket.first) bucket.first = day.date;
  if (bucket.last === null || day.date > bucket.last) bucket.last = day.date;
  bucket.dates.add(day.date);
  bucket.years.add(info.year);
  bucket.months.add(info.period);
  hours.forEach((count,hour) => { if (count > 0) bucket.hours.add(hour); });
}
function sorted(set) { return [...set].sort((a,b) => a-b); }
function range(bucket) { return { first:bucket.first, last:bucket.last }; }
function selected(branch, year, filters) {
  return (filters.branch === 'all' || String(branch) === String(filters.branch)) && (filters.year === 'all' || String(year) === String(filters.year));
}
function validateDay(day) {
  if (!day || typeof day !== 'object' || typeof day.branch !== 'string' || !day.branch) throw new TypeError('La cobertura compacta contiene una sucursal no válida.');
  const info = dateParts(day.date);
  numericCount(day.rows, 'de renglones');
  if (!Array.isArray(day.hours) || day.hours.length !== 24) throw new TypeError('La cobertura compacta requiere 24 contadores de hora.');
  let timed = 0;
  day.hours.forEach(value => { timed += numericCount(value, 'de hora'); });
  for (const key of ['missingHourRows','missingKgRows','missingAmountRows']) if (numericCount(day[key], key) > day.rows) throw new TypeError('La cobertura compacta tiene contadores incompatibles.');
  if (timed + day.missingHourRows !== day.rows) throw new TypeError('Las horas de cobertura no coinciden con los renglones observados.');
  return info;
}

/** Same output shape as summarizeHistory, built only from committed source coverage. */
export function summarizeArchiveSources(sources = [], { year = 'all', branch = 'all' } = {}) {
  if (!Array.isArray(sources)) throw new TypeError('Los archivos del histórico deben ser una lista.');
  const filters = { year:year ?? 'all', branch:branch ?? 'all' };
  const global = makeBucket(), byYear = new Map(), byMonth = new Map(), byHour = new Map(), byBranch = new Map();
  const products = new Set();
  let missingHourRows = 0, missingKgRows = 0, missingAmountRows = 0;
  const summarizedSources = sources.map(source => {
    if (!source || typeof source !== 'object') throw new TypeError('Los metadatos de archivo no son válidos.');
    const coverage = source.coverage || { days:[], products:[] };
    if (!Array.isArray(coverage.days) || !Array.isArray(coverage.products)) throw new TypeError('El archivo no tiene una cobertura compacta válida.');
    const bucket = makeBucket(), pairs = new Set();
    for (const day of coverage.days) {
      const info = validateDay(day);
      if (!day.rows || !selected(day.branch, info.year, filters)) continue;
      pairs.add(`${day.branch}\u001f${info.year}`);
      addDay(global, day, info);
      addDay(bucket, day, info);
      addDay(bucketOf(byYear, info.year), day, info);
      addDay(bucketOf(byMonth, info.period), day, info);
      addDay(bucketOf(byBranch, day.branch), day, info);
      day.hours.forEach((count,hour) => { if (count) addDay(bucketOf(byHour,hour), day, info, count, day.hours.map((_,index) => index === hour ? count : 0)); });
      missingHourRows += day.missingHourRows;
      missingKgRows += day.missingKgRows;
      missingAmountRows += day.missingAmountRows;
    }
    for (const product of coverage.products) if (product && typeof product.code === 'string' && product.code && selected(product.branch, product.year, filters) && pairs.has(`${product.branch}\u001f${product.year}`)) products.add(product.code);
    return { ...source, accepted:bucket.rows, ...range(bucket), days:bucket.dates.size, years:sorted(bucket.years), hours:sorted(bucket.hours) };
  });
  return {
    summary:{ rows:global.rows, ...range(global), yearsCount:byYear.size, monthsCount:byMonth.size, daysCount:global.dates.size, hoursCount:global.hours.size,
      missingHourRows, missingKgRows, missingAmountRows, productsCount:products.size, branchesCount:byBranch.size },
    years:[...byYear.entries()].sort(([a],[b]) => a-b).map(([year,bucket]) => ({ year, rows:bucket.rows, months:[...bucket.months].map(period => Number(period.slice(5,7))).sort((a,b) => a-b), days:bucket.dates.size, hours:sorted(bucket.hours), ...range(bucket) })),
    months:[...byMonth.entries()].sort(([a],[b]) => a.localeCompare(b)).map(([period,bucket]) => ({ period, year:Number(period.slice(0,4)), month:Number(period.slice(5,7)), rows:bucket.rows, days:bucket.dates.size, hours:sorted(bucket.hours), ...range(bucket) })),
    hours:[...byHour.entries()].sort(([a],[b]) => a-b).map(([hour,bucket]) => ({ hour, rows:bucket.rows, days:bucket.dates.size })),
    branches:[...byBranch.entries()].sort(([a],[b]) => String(a).localeCompare(String(b))).map(([branch,bucket]) => ({ branch, rows:bucket.rows, days:bucket.dates.size, ...range(bucket), hours:sorted(bucket.hours) })),
    sources:summarizedSources,
  };
}
