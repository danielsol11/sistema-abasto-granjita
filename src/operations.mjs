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

export function forecastDates(days, calendar, branch, date) {
  const observed = [...new Set(days.filter(day => day.branch === branch && day.date < date
    && !closedOn(calendar,branch,day.date)).map(day => day.date))].sort((a,b) => b.localeCompare(a));
  const weekly = observed.filter(day => weekday(day) === weekday(date)).slice(0,8);
  const latest = observed[0];
  const recent = latest ? observed.filter(day => day >= shiftDate(latest,-20)) : [];
  const seasonal = observed.filter(day => day.slice(0,4) < date.slice(0,4) && day.slice(5,7) === date.slice(5,7)
    && weekday(day) === weekday(date)).slice(0,10);
  const calendarDay = observed.filter(day => day.slice(8) === date.slice(8)).slice(0,8);
  const anniversary = observed.filter(day => day.slice(5) === date.slice(5)).slice(0,5);
  return {weekly,recent,seasonal,calendarDay,anniversary,all:[...new Set([...weekly,...recent,...seasonal,...calendarDay,...anniversary])]};
}

export function summarizeOrderDay(records) {
  const items = new Map();
  let missing = 0;
  let total = 0;
  for (const row of records) {
    const item = items.get(row.code) ?? {code:row.code,name:row.product || row.code,kg:0,complete:true};
    if (Number.isFinite(row.kg)) {
      item.kg += row.kg;
      total += row.kg;
    } else {
      item.complete = false;
      missing++;
    }
    items.set(row.code,item);
  }
  return {items:[...items.values()],total,missing,rows:records.length};
}

const rounded = value => Math.round(value*1000)/1000;

export function forecastOrder(dates, summaries) {
  const byDate = new Map(summaries.map(day => [day.date,{...day,products:new Map(day.items.map(item => [item.code,item]))}]));
  const names = new Map(dates.weekly.flatMap(date => (byDate.get(date)?.items ?? []).map(item => [item.code,item.name])));
  const measure = (sample,code,min) => {
    const available = sample.flatMap(date => {
      const day = byDate.get(date);
      if (!day) return [];
      const item = day.products.get(code);
      return item?.complete && item.kg >= 0 ? [{kg:item.kg,year:date.slice(0,4)}] : [];
    });
    return {count:available.length,years:new Set(available.map(item => item.year)).size,
      kg:available.length >= min ? rounded(median(available.map(item => item.kg))) : null};
  };
  const lines = [...names].flatMap(([code,name]) => {
    const weekly = measure(dates.weekly,code,3);
    if (!(weekly.kg > 0)) return [];
    const seasonal = measure(dates.seasonal,code,4);
    const calendarDay = measure(dates.calendarDay,code,3);
    const anniversary = measure(dates.anniversary ?? [],code,1);
    const uplift = seasonal.years >= 2 && seasonal.kg > weekly.kg
      ? Math.min(0.25,(seasonal.kg/weekly.kg-1)/2) : 0;
    return [{code,name,weekly,seasonal,calendarDay,anniversary,uplift,kg:rounded(weekly.kg*(1+uplift))}];
  }).sort((a,b) => b.kg-a.kg || a.name.localeCompare(b.name,'es')).slice(0,20);
  const weekdays = Array.from({length:7},(_,day) => {
    const values = dates.recent.filter(date => weekday(date) === day).flatMap(date => {
      const summary = byDate.get(date);
      return summary && summary.missing < summary.rows && summary.total >= 0 ? [summary.total] : [];
    });
    return {day,count:values.length,kg:values.length >= 2 ? rounded(median(values)) : null};
  });
  const comparisons = [['Mismo día semanal',dates.weekly],['Mismo día del mes',dates.calendarDay],['Misma fecha en otros años',dates.anniversary ?? []]]
    .flatMap(([label,group])=>group.flatMap(date=>{
      const day = byDate.get(date);
      return day && day.rows > day.missing ? [{label,date,kg:rounded(day.total),partial:day.missing>0}] : [];
    }));
  return {lines,weekdays,comparisons};
}

export function orderLines(order) {
  const excluded = new Set(order.excluded ?? []);
  const lines = new Map(Object.entries(order.products).map(([code,product]) => [code,{code,...product,committed:0}]));
  for (const item of order.forecast?.lines ?? []) {
    if (!lines.has(item.code) && !excluded.has(item.code)) {
      lines.set(item.code,{code:item.code,name:item.name,stock:null,incoming:0,total:item.kg,walkIn:0,committed:0});
    }
    const line = lines.get(item.code);
    if (line) {
      line.evidence = item;
      if (line.followForecast) line.total = item.kg;
    }
  }
  for (const request of order.requests) {
    if (request.status !== 'confirmado') continue;
    const line = lines.get(request.code) ?? {code:request.code,name:request.name,stock:null,incoming:0,total:0,walkIn:0,committed:0};
    line.committed += request.kg;
    if (request.extra) line.extra = (line.extra ?? 0) + request.kg;
    lines.set(request.code,line);
  }
  return [...lines.values()].map(line => {
    const needed = Math.max(line.total + (line.extra ?? 0),line.committed + line.walkIn);
    const calculated = line.stock === null ? null : Math.max(0,rounded(needed-line.stock-line.incoming));
    const kg = calculated === null ? null : Math.max(0,rounded(calculated+(line.adjustment ?? 0)));
    const committedShortfall = line.stock === null ? null : Math.max(0,rounded(line.committed-line.stock-line.incoming));
    return {...line,needed,calculated,kg,underCommitted:kg !== null && kg < committedShortfall};
  }).sort((a,b) => a.name.localeCompare(b.name,'es'));
}

export function isCurrentApproval(order) {
  return !!order.approval && order.approval.reviewedRevision === order.revision;
}

export function compareInvoiceMonths(dates, branch, month, years) {
  const periods = new Set(years.map(year => `${year}-${month}`));
  return [...new Set(dates.filter(day => day.branch === branch && periods.has(day.date.slice(0,7))).map(day => day.date))].sort();
}

export function consolidateShipments(orders) {
  const byBranch = ['001','003','002'].map(branch => {
    const order = orders[branch];
    const approved = isCurrentApproval(order ?? {});
    return {branch,status:approved?'Autorizado':order?.approval?'Cambios por revisar':order?'En borrador':'Sin pedido',
      lines:approved ? order.approval.lines.filter(line => line.kg > 0) : []};
  });
  const mexico = new Map();
  for (const branch of byBranch.slice(0,2)) {
    for (const line of branch.lines) {
      const current = mexico.get(line.code) ?? {code:line.code,name:line.name,'001':0,'003':0};
      current[branch.branch] = rounded(current[branch.branch] + line.kg);
      mexico.set(line.code,current);
    }
  }
  return {byBranch,mexico:[...mexico.values()].map(line => ({...line,kg:rounded(line['001']+line['003'])}))
    .sort((a,b) => a.name.localeCompare(b.name,'es'))};
}

export function comparableHourDates(sources, calendar, branch, date, period = 'all') {
  const dates = sources.flatMap(source => source.coverage.days).filter(day =>
    day.branch === branch && day.rows > day.missingHourRows && (period === 'all' || day.date.startsWith(period))
    && (!date || day.date < date && weekday(day.date) === weekday(date))
    && !closedOn(calendar,branch,day.date)).map(day => day.date);
  return [...new Set(dates)].sort((a,b) => b.localeCompare(a)).slice(0,8);
}

export function accumulateOrderHours(records, profile) {
  const wanted = new Set(profile.codes);
  for (const row of records) {
    if (!Number.isInteger(row.hour) || row.hour < 0 || row.hour > 23) continue;
    profile.rows[row.hour]++;
    if (!wanted.has(row.code) && !wanted.has('*')) continue;
    const item = profile.products.get(row.code) ?? {code:row.code,name:row.product || row.code,
      rows:Array(24).fill(0),kg:Array(24).fill(0),measured:Array(24).fill(0)};
    item.rows[row.hour]++;
    if (Number.isFinite(row.kg)) {
      item.kg[row.hour] += row.kg;
      item.measured[row.hour]++;
    }
    profile.products.set(row.code,item);
  }
}
