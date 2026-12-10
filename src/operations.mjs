const DAY = 86_400_000;
const DEFAULT_HOUR = {'001':15,'002':15,'003':16};

export function shiftDate(date, days) {
  return new Date(Date.parse(date + 'T12:00:00Z') + days * DAY).toISOString().slice(0,10);
}

function weekday(date) {
  return new Date(date + 'T12:00:00Z').getUTCDay();
}

export function closedOn(calendar, branch, date) {
  return calendar.some(entry => entry.type === 'cierre' && ['all',branch].includes(entry.branch)
    && entry.start <= date && date <= entry.end);
}

function median(values) {
  const sorted = [...values].sort((a,b) => a-b);
  const middle = Math.floor(sorted.length/2);
  return (sorted[middle] + sorted[Math.floor((sorted.length-1)/2)])/2;
}

export function preparationSlot(sources, calendar, branch, deliveryDate) {
  const date = shiftDate(deliveryDate,-1);
  if (closedOn(calendar,branch,date)) return {date,closed:true};
  const days = new Map();
  for (const source of sources) {
    for (const day of source.coverage.days) {
      if (day.branch !== branch || day.date >= date || weekday(day.date) !== weekday(date)
        || closedOn(calendar,branch,day.date) || day.rows === day.missingHourRows) continue;
      const counts = days.get(day.date) ?? Array(24).fill(0);
      day.hours.forEach((count,hour) => { counts[hour] += count; });
      days.set(day.date,counts);
    }
  }
  const recent = [...days].sort(([a],[b]) => b.localeCompare(a)).slice(0,8).map(([,hours]) => hours);
  const preferred = DEFAULT_HOUR[branch];
  if (recent.length < 3) return {date,hour:preferred,days:recent.length,observed:false};
  const candidates = [14,15,16].map(hour => ({hour,rows:median(recent.map(hours => hours[hour]))}));
  candidates.sort((a,b) => a.rows-b.rows || Math.abs(a.hour-preferred)-Math.abs(b.hour-preferred));
  return {date,...candidates[0],days:recent.length,observed:true};
}

export function productReference(records, calendar, branch, code, deliveryDate) {
  return invoiceReferences(records,calendar,branch,deliveryDate,code).get(code) ?? {days:0,kg:null};
}

export function invoiceReferences(records, calendar, branch, deliveryDate, code = null) {
  const products = new Map();
  for (const row of records) {
    if ((code !== null && row.code !== code) || !row.code || row.branch !== branch || row.date >= deliveryDate
      || weekday(row.date) !== weekday(deliveryDate) || closedOn(calendar,branch,row.date)) continue;
    const observed = products.get(row.code) ?? new Map();
    const day = observed.get(row.date) ?? {kg:0,complete:true};
    if (Number.isFinite(row.kg)) day.kg += row.kg;
    else day.complete = false;
    observed.set(row.date,day);
    products.set(row.code,observed);
  }
  return new Map([...products].map(([product,observed]) => {
    const comparable = [...observed].sort(([a],[b]) => b.localeCompare(a))
      .filter(([,day]) => day.complete && day.kg >= 0).slice(0,8);
    const reference = comparable.length >= 3 ? median(comparable.map(([,day]) => day.kg)) : null;
    return [product,{days:comparable.length,kg:reference === null ? null : Math.round(reference*1000)/1000}];
  }));
}

export function comparableInvoiceDates(days, calendar, branch, deliveryDate) {
  const distinct = new Set(days.filter(day => day.branch === branch && day.date < deliveryDate
    && weekday(day.date) === weekday(deliveryDate) && !closedOn(calendar,branch,day.date)).map(day => day.date));
  return [...distinct].sort((a,b) => b.localeCompare(a)).slice(0,8);
}

export function orderLines(order) {
  const lines = new Map(Object.entries(order.products).map(([code,product]) => [code,{code,...product,committed:0}]));
  for (const request of order.requests) {
    if (request.status !== 'confirmado') continue;
    const line = lines.get(request.code) ?? {code:request.code,name:request.name,stock:null,incoming:0,total:0,walkIn:0,committed:0};
    line.committed += request.kg;
    lines.set(request.code,line);
  }
  return [...lines.values()].map(line => {
    const needed = Math.max(line.total,line.committed + line.walkIn);
    const kg = line.stock === null ? null : Math.max(0,Math.round((needed-line.stock-line.incoming)*1000)/1000);
    return {...line,kg};
  }).sort((a,b) => a.name.localeCompare(b.name,'es'));
}

export function isCurrentApproval(order) {
  return order.approval?.reviewedRevision === order.revision;
}
