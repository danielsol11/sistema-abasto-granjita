import {BRANCHES} from './engine.mjs';
import {loadOrder,saveOrder} from './storage.mjs?v=operaciones-1';
import {downloadCSV} from './files.mjs';
import {renderBars} from './charts.mjs';
import {closedOn,forecastDates,forecastOrder,isCurrentApproval,orderLines,preparationSlot,productReference,shiftDate,summarizeOrderDay} from './operations.mjs?v=pedidos-2';

const number = new Intl.NumberFormat('es-MX',{maximumFractionDigits:3});
const formatDate = new Intl.DateTimeFormat('es-MX',{weekday:'long',day:'numeric',month:'short',timeZone:'UTC'});
const dateLabel = date => formatDate.format(new Date(date+'T12:00:00Z'));
const escape = value => String(value ?? '').replace(/[&<>"']/g,c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const kg = value => value === null ? 'Por verificar' : number.format(value);
const hourLabel = hour => String(hour).padStart(2,'0')+':00';
const blankOrder = () => ({revision:0,products:{},requests:[],approval:null});
const weekdays = ['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'];
const displayDate = new Intl.DateTimeFormat('es-MX',{dateStyle:'full',timeZone:'UTC'});
const weekdayNumber = date => new Date(date+'T12:00:00Z').getUTCDay();
const sum = (lines,field) => lines.reduce((total,line) => total+(line[field] ?? 0),0);
const windows = {
  '001':'Alrededor de las 06:00 del día de entrega',
  '002':'El día anterior, según la unidad disponible',
  '003':'De 05:00 a 06:00 del día de entrega',
};

function todayInMexico() {
  const parts = new Intl.DateTimeFormat('en-CA',{timeZone:'America/Mexico_City',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts();
  return ['year','month','day'].map(type => parts.find(part => part.type === type).value).join('-');
}

function table(headers, rows, empty) {
  if (!rows.length) return `<p class="panel-body">${escape(empty)}</p>`;
  return `<table class="data-table"><thead><tr>${headers.map(header => `<th scope="col">${escape(header)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

export function bindOperations({getState,getNotes,queryInvoices,queryOrderDays}) {
  const get = id => document.getElementById(id);
  const branch = get('opsBranch');
  const date = get('opsDate');
  const request = get('opsRequest');
  const product = get('opsProduct');
  const review = get('opsReview');
  const status = get('opsStatus');
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('granjita-operaciones') : null;
  const stateLabels = {pendiente:'Pendiente',confirmado:'Confirmado',cancelado:'Cancelado'};
  let catalog = new Map();
  let catalogState;
  let order = null;
  let key = null;
  let editingId = null;
  let busy = false;
  let notes = [];
  let referenceRequest = 0;
  let forecastJob = null;
  let section = null;

  date.value = shiftDate(todayInMexico(),1);
  const selection = () => date.validity.valid ? branch.value+'|'+date.value : '';
  const productName = code => catalog.get(code) || code;
  const isClosed = () => !!selection() && closedOn(getState()?.calendar || [],branch.value,date.value);
  const sortedLines = () => orderLines(order).sort((a,b) => (b.kg ?? 0)-(a.kg ?? 0) || b.needed-a.needed);
  const currentBranch = () => BRANCHES.find(item => item.id === branch.value).name;

  const minimumLabels = ['Producto','Venta habitual','Confirmados','Extraordinarios','Mínimo previsto','Existencia','En camino','Por pedir'];
  function minimumCells(line) {
    return [escape(line.name)+'<br><small>'+escape(line.code)+'</small>',kg(line.total),kg(line.committed),kg(line.extra ?? 0),
      kg(line.needed),kg(line.stock),kg(line.incoming),`<strong>${kg(line.kg)}</strong>`];
  }

  function evidenceText(line) {
    if (line.uplift > 0) return 'Temporada: +'+number.format(line.uplift*100)+' % sobre la referencia semanal';
    if (line.seasonal.kg === null) return 'Muestra estacional insuficiente';
    if (line.seasonal.years < 2) return 'Temporada observada en un solo año';
    return 'Referencia semanal';
  }

  function evidenceTable(forecast) {
    return table(['Producto','Mismo día semanal','Mismo mes de años anteriores','Mismo día del mes','Criterio','Venta prevista'],
      (forecast?.lines ?? []).map(line => [
        escape(line.name), `${kg(line.weekly.kg)} kg · ${line.weekly.count} fechas`,
        line.seasonal.kg === null ? `— · ${line.seasonal.count} fechas` : `${kg(line.seasonal.kg)} kg · ${line.seasonal.count} fechas`,
        line.calendarDay.kg === null ? `— · ${line.calendarDay.count} fechas` : `${kg(line.calendarDay.kg)} kg · ${line.calendarDay.count} fechas`,
        escape(evidenceText(line)),`${kg(line.kg)} kg`
      ]),'Todavía no hay productos con tres fechas comparables y kilos válidos.');
  }

  function renderForecast(lines,forecast) {
    const pending = lines.filter(line => line.stock === null).length;
    const stats = [
      ['Venta habitual',sum(lines,'total'),'Referencia del borrador editable'],
      ['Call center',sum(lines,'committed'),'Pedidos confirmados · '+number.format(sum(lines,'extra'))+' kg extraordinarios'],
      ['Mínimo previsto',sum(lines,'needed'),'Kilos para cubrir venta y compromisos'],
      ['Por pedir',pending === lines.length && pending ? null : sum(lines,'kg'),pending ? pending+' productos con existencia pendiente' : 'Incluye los ajustes guardados'],
    ];
    get('opsTotals').innerHTML = lines.length ? stats.map(([label,value,note]) =>
      `<article class="metric-card"><span class="metric-label">${escape(label)}</span><strong class="metric-value">${kg(value)}${value === null ? '' : ' kg'}</strong><span class="metric-note">${escape(note)}</span></article>`).join('') : '';
    get('opsEvidenceRows').innerHTML = forecast ? evidenceTable(forecast) : '';
    const chart = get('opsWeekdays');
    chart.replaceChildren();
    if (!forecast?.weekdays.some(day => day.kg !== null)) return;
    renderBars(chart,forecast.weekdays.map(day => ({label:weekdays[day.day],value:day.kg,
      color:day.day === weekdayNumber(date.value) ? '#4EAA66' : '#5798d2',detail:`${day.count} fechas con kilos registrados`})),
      {unit:'kg registrados · mediana diaria de las últimas tres semanas observadas',format:kg,maxItems:7});
  }

  function render(clearStatus = false) {
    if (clearStatus) status.textContent = '';
    const active = !!order && key === selection();
    const lines = active ? sortedLines() : [];
    const approved = active && isCurrentApproval(order);
    const requests = active ? [...order.requests].sort((a,b) => a.pickup.localeCompare(b.pickup)) : [];
    const canApprove = active && !busy && !isClosed() && lines.some(line => line.kg > 0)
      && lines.every(line => line.kg !== null && !line.underCommitted) && !approved;
    get('opsApprove').disabled = !canApprove;
    get('opsExport').disabled = !approved || busy || isClosed();
    for (const form of [request,product,review]) {
      for (const control of form.querySelectorAll('button,input,select')) {
        if (control.id !== 'opsApprove' && control.id !== 'opsExport' && control.id !== 'opsFindReference') control.disabled = !active || busy;
      }
    }
    get('opsFindReference').disabled = !active || busy || getState()?.meta.demo;
    get('opsSuggest').disabled = !active || busy || !!forecastJob || getState()?.meta.demo || isClosed();
    get('opsApproval').textContent = approved ? 'Autorizado por '+order.approval.reviewer
      : active && order.approval ? 'Cambios por revisar' : 'En borrador';
    get('opsRequests').innerHTML = table(['Cliente / referencia','Producto','Kilos','Recoge','Estado','Cuenta y seguimiento','Acción'],requests.map(item => [
      escape(item.customer),escape(item.name),kg(item.kg),escape(item.pickup),stateLabels[item.status]+(item.extra?' · extraordinario':''),
      (item.account?'Cuenta enviada':'Cuenta pendiente')+(item.handoff ? '<br>'+escape(item.handoff) : ''),
      `<button class="btn secondary small" type="button" data-edit-request="${escape(item.id)}" ${busy?'disabled':''}>Editar</button>`
    ]),'Sin pedidos de clientes para esta sucursal y fecha.');
    get('opsLines').innerHTML = table([...minimumLabels,'Acción'],lines.map(line => [
      ...minimumCells(line),
      `<button class="btn secondary small" type="button" data-edit-product="${escape(line.code)}" ${busy?'disabled':''}>Revisar</button>`+
      (Object.hasOwn(order.products,line.code) || line.evidence ? ` <button class="btn ghost small" type="button" data-remove-product="${escape(line.code)}" ${busy?'disabled':''}>Retirar</button>` : '')+
      (line.underCommitted ? '<br><strong>El ajuste deja compromisos sin cubrir</strong>' : '')+
      (line.adjustment ? '<br>Faltante calculado: '+kg(line.calculated)+' kg · ajuste '+kg(line.adjustment)+' kg' : '')+
      (line.reason ? '<br><small>'+escape(line.reason)+'</small>' : '')
    ]),'Agrega un producto o confirma un pedido del call center para empezar.');
    const pending = lines.filter(line => line.stock === null).length;
    const finalLines = lines.filter(line => line.kg > 0);
    get('opsPending').textContent = pending
      ? `${pending} productos con existencia pendiente. El total es parcial hasta confirmar los kilos físicos.`
      : `${finalLines.length} productos · ${kg(sum(finalLines,'kg'))} kg para surtir`;
    get('opsFinalLines').innerHTML = table(['Código','Producto','Kilos que se piden'],
      finalLines.map(line => [escape(line.code),escape(line.name),kg(line.kg)]),'Todavía no hay faltantes listos para surtir.');
    renderForecast(lines,active ? order.forecast : null);
  }

  function renderSchedule() {
    if (!selection()) {
      get('opsPreparation').textContent = 'Selecciona una fecha válida';
      get('opsEvidence').textContent = '';
      get('opsWindow').textContent = '—';
      return;
    }
    const slot = preparationSlot(notes,getState()?.calendar || [],branch.value,date.value);
    get('opsPreparation').textContent = slot.closed ? dateLabel(slot.date)+' · cierre registrado'
      : dateLabel(slot.date)+' · '+hourLabel(slot.hour);
    get('opsEvidence').textContent = slot.closed ? 'Elige cuándo preparar el borrador según la operación.'
      : slot.observed ? `Notas de venta · ${slot.days} fechas comparables. Mediana de ${number.format(slot.rows)} renglones de ${hourLabel(slot.hour)} a ${hourLabel(slot.hour+1)}, entre las franjas de 14:00 a 17:00.`
      : 'Horario de referencia. Aún hay menos de tres fechas comparables en Notas de venta.';
    get('opsWindow').textContent = isClosed() ? 'Cierre registrado para el día de entrega' : windows[branch.value];
  }

  function resetRequest() {
    editingId = null;
    request.reset();
    get('opsSaveRequest').textContent = 'Guardar pedido del cliente';
    get('opsStopEdit').hidden = true;
  }

  function clearReference() {
    referenceRequest++;
    get('opsReference').textContent = getState()?.meta.demo
      ? 'Carga las facturas reales para calcular la referencia.' : 'Consulta Facturas para obtener una referencia.';
  }

  function stopForecast() {
    forecastJob?.controller.abort();
    forecastJob = null;
    get('opsSuggestStatus').textContent = '';
  }

  async function open({reset = false,section:nextSection = section} = {}) {
    if (!section && nextSection && nextSection !== 'pedidos') date.value = todayInMexico();
    section = nextSection;
    get('opsCallPanel').hidden = section !== 'call-center';
    get('opsForecastPanel').hidden = section !== 'pedidos';
    get('opsDraftPanel').hidden = section === 'call-center';
    get('opsReviewPanel').hidden = section !== 'jefes-piso';
    get('opsDraftTitle').textContent = section === 'jefes-piso' ? 'Pedido para autorizar' : 'Pedido editable';
    const wanted = selection();
    if (reset) {
      resetRequest();
      product.reset();
      review.reset();
      clearReference();
      stopForecast();
      get('opsProductDetails').open = false;
      key = null;
      order = null;
      render(true);
    }
    const current = getState();
    if (current && current !== catalogState) {
      catalogState = current;
      const rows = current.meta.demo ? [] : current.archive
        ? current.archive.sources.flatMap(source => source.coverage.products) : current.records;
      catalog = new Map(rows.map(row => [row.code,row.product]));
      get('opsCatalog').replaceChildren(...[...catalog].map(([code,name]) => {
        const option = document.createElement('option');
        option.value = code;
        option.label = name;
        return option;
      }));
      clearReference();
      stopForecast();
    }
    renderSchedule();
    if (!wanted) return;
    try {
      const saved = await loadOrder(wanted);
      if (wanted !== selection()) return;
      const next = saved ?? blankOrder();
      if (wanted !== key || next.revision >= (order?.revision ?? 0)) {
        key = wanted;
        order = next;
      }
      render();
      if (section !== 'call-center') void generateForecast();
    } catch(error) {
      if (wanted === selection()) status.textContent = error.message;
    }
    const sources = await getNotes();
    notes = sources;
    if (wanted === selection()) renderSchedule();
  }

  async function changeOrder(update, message, onSaved) {
    if (!order || selection() !== key || busy) return false;
    const target = key;
    const next = structuredClone(order);
    next.revision++;
    busy = true;
    render();
    try {
      update(next);
      await saveOrder(target,next,next.revision-1);
      channel?.postMessage(target);
      if (target === selection()) {
        key = target;
        order = next;
        status.textContent = message;
        onSaved?.();
      }
      return true;
    } catch(error) {
      if (target === selection()) status.textContent = error.message;
      return false;
    } finally {
      busy = false;
      render();
    }
  }

  for (const control of [branch,date]) control.addEventListener('change',() => void open({reset:true}));
  channel?.addEventListener('message',event => { if (event.data === selection()) void open(); });
  get('opsStopEdit').addEventListener('click',resetRequest);

  request.addEventListener('submit',event => {
    event.preventDefault();
    const data = new FormData(request);
    const code = data.get('code').trim();
    const customer = data.get('customer').trim();
    if (!code || !customer) { status.textContent = 'Captura un código y una referencia del cliente.'; return; }
    const item = {id:editingId ?? crypto.randomUUID(),code,name:productName(code),customer,kg:Number(data.get('kg')),
      pickup:data.get('pickup'),status:data.get('status'),account:data.has('account'),extra:data.has('extra'),handoff:data.get('handoff').trim()};
    void changeOrder(next => {
      const index = next.requests.findIndex(row => row.id === item.id);
      if (index < 0) next.requests.push(item);
      else next.requests[index] = item;
    },'Pedido del cliente guardado. Se recalculó el borrador.',resetRequest);
  });

  get('opsRequests').addEventListener('click',event => {
    const id = event.target.closest('[data-edit-request]')?.dataset.editRequest;
    const item = order?.requests.find(row => row.id === id);
    if (!item || busy) return;
    editingId = id;
    for (const name of ['customer','code','kg','pickup','status','handoff']) request.elements.namedItem(name).value = item[name];
    request.elements.namedItem('account').checked = item.account;
    request.elements.namedItem('extra').checked = !!item.extra;
    get('opsSaveRequest').textContent = 'Guardar cambios del cliente';
    get('opsStopEdit').hidden = false;
    get('opsCustomer').focus();
  });

  get('opsCode').addEventListener('input',clearReference);
  get('opsSuggest').addEventListener('click',() => void generateForecast(true));
  async function generateForecast(force = false) {
    const current = getState();
    if (!order || current?.meta.demo || busy || forecastJob || isClosed() || key !== selection()) {
      if (current?.meta.demo) get('opsSuggestStatus').textContent = 'Carga las facturas reales para preparar el borrador automáticamente.';
      return;
    }
    const branchId = branch.value;
    const delivery = date.value;
    const signature = JSON.stringify([current.archive?.id ?? current.meta.importedAt ?? current.sources.map(item => item.id),
      current.calendar.filter(item => item.type === 'cierre')]);
    const info = get('opsSuggestStatus');
    if (!force && (order.forecast?.signature === signature || order.approval)) {
      if (order.forecast) info.textContent = order.forecast.lines.length
        ? 'Propuesta guardada. Las ediciones y los pedidos confirmados se aplican al borrador.'
        : 'Facturas tiene pocos datos comparables para esta fecha.';
      return;
    }
    const job = {controller:new AbortController()};
    forecastJob = job;
    render();
    info.textContent = 'Preparando el borrador con Facturas…';
    try {
      const days = current.archive ? current.archive.sources.flatMap(source => source.coverage.days) : current.records;
      const dates = forecastDates(days,current.calendar,branchId,delivery);
      let sales;
      if (current.archive) {
        sales = await queryOrderDays({branch:branchId,dates:dates.all,archiveId:current.archive.id},
          {signal:job.controller.signal,onProgress:progress => {
            if (job === forecastJob) info.textContent = `Consultando Facturas · ${progress.loaded} de ${progress.total} fechas…`;
          }});
      } else {
        const wanted = new Set(dates.all);
        const byDate = new Map();
        for (const row of current.records) {
          if (row.branch !== branchId || !wanted.has(row.date)) continue;
          if (!byDate.has(row.date)) byDate.set(row.date,[]);
          byDate.get(row.date).push(row);
        }
        sales = [...byDate].map(([date,rows]) => ({date,...summarizeOrderDay(rows)}));
      }
      if (job !== forecastJob || current !== getState() || key !== selection()) return;
      const forecast = {...forecastOrder(dates,sales),signature,last:dates.recent[0] ?? dates.weekly[0] ?? null};
      if (!await changeOrder(next => {next.forecast = forecast;},'Propuesta de Facturas actualizada.')) {
        info.textContent = 'El borrador cambió mientras se calculaba. Puedes volver a calcular.';
        return;
      }
      if (job === forecastJob) info.textContent = forecast.lines.length
        ? `Hasta 20 productos por kilos previstos · últimas facturas comparadas: ${forecast.last}.`
        : 'Facturas tiene pocos datos comparables para esta fecha.';
    } catch(error) {
      if (job === forecastJob) info.textContent = error.message;
    } finally {
      if (job === forecastJob) { forecastJob = null; render(); }
    }
  }
  get('opsFindReference').addEventListener('click',async () => {
    const code = get('opsCode').value.trim();
    const current = getState();
    if (!code || !current || current.meta.demo || !selection()) {
      get('opsReference').textContent = 'Captura el código de producto para consultar Facturas.';
      return;
    }
    const target = ++referenceRequest;
    const delivery = date.value;
    const branchId = branch.value;
    const prior = shiftDate(delivery,-1);
    const last = current.archive?.history.summary.last;
    const end = last && last < prior ? last : prior;
    const filters = {branch:branchId,product:code,start:shiftDate(end,-83),end};
    get('opsReference').textContent = 'Buscando días comparables en Facturas…';
    try {
      const rows = current.archive ? await queryInvoices(filters) : current.records.filter(row => row.date >= filters.start && row.date <= end);
      if (target !== referenceRequest || current !== getState()) return;
      const reference = productReference(rows,current.calendar,branchId,code,delivery);
      if (reference.kg === null) {
        get('opsReference').textContent = 'Facturas tiene menos de tres fechas comparables con kilos válidos para este producto.';
        return;
      }
      get('opsTotal').value = reference.kg;
      get('opsReference').textContent = `Facturas · ${number.format(reference.kg)} kg de mediana en ${reference.days} días del mismo día de la semana con venta registrada, hasta ${dateLabel(end)}. Revisa el valor antes de guardarlo.`;
    } catch(error) {
      if (target === referenceRequest) get('opsReference').textContent = error.message;
    }
  });

  product.addEventListener('submit',event => {
    event.preventDefault();
    const data = new FormData(product);
    const code = data.get('code').trim();
    if (!code) { status.textContent = 'Captura un código de producto.'; return; }
    const adjustment = Number(data.get('adjustment'));
    const reason = data.get('reason').trim();
    if (adjustment && !reason) { status.textContent = 'Anota el motivo del ajuste de surtido.'; return; }
    const line = orderLines(order).find(item => item.code === code);
    const total = Number(data.get('total'));
    const details = {name:catalog.get(code) || line?.name || code,
      stock:data.get('stock') === '' ? null : Number(data.get('stock')),incoming:Number(data.get('incoming')),
      total,followForecast:line?.evidence?.kg === total,walkIn:Number(data.get('walkIn')),adjustment,reason};
    void changeOrder(next => {
      Object.defineProperty(next.products,code,{value:details,writable:true,enumerable:true,configurable:true});
      next.excluded = (next.excluded ?? []).filter(item => item !== code);
    },'Revisión del producto guardada.',() => { product.reset(); clearReference(); });
  });

  get('opsLines').addEventListener('click',event => {
    const remove = event.target.closest('[data-remove-product]')?.dataset.removeProduct;
    if (remove) {
      void changeOrder(next => {
        delete next.products[remove];
        next.excluded = [...new Set([...(next.excluded ?? []),remove])];
      },'Producto retirado de la propuesta. Los compromisos confirmados siguen en el borrador.');
      return;
    }
    const code = event.target.closest('[data-edit-product]')?.dataset.editProduct;
    if (!code || busy) return;
    const line = orderLines(order).find(item => item.code === code);
    get('opsProductDetails').open = true;
    product.elements.namedItem('code').value = code;
    for (const name of ['stock','incoming','total','walkIn']) product.elements.namedItem(name).value = line[name] ?? '';
    product.elements.namedItem('adjustment').value = line.adjustment ?? 0;
    product.elements.namedItem('reason').value = line.reason ?? '';
    clearReference();
    get('opsStock').focus();
  });

  review.addEventListener('submit',event => {
    event.preventDefault();
    const reviewer = get('opsReviewer').value.trim();
    if (!reviewer || get('opsApprove').disabled) return;
    void changeOrder(next => {
      next.approval = {reviewer,at:new Date().toISOString(),reviewedRevision:next.revision,
        lines:orderLines(next).filter(line => line.kg > 0)};
    },'Pedido autorizado. Descárgalo para compartirlo con el Frío.');
  });

  get('opsExport').addEventListener('click',async () => {
    const target = selection();
    try {
      const latest = await loadOrder(target);
      if (target !== selection()) return;
      if (!latest || !isCurrentApproval(latest) || isClosed()) {
        await open();
        status.textContent = 'Revisa y autoriza los cambios antes de descargar.';
        return;
      }
      downloadCSV(latest.approval.lines.map(line => ({
        sucursal:currentBranch(),fecha_entrega:date.value,codigo:line.code,producto:line.name,kilos_a_surtir:line.kg,
        autoriza:latest.approval.reviewer,revision:latest.revision,autorizado_el:latest.approval.at
      })),`pedido-frio-${branch.value}-${date.value}-r${latest.revision}.csv`);
    } catch(error) { status.textContent = error.message; }
  });

  function print() {
    if (!order || key !== selection() || busy || forecastJob) {
      status.textContent = 'Espera a que se cargue el borrador antes de imprimir.';
      return;
    }
    const lines = sortedLines();
    const finalLines = lines.filter(line => line.kg > 0);
    const pending = lines.filter(line => line.stock === null).length;
    const forecast = order.forecast;
    const approval = isCurrentApproval(order) ? 'Autorizado por '+order.approval.reviewer : 'Borrador para revisión';
    const fullDate = displayDate.format(new Date(date.value+'T12:00:00Z'));
    const target = get('opsPrintReport');
    target.innerHTML = `
      <header><p>Granjita · Abasto</p><h1>Reporte de pedido · ${escape(currentBranch())}</h1>
      <p>${escape(fullDate)} · ${escape(approval)} · Revisión ${order.revision}</p>
      <p>Preparación: ${escape(get('opsPreparation').textContent)}. Ventana para el Frío: ${escape(get('opsWindow').textContent)}.</p></header>
      <h2>Resumen del pedido</h2>
      <p>Venta habitual: ${kg(sum(lines,'total'))} kg · Call center confirmado: ${kg(sum(lines,'committed'))} kg
      (${kg(sum(lines,'extra'))} extraordinarios) · Mínimo previsto: ${kg(sum(lines,'needed'))} kg.</p>
      <p>Por pedir: ${kg(sum(finalLines,'kg'))} kg en ${finalLines.length} productos${pending ? ' · Total parcial, '+pending+' productos por verificar' : ''}.</p>
      <h2>Existencia y faltante por producto · kg</h2>
      ${table([...minimumLabels,'Ajuste y motivo'],lines.map(line => [...minimumCells(line),
        [line.adjustment ? kg(line.adjustment)+' kg' : '',escape(line.reason)].filter(Boolean).join(' · ')]),'Sin productos en el borrador.')}
      <h2>Lista para el Frío</h2>
      ${table(['Código','Producto','Kilos a surtir'],finalLines.map(line => [escape(line.code),escape(line.name),kg(line.kg)]),'Sin faltantes confirmados.')}
      <h2>Comparación con Facturas</h2>
      <p>${forecast?.last ? 'Últimas facturas comparadas: '+escape(forecast.last)+'. ' : ''}La referencia semanal es la mediana de fechas con venta y kilos válidos. El mismo día del mes se muestra como contexto. El ajuste estacional requiere dos años con datos y se limita al 25 %.</p>
      ${evidenceTable(forecast)}`;
    if (forecast?.weekdays.some(day => day.kg !== null)) {
      const chart = document.createElement('div');
      target.append(chart);
      renderBars(chart,forecast.weekdays.map(day => ({label:weekdays[day.day],value:day.kg,detail:`${day.count} fechas`})),
        {unit:'kg · mediana diaria de la sucursal',format:kg,maxItems:7});
    }
    document.body.classList.add('ops-report-print');
    try { window.print(); }
    finally { document.body.classList.remove('ops-report-print'); }
  }

  return {open,print};
}
