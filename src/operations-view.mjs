import {BRANCHES} from './engine.mjs';
import {loadOrder,saveOrder} from './storage.mjs?v=operaciones-1';
import {downloadCSV} from './files.mjs';
import {renderBars} from './charts.mjs?v=pareto';
import {bindInventoryReferences} from './inventory-view.mjs?v=familia-producto';
import {closedOn,consolidateShipments,forecastDates,forecastOrder,isCurrentApproval,orderLines,preparationSlot,productReference,shiftDate,summarizeOrderDay} from './operations.mjs?v=abasto-3';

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
const COMBO_REFERENCE_KG=1000;
const conversionText=(lines,pending)=>lines.length
  ? `${kg(sum(lines,'kg'))} kg ≈ ${number.format(sum(lines,'kg')/COMBO_REFERENCE_KG)} combos${pending?' · faltan productos por verificar':''}`
  : 'La equivalencia aparece cuando hay kilos para surtir.';
const palletText=(lines,palletKg)=>palletKg>0
  ? lines.length
    ? `≈ ${number.format(sum(lines,'kg')/palletKg)} tarimas con ${kg(palletKg)} kg por tarima.`
    : `Referencia de tarima: ${kg(palletKg)} kg. La equivalencia aparece cuando hay kilos para surtir.`
  : 'Tarimas: captura los kilos por tarima cuando te confirmen el peso.';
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

export function bindOperations({getState,getNotes,queryInvoices,queryOrderDays,queryNotesHours,notesVersion,canEdit=true}) {
  const get = id => document.getElementById(id);
  const branch = get('opsBranch');
  const date = get('opsDate');
  const palletInput = get('opsPalletKg');
  const request = get('opsRequest');
  const product = get('opsProduct');
  const inventory=bindInventoryReferences({branch,product,canEdit});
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
  let editingProduct=null;
  const palletWeights=new Map();
  let referenceRequest = 0;
  let forecastJob = null;
  let section = null;
  let hourlyJob = null;
  let hourly = null;
  let hourlyError = '';

  date.value = shiftDate(todayInMexico(),1);
  const selection = () => date.validity.valid ? branch.value+'|'+date.value : '';
  const productName = code => catalog.get(code) || code;
  const isClosed = () => !!selection() && closedOn(getState()?.calendar || [],branch.value,date.value);
  const sortedLines = () => orderLines(order).sort((a,b) => (b.kg ?? 0)-(a.kg ?? 0) || b.needed-a.needed);
  const currentBranch = () => BRANCHES.find(item => item.id === branch.value).name;

  const minimumLabels = ['Producto','Venta habitual','Confirmados','Extraordinarios','Demanda prevista','Existencia física','Stock mín.','Stock máx.','En camino','Por pedir'];
  function minimumCells(line) {
    const {min,max}=inventory.getLimits(line.code);
    const {family,conservation,origin}=inventory.getClassification(line.code);
    const classification=[family,conservation,origin].filter(Boolean).join(' · ');
    const stock=kg(line.stock);
    const indicator=line.stock===null ? '' : min!==null && line.stock<min ? '<br><small class="text-negative">Debajo del mínimo</small>'
      : max!==null && line.stock>max ? '<br><small class="text-negative">Por encima del máximo</small>' : '';
    return [escape(line.name)+'<br><small>'+escape(line.code+(classification?' · '+classification:''))+'</small>',kg(line.total),kg(line.committed),kg(line.extra ?? 0),
      kg(line.needed),stock+indicator,min===null?'Sin definir':kg(min),max===null?'Sin definir':kg(max),kg(line.incoming),`<strong>${kg(line.kg)}</strong>`];
  }

  function evidenceText(line) {
    if (line.uplift > 0) return 'Temporada: +'+number.format(line.uplift*100)+' % sobre la referencia semanal';
    if (line.seasonal.kg === null) return 'Muestra estacional insuficiente';
    if (line.seasonal.years < 2) return 'Temporada observada en un solo año';
    return 'Referencia semanal';
  }

  function evidenceTable(forecast) {
    return table(['Producto','Mismo día semanal','Mismo mes de años anteriores','Mismo día del mes','Misma fecha de otros años','Criterio','Venta prevista'],
      (forecast?.lines ?? []).map(line => [
        escape(line.name), `${kg(line.weekly.kg)} kg · ${line.weekly.count} fechas`,
        line.seasonal.kg === null ? `— · ${line.seasonal.count} fechas` : `${kg(line.seasonal.kg)} kg · ${line.seasonal.count} fechas`,
        line.calendarDay.kg === null ? `— · ${line.calendarDay.count} fechas` : `${kg(line.calendarDay.kg)} kg · ${line.calendarDay.count} fechas`,
        Number.isFinite(line.anniversary?.kg) ? `${kg(line.anniversary.kg)} kg · ${line.anniversary.count} fechas` : '—',
        escape(evidenceText(line)),`${kg(line.kg)} kg`
      ]),'Todavía no hay productos con tres fechas comparables y kilos válidos.');
  }

  function renderHourly(target) {
    const heading = '<h3>Horas de mayor movimiento · Notas de venta</h3>';
    if (!hourly?.dates.length) {
      const message = hourlyJob ? 'Consultando horas de días comparables…' : hourlyError || 'Sin fechas comparables con hora registrada para esta sucursal.';
      target.innerHTML = heading+`<p class="form-help">${escape(message)}</p>`;
      return;
    }
    const ranked = hourly.rows.map((rows,hour) => ({rows,hour})).filter(item => item.rows)
      .sort((a,b) => b.rows-a.rows || a.hour-b.hour).slice(0,5);
    const productRows = hourly.products.flatMap(item => {
      const peak = Math.max(...item.rows);
      if (!peak) return [];
      const hour = item.rows.indexOf(peak);
      return [[escape(item.name),hourLabel(hour),number.format(peak),item.measured[hour] ? kg(item.kg[hour]) : '—']];
    });
    target.innerHTML = heading+`<p class="form-help">${hourly.dates.length} fechas del mismo día de la semana, de ${escape(hourly.dates.at(-1))} a ${escape(hourly.dates[0])}. Los renglones y kilos son históricos.</p><div class="order-hour-chart"></div>`+
      table(['Producto del pedido','Inicio de franja','Renglones','Kilos registrados'],productRows,'Sin notas con hora para los códigos incluidos en el pedido.');
    renderBars(target.querySelector('.order-hour-chart'),ranked.map(({rows,hour})=>({label:hourLabel(hour),value:rows})),
      {unit:'renglones con hora',format:kg,maxItems:5});
  }

  function stopHourly() {
    hourlyJob?.controller.abort();
    hourlyJob = null;
    hourly = null;
    hourlyError = '';
  }

  async function loadHourly() {
    if (!order || key !== selection() || section === 'call-center') return;
    const codes = sortedLines().slice(0,20).map(line=>line.code).sort();
    const tag = JSON.stringify([key,codes,getState().calendar,notesVersion()]);
    if (hourlyJob?.tag === tag || hourly?.tag === tag) return;
    stopHourly();
    const job = {tag,controller:new AbortController()};
    hourlyJob = job;
    renderHourly(get('opsHourlyEvidence'));
    try {
      const result = await queryNotesHours({branch:branch.value,date:date.value,calendar:getState().calendar,codes,signal:job.controller.signal});
      if (hourlyJob === job) hourly = {...result,tag:JSON.stringify([key,codes,getState().calendar,notesVersion()])};
    } catch(error) {
      if (hourlyJob === job && error.name !== 'AbortError') hourlyError = error.message;
    } finally {
      if (hourlyJob === job) {hourlyJob = null; renderHourly(get('opsHourlyEvidence'));}
    }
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
    get('opsAddProduct').disabled=!active||busy;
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
      `<button class="btn secondary small" type="button" data-edit-product="${escape(line.code)}" ${busy?'disabled':''}>Editar producto</button>`+
      (Object.hasOwn(order.products,line.code) || line.evidence ? ` <button class="btn ghost small" type="button" data-remove-product="${escape(line.code)}" ${busy?'disabled':''}>Retirar</button>` : '')+
      (line.underCommitted ? '<br><strong>El ajuste deja compromisos sin cubrir</strong>' : '')+
      (line.adjustment ? '<br>Faltante calculado: '+kg(line.calculated)+' kg · ajuste '+kg(line.adjustment)+' kg' : '')+
      (line.reason ? '<br><small>'+escape(line.reason)+'</small>' : '')
    ]),'Agrega un producto o confirma un pedido del call center para empezar.');
    const pending = lines.filter(line => line.stock === null).length;
    const finalLines = lines.filter(line => line.kg > 0);
    inventory.updateOrder(active?sum(finalLines,'kg'):null,pending>0);
    get('opsConversion').textContent=conversionText(finalLines,pending);
    get('opsPalletConversion').textContent=palletText(finalLines,palletWeights.get(branch.value));
    get('opsPending').textContent = pending
      ? `${pending} productos con existencia pendiente. El total es parcial hasta confirmar los kilos físicos.`
      : `${finalLines.length} productos · ${kg(sum(finalLines,'kg'))} kg para surtir`;
    get('opsReviewHelp').textContent = !active || busy ? 'Espera a que se cargue el borrador.'
      : isClosed() ? 'La sucursal tiene un cierre registrado en la fecha de entrega.'
      : approved ? 'Descarga el CSV y compártelo con el Frío por el canal habitual.'
      : pending ? 'Para autorizar, abre Editar producto y captura los kilos físicos de cada producto pendiente. Si no hay, captura 0.'
      : lines.some(line => line.underCommitted) ? 'Para autorizar, corrige los ajustes que dejan pedidos de clientes sin cubrir.'
      : !finalLines.length ? 'La autorización se habilita cuando hay al menos un producto con kilos por pedir.'
      : 'Escribe el nombre de quien revisó el pedido y selecciona Autorizar pedido. Luego descarga el CSV para compartirlo con el Frío.';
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

  function closeProduct() {
    editingProduct=null;
    product.reset();
    inventory.clearError();
    get('opsCode').readOnly=false;
    get('opsProductDetails').hidden=true;
    clearReference();
  }

  function openProduct(line=null) {
    closeProduct();
    editingProduct=line?.code ?? null;
    get('opsProductMode').textContent=line?'Editar producto':'Agregar producto';
    get('opsSaveProduct').textContent=line?'Guardar cambios':'Agregar al pedido';
    get('opsProductDetails').hidden=false;
    const code=get('opsCode');
    if(!line){code.focus();return;}
    code.value=line.code;
    inventory.fillLimits(line.code);
    code.readOnly=true;
    for(const name of ['stock','incoming','total','walkIn']) product.elements.namedItem(name).value=line[name]??'';
    product.elements.namedItem('adjustment').value=line.adjustment??0;
    product.elements.namedItem('reason').value=line.reason??'';
    get('opsStock').focus();
  }

  function stopForecast() {
    forecastJob?.controller.abort();
    forecastJob = null;
    get('opsSuggestStatus').textContent = '';
  }

  async function open({reset = false,section:nextSection = section,branch:nextBranch} = {}) {
    if (!section && nextSection && nextSection !== 'pedidos') date.value = todayInMexico();
    section = nextSection;
    if(nextBranch&&branch.value!==nextBranch){branch.value=nextBranch;reset=true;}
    get('view-operacion').dataset.orderBranch=branch.value;
    if (!palletWeights.has(branch.value)) {
      let saved=null;
      try {saved=localStorage.getItem('granjita-tarima-kg-'+branch.value);} catch {}
      const weight=Number(saved);
      palletWeights.set(branch.value,Number.isFinite(weight)&&weight>=0.001?weight:0);
    }
    palletInput.value=palletWeights.get(branch.value)||'';
    get('opsBranchTabs').hidden=section!=='pedidos';
    get('opsBranchField').hidden=section==='pedidos';
    for(const link of get('opsBranchTabs').querySelectorAll('[data-ops-branch]')) {
      if(link.dataset.opsBranch===branch.value)link.setAttribute('aria-current','page');
      else link.removeAttribute('aria-current');
    }
    get('opsCallPanel').hidden = section !== 'call-center';
    get('opsForecastPanel').hidden = section !== 'pedidos';
    get('opsDraftPanel').hidden = section === 'call-center';
    get('opsReviewPanel').hidden = section !== 'jefes-piso';
    get('opsCapacityPanel').hidden = section !== 'pedidos';
    inventory.open(date.validity.valid?date.value:'');
    get('opsDraftTitle').textContent = section === 'jefes-piso' ? 'Revisar el borrador' : 'Pedido editable';
    get('opsDraftDescription').textContent = section === 'jefes-piso'
      ? 'En Editar producto confirma los kilos físicos disponibles. Revisa la columna Por pedir y, al pie, la lista que autorizarás.'
      : 'Revisa la existencia física, los límites de stock y los kilos que se pedirán al Frío.';
    const wanted = selection();
    if (reset) {
      resetRequest();
      closeProduct();
      review.reset();
      clearReference();
      stopForecast();
      stopHourly();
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
      if (section !== 'call-center') {
        void generateForecast();
        void loadHourly();
      }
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
      void loadHourly();
    }
  }

  for (const control of [branch,date]) control.addEventListener('change',() => void open({reset:true}));
  palletInput.addEventListener('input',()=>{
    const weight=palletInput.valueAsNumber;
    const valid=Number.isFinite(weight)&&weight>=0.001;
    const empty=palletInput.value===''&&!palletInput.validity.badInput;
    if(!valid&&!empty) {
      get('opsPalletConversion').textContent='Escribe un peso mayor que cero.';
      return;
    }
    palletWeights.set(branch.value,valid?weight:0);
    try {
      const storageKey='granjita-tarima-kg-'+branch.value;
      if (valid) localStorage.setItem(storageKey,String(weight));
      else localStorage.removeItem(storageKey);
    } catch {}
    const lines=order&&key===selection()?sortedLines().filter(line=>line.kg>0):[];
    get('opsPalletConversion').textContent=palletText(lines,palletWeights.get(branch.value));
  });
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
    const signature = JSON.stringify(['abasto-3',current.archive?.id ?? current.meta.importedAt ?? current.sources.map(item => item.id),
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

  get('opsAddProduct').addEventListener('click',()=>{if(!busy&&order)openProduct();});
  get('opsCancelProduct').addEventListener('click',closeProduct);
  get('opsCode').addEventListener('change',event=>inventory.fillLimits(event.target.value.trim()));
  product.addEventListener('submit',event => {
    event.preventDefault();
    if(!order||busy||get('opsProductDetails').hidden)return;
    const data = new FormData(product);
    const code = data.get('code').trim();
    if (!code) { status.textContent = 'Captura un código de producto.'; return; }
    const limits=inventory.readLimits();
    if (!limits) return;
    const previousLimits=inventory.getLimits(code), branchId=branch.value;
    const classification={conservation:data.get('conservation'),origin:data.get('origin'),family:data.get('family').trim()};
    const previousClassification=inventory.getClassification(code);
    const adjustment = Number(data.get('adjustment'));
    const reason = data.get('reason').trim();
    if (adjustment && !reason) { status.textContent = 'Anota el motivo del ajuste de surtido.'; return; }
    const line = orderLines(order).find(item => item.code === code);
    if (!editingProduct && line) {status.textContent='Este producto ya está en el pedido. Usa Editar en su renglón.';return;}
    if (editingProduct && (code !== editingProduct || !line)) {status.textContent='Abre de nuevo el producto que quieres editar.';return;}
    const total = Number(data.get('total'));
    const details = {name:catalog.get(code) || line?.name || code,
      stock:data.get('stock') === '' ? null : Number(data.get('stock')),incoming:Number(data.get('incoming')),
      total,followForecast:line?.evidence?.kg === total,walkIn:Number(data.get('walkIn')),adjustment,reason};
    void changeOrder(next => {
      Object.defineProperty(next.products,code,{value:details,writable:true,enumerable:true,configurable:true});
      next.excluded = (next.excluded ?? []).filter(item => item !== code);
    },editingProduct?'Cambios del producto guardados.':'Producto agregado al pedido.',closeProduct).then(saved=>{
      if (!saved) return;
      try {
        if (limits.min!==previousLimits.min || limits.max!==previousLimits.max) inventory.saveLimits(branchId,code,limits);
        if (Object.entries(classification).some(([field,value])=>value!==(previousClassification[field] ?? ''))) {
          inventory.saveClassification(code,classification);
        }
      } catch {if (branchId===branch.value) status.textContent='El pedido se guardó. El navegador no pudo guardar todas las referencias del producto.';}
      if (branchId===branch.value) render();
    });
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
    if(line)openProduct(line);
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
    if (!order || key !== selection() || busy || forecastJob || hourlyJob) {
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
      <p>${escape(conversionText(finalLines,pending))} Referencia de 1,000 kg por combo.</p>
      <p>${escape(palletText(finalLines,palletWeights.get(branch.value)))}</p>
      <h2>Comparación con Facturas</h2>
      <p>${forecast?.last ? 'Últimas facturas comparadas: '+escape(forecast.last)+'. ' : ''}La referencia semanal es la mediana de fechas con venta y kilos válidos. Las comparaciones por fecha aportan contexto. El ajuste estacional requiere dos años con datos y se limita al 25 %.</p>
      ${evidenceTable(forecast)}
      <h3>Fechas consultadas y kilos registrados en la sucursal</h3>
      ${table(['Comparación','Fecha','Kilos registrados'],(forecast?.comparisons ?? []).map(item=>[
        escape(item.label),escape(item.date),kg(item.kg)+(item.partial?' · parcial':'')]),'Sin fechas de referencia en este borrador.')}`;
    if (forecast?.weekdays.some(day => day.kg !== null)) {
      const chart = document.createElement('div');
      target.append(chart);
      renderBars(chart,forecast.weekdays.map(day => ({label:weekdays[day.day],value:day.kg,detail:`${day.count} fechas`})),
        {unit:'kg · mediana diaria de la sucursal',format:kg,maxItems:7});
    }
    const hourSection = document.createElement('section');
    target.append(hourSection);
    renderHourly(hourSection);
    document.body.classList.add('ops-report-print');
    try { window.print(); }
    finally { document.body.classList.remove('ops-report-print'); }
  }

  return {open,print};
}

export function bindCedis() {
  const get = id => document.getElementById(id);
  const date = get('cedisDate');
  const status = get('cedisStatus');
  const target = get('cedisReport');
  const download = get('cedisExport');
  const names = Object.fromEntries(BRANCHES.map(branch=>[branch.id,branch.name]));
  let sequence = 0;
  date.value = shiftDate(todayInMexico(),1);

  async function read() {
    if (!date.validity.valid) return null;
    const delivery = date.value;
    const ids = ['001','003','002'];
    const orders = await Promise.all(ids.map(branch=>loadOrder(branch+'|'+delivery)));
    return {delivery,...consolidateShipments(Object.fromEntries(ids.map((branch,index)=>[branch,orders[index]])))};
  }

  async function open() {
    const run = ++sequence;
    download.disabled = true;
    target.replaceChildren();
    status.textContent = 'Consultando los pedidos autorizados…';
    try {
      const result = await read();
      if (run !== sequence) return;
      if (!result) {status.textContent = 'Selecciona una fecha de entrega.'; return;}
      const approved = result.byBranch.filter(item=>item.status==='Autorizado').length;
      const subtitle = `${approved} de 3 sucursales autorizadas${approved<3?' · Consolidado parcial':''}`;
      status.textContent = subtitle;
      download.disabled = !result.byBranch.some(item=>item.lines.length);
      const list = item => `<h3>${names[item.branch]} · ${escape(item.status)}</h3>
        ${table(['Código','Producto','Kilos'],item.lines.map(line=>[escape(line.code),escape(line.name),kg(line.kg)]),'Sin líneas autorizadas para esta sucursal.')}`;
      target.innerHTML = `<p><strong>Entrega ${escape(result.delivery)}</strong> · ${escape(subtitle)}</p>
        <article class="panel cedis-route"><div class="panel-body"><h2>México · Corralito y Calle 7</h2>
        <p class="form-help">Kilos autorizados por código de producto. Total México: ${kg(sum(result.mexico,'kg'))} kg.</p>
        ${table(['Código','Producto','Corralito (kg)','Calle 7 (kg)','Total México (kg)'],result.mexico.map(line=>
          [escape(line.code),escape(line.name),kg(line['001']),kg(line['003']),`<strong>${kg(line.kg)}</strong>`]),'Sin productos autorizados para México.')}
        ${result.byBranch.slice(0,2).map(list).join('')}</div></article>
        <article class="panel cedis-route"><div class="panel-body"><h2>Calpulalpan · entrega local</h2>${list(result.byBranch[2])}</div></article>`;
    } catch(error) {
      if (run === sequence) status.textContent = error.message;
    }
  }

  download.addEventListener('click',async ()=>{
    try {
      const result = await read();
      if (!result || result.delivery !== date.value) return;
      const rows = result.mexico.map(line=>({ruta:'México',codigo:line.code,producto:line.name,
        corralito_kg:line['001'],calle7_kg:line['003'],calpulalpan_kg:'',total_ruta_kg:line.kg}));
      rows.push(...result.byBranch[2].lines.map(line=>({ruta:'Calpulalpan',codigo:line.code,producto:line.name,
        corralito_kg:'',calle7_kg:'',calpulalpan_kg:line.kg,total_ruta_kg:line.kg})));
      if (!rows.length) {await open(); return;}
      const states = Object.fromEntries(result.byBranch.map(item=>['estado_'+item.branch,item.status]));
      downloadCSV(rows.map(line=>({fecha_entrega:result.delivery,...line,...states})),
        `consolidado-cedis-${result.delivery}.csv`);
    } catch(error) { status.textContent = error.message; }
  });
  date.addEventListener('change',()=>void open());
  if (typeof BroadcastChannel === 'function') {
    const updates = new BroadcastChannel('granjita-operaciones');
    updates.addEventListener('message',event=>{
      if (!get('view-cedis').hidden && event.data?.endsWith('|'+date.value)) void open();
    });
  }
  return {open,async print() {
    await open();
    if (target.childElementCount) window.print();
  }};
}
