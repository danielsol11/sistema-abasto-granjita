import {BRANCHES} from './engine.mjs';
import {loadOrder,saveOrder} from './storage.mjs?v=operaciones-1';
import {downloadCSV} from './files.mjs';
import {closedOn,comparableInvoiceDates,invoiceReferences,isCurrentApproval,orderLines,preparationSlot,productReference,shiftDate} from './operations.mjs';

const number = new Intl.NumberFormat('es-MX',{maximumFractionDigits:3});
const formatDate = new Intl.DateTimeFormat('es-MX',{weekday:'long',day:'numeric',month:'short',timeZone:'UTC'});
const dateLabel = date => formatDate.format(new Date(date+'T12:00:00Z'));
const escape = value => String(value ?? '').replace(/[&<>"']/g,c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const kg = value => value === null ? 'Por verificar' : number.format(value);
const hourLabel = hour => String(hour).padStart(2,'0')+':00';
const blankOrder = () => ({revision:0,products:{},requests:[],approval:null});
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

export function bindOperations({getState,getNotes,queryInvoices}) {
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
  let suggestionRequest = 0;
  let suggestionsLoading = false;
  let suggestions = [];

  date.value = shiftDate(todayInMexico(),1);
  const selection = () => date.validity.valid ? branch.value+'|'+date.value : '';
  const productName = code => catalog.get(code) || code;
  const isClosed = () => !!selection() && closedOn(getState()?.calendar || [],branch.value,date.value);

  function render(clearStatus = false) {
    if (clearStatus) status.textContent = '';
    const active = !!order && key === selection();
    const lines = active ? orderLines(order) : [];
    const approved = active && isCurrentApproval(order);
    const requests = active ? [...order.requests].sort((a,b) => a.pickup.localeCompare(b.pickup)) : [];
    const canApprove = active && !busy && !isClosed() && lines.some(line => line.kg > 0)
      && lines.every(line => line.kg !== null) && !approved;
    get('opsApprove').disabled = !canApprove;
    get('opsExport').disabled = !approved || busy || isClosed();
    for (const form of [request,product,review]) {
      for (const control of form.querySelectorAll('button,input,select')) {
        if (control.id !== 'opsApprove' && control.id !== 'opsExport' && control.id !== 'opsFindReference') control.disabled = !active || busy;
      }
    }
    get('opsFindReference').disabled = !active || busy || getState()?.meta.demo;
    get('opsSuggest').disabled = !active || busy || suggestionsLoading || getState()?.meta.demo || isClosed();
    get('opsApproval').textContent = approved ? 'Autorizado por '+order.approval.reviewer
      : active && order.approval ? 'Cambios por revisar' : 'En borrador';
    get('opsRequests').innerHTML = table(['Cliente / referencia','Producto','Kilos','Recoge','Estado','Cuenta y seguimiento','Acción'],requests.map(item => [
      escape(item.customer),escape(item.name),kg(item.kg),escape(item.pickup),stateLabels[item.status],
      (item.account?'Cuenta enviada':'Cuenta pendiente')+(item.handoff ? '<br>'+escape(item.handoff) : ''),
      `<button class="btn secondary small" type="button" data-edit-request="${escape(item.id)}" ${busy?'disabled':''}>Editar</button>`
    ]),'Sin pedidos de clientes para esta sucursal y fecha.');
    get('opsLines').innerHTML = table(['Producto','Venta prevista (kg)','Call center (kg)','Mostrador adicional (kg)','Físico (kg)','En camino (kg)','Pedir (kg)','Acción'],lines.map(line => [
      escape(line.name)+'<br>'+escape(line.code),kg(line.total),kg(line.committed),kg(line.walkIn),kg(line.stock),kg(line.incoming),kg(line.kg),
      `<button class="btn secondary small" type="button" data-edit-product="${escape(line.code)}" ${busy?'disabled':''}>Revisar</button>`+
      (Object.hasOwn(order.products,line.code) ? ` <button class="btn ghost small" type="button" data-remove-product="${escape(line.code)}" ${busy?'disabled':''}>Retirar revisión</button>` : '')
    ]),'Agrega un producto o confirma un pedido del call center para empezar.');
    get('opsSuggestions').hidden = !active || !suggestions.length;
    get('opsSuggestions').innerHTML = suggestions.length ? table(['Producto','Mediana (kg)','Fechas','Acción'],suggestions.map(item => [
      escape(productName(item.code))+'<br>'+escape(item.code),kg(item.kg),item.days,
      `<button class="btn secondary small" type="button" data-add-suggestion="${escape(item.code)}" ${busy||Object.hasOwn(order?.products ?? {},item.code)?'disabled':''}>${Object.hasOwn(order?.products ?? {},item.code)?'En borrador':'Agregar al borrador'}</button>`
    ]),'') : '';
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

  function clearSuggestions() {
    suggestionRequest++;
    suggestionsLoading = false;
    suggestions = [];
    get('opsSuggestStatus').textContent = '';
  }

  async function open({reset = false} = {}) {
    const wanted = selection();
    if (reset) {
      resetRequest();
      product.reset();
      review.reset();
      clearReference();
      clearSuggestions();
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
      clearSuggestions();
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
    } catch(error) {
      if (wanted === selection()) status.textContent = error.message;
    }
    const sources = await getNotes();
    notes = sources;
    if (wanted === selection()) renderSchedule();
  }

  async function changeOrder(update, message, onSaved) {
    if (!order || selection() !== key || busy) return;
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
    } catch(error) {
      if (target === selection()) status.textContent = error.message;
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
      pickup:data.get('pickup'),status:data.get('status'),account:data.has('account'),handoff:data.get('handoff').trim()};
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
    get('opsSaveRequest').textContent = 'Guardar cambios del cliente';
    get('opsStopEdit').hidden = false;
    get('opsCustomer').focus();
  });

  get('opsCode').addEventListener('input',clearReference);
  get('opsSuggest').addEventListener('click',async () => {
    const current = getState();
    const branchId = branch.value;
    const delivery = date.value;
    const target = ++suggestionRequest;
    const info = get('opsSuggestStatus');
    suggestionsLoading = true;
    suggestions = [];
    render();
    info.textContent = 'Buscando productos vendidos en días comparables…';
    try {
      const days = current.archive ? current.archive.sources.flatMap(source => source.coverage.days) : current.records;
      const dates = comparableInvoiceDates(days,current.calendar,branchId,delivery);
      const wanted = new Set(dates);
      const rows = [];
      if (current.archive && dates.length >= 3) {
        for (const day of dates) {
          if (target !== suggestionRequest || current !== getState()) return;
          const scanned = await queryInvoices({branch:branchId,start:day,end:day});
          for (const row of scanned) rows.push(row);
        }
      }
      if (target !== suggestionRequest || current !== getState()) return;
      const sales = current.archive ? rows : current.records.filter(row => wanted.has(row.date));
      suggestions = [...invoiceReferences(sales,current.calendar,branchId,delivery)]
        .map(([code,reference]) => ({code,...reference})).filter(item => item.kg > 0)
        .sort((a,b) => b.kg-a.kg || a.code.localeCompare(b.code)).slice(0,30);
      info.textContent = suggestions.length ? 'Hasta 30 productos por kilos de venta. Selecciona cuáles revisar.' :
        'Sin productos con al menos tres días comparables y kilos válidos.';
    } catch(error) {
      if (target === suggestionRequest) info.textContent = error.message;
    } finally {
      if (target === suggestionRequest) { suggestionsLoading = false; render(); }
    }
  });
  get('opsSuggestions').addEventListener('click',event => {
    const code = event.target.closest('[data-add-suggestion]')?.dataset.addSuggestion;
    const item = suggestions.find(row => row.code === code);
    if (!item || !order || Object.hasOwn(order.products,code)) return;
    void changeOrder(next => {
      Object.defineProperty(next.products,code,{value:{name:productName(code),stock:null,incoming:0,total:item.kg,walkIn:0},
        writable:true,enumerable:true,configurable:true});
    },'Producto agregado. Confirma la existencia física antes de autorizar.');
  });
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
    const details = {name:productName(code),stock:Number(data.get('stock')),incoming:Number(data.get('incoming')),
      total:Number(data.get('total')),walkIn:Number(data.get('walkIn'))};
    void changeOrder(next => {
      Object.defineProperty(next.products,code,{value:details,writable:true,enumerable:true,configurable:true});
    },'Revisión del producto guardada.',() => { product.reset(); clearReference(); });
  });

  get('opsLines').addEventListener('click',event => {
    const remove = event.target.closest('[data-remove-product]')?.dataset.removeProduct;
    if (remove) {
      void changeOrder(next => { delete next.products[remove]; },'Revisión retirada. Los compromisos confirmados siguen en el borrador.');
      return;
    }
    const code = event.target.closest('[data-edit-product]')?.dataset.editProduct;
    if (!code || busy) return;
    const line = orderLines(order).find(item => item.code === code);
    product.elements.namedItem('code').value = code;
    for (const name of ['stock','incoming','total','walkIn']) product.elements.namedItem(name).value = line[name] ?? '';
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
      const branchName = BRANCHES.find(item => item.id === branch.value).name;
      downloadCSV(latest.approval.lines.map(line => ({
        sucursal:branchName,fecha_entrega:date.value,codigo:line.code,producto:line.name,kilos_a_surtir:line.kg,
        autoriza:latest.approval.reviewer,revision:latest.revision,autorizado_el:latest.approval.at
      })),`pedido-frio-${branch.value}-${date.value}-r${latest.revision}.csv`);
    } catch(error) { status.textContent = error.message; }
  });

  return {open};
}
