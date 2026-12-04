/** Coverage of observed, already-normalized history. No imputation or calendar rules. */
export function summarizeHistory(records = [], sources = []) {
  if (!Array.isArray(records) || !Array.isArray(sources)) throw new TypeError('El histórico y los archivos de origen deben ser listas.');
  const make = () => ({ rows: 0, first: null, last: null, dates: new Set(), hours: new Set(), years: new Set(), months: new Set() });
  const global = make(), byYear = new Map(), byMonth = new Map(), byHour = new Map(), byBranch = new Map(), bySource = new Map();
  const products = new Set(), dateCache = new Map();
  let missingHourRows = 0, missingKgRows = 0, missingAmountRows = 0;
  const validHour = hour => Number.isInteger(hour) && hour >= 0 && hour <= 23;
  const measured = value => typeof value === 'number' && Number.isFinite(value);
  const get = (map, key) => { if (!map.has(key)) map.set(key, make()); return map.get(key); };
  const parts = date => {
    if (!dateCache.has(date)) {
      if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new TypeError('El histórico requiere fechas normalizadas AAAA-MM-DD.');
      const parsed = new Date(`${date}T00:00:00Z`);
      if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) throw new TypeError('El histórico contiene una fecha no válida.');
      dateCache.set(date, { date, year: +date.slice(0, 4), month: +date.slice(5, 7), period: date.slice(0, 7) });
    }
    return dateCache.get(date);
  };
  const add = (bucket, info, hour) => {
    bucket.rows++;
    if (bucket.first === null || info.date < bucket.first) bucket.first = info.date;
    if (bucket.last === null || info.date > bucket.last) bucket.last = info.date;
    bucket.dates.add(info.date);
    bucket.years.add(info.year);
    bucket.months.add(info.period);
    if (validHour(hour)) bucket.hours.add(hour);
  };
  for (const record of records) {
    const info = parts(record.date);
    add(global, info, record.hour);
    add(get(byYear, info.year), info, record.hour);
    add(get(byMonth, info.period), info, record.hour);
    add(get(byBranch, record.branch), info, record.hour);
    if (typeof record.sourceId === 'string' && record.sourceId) add(get(bySource, record.sourceId), info, record.hour);
    if (validHour(record.hour)) add(get(byHour, record.hour), info, record.hour);
    else missingHourRows++;
    if (!measured(record.kg)) missingKgRows++;
    if (!measured(record.amount)) missingAmountRows++;
    if (typeof record.code === 'string' && record.code) products.add(record.code);
  }
  const sorted = set => [...set].sort((a, b) => a - b);
  const range = bucket => ({ first: bucket.first, last: bucket.last });
  return {
    summary: {
      rows: global.rows, ...range(global), yearsCount: byYear.size, monthsCount: byMonth.size,
      daysCount: global.dates.size, hoursCount: global.hours.size, missingHourRows, missingKgRows, missingAmountRows,
      productsCount: products.size, branchesCount: byBranch.size,
    },
    years: [...byYear.entries()].sort(([a], [b]) => a - b).map(([year, bucket]) => ({
      year, rows: bucket.rows, months: [...bucket.months].map(period => +period.slice(5, 7)).sort((a, b) => a - b),
      days: bucket.dates.size, hours: sorted(bucket.hours), ...range(bucket),
    })),
    months: [...byMonth.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([period, bucket]) => ({
      period, year: +period.slice(0, 4), month: +period.slice(5, 7), rows: bucket.rows,
      days: bucket.dates.size, hours: sorted(bucket.hours), ...range(bucket),
    })),
    hours: [...byHour.entries()].sort(([a], [b]) => a - b).map(([hour, bucket]) => ({ hour, rows: bucket.rows, days: bucket.dates.size })),
    branches: [...byBranch.entries()].sort(([a], [b]) => String(a).localeCompare(String(b))).map(([branch, bucket]) => ({
      branch, rows: bucket.rows, days: bucket.dates.size, ...range(bucket), hours: sorted(bucket.hours),
    })),
    sources: sources.map(source => {
      const identity = source.signature || source.sourceId || source.id;
      const bucket = bySource.get(identity) || make();
      return { ...source, accepted: bucket.rows, ...range(bucket), days: bucket.dates.size, years: sorted(bucket.years), hours: sorted(bucket.hours) };
    }),
  };
}
