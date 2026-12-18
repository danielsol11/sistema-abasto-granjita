import {BRANCHES,createRotationSummary} from './engine.mjs?v=rotacion-reciente';

const mexicoClock=new Intl.DateTimeFormat('es-MX',{dateStyle:'medium',timeStyle:'short',timeZone:'America/Mexico_City'});
const mexicoDate=new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:'America/Mexico_City'});
const dayMs=86400000;

function localSaleDate(timestamp) {
  if (!timestamp) return null;
  const parts=Object.fromEntries(mexicoDate.formatToParts(new Date(timestamp)).map(part=>[part.type,part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function combineRotation(history,snapshot,windowDays) {
  const cutoff=[history.lastDate,snapshot?.salesThrough].filter(Boolean).sort().at(-1) ?? null;
  const products=new Map(history.products.map(item=>[item.code,item]));
  for (const item of snapshot?.products ?? []) {
    const prior=products.get(item.code);
    const saleDate=localSaleDate(item.lastSaleAt);
    const useNew=saleDate && (!prior?.date || saleDate>=prior.date);
    products.set(item.code,{code:item.code,name:item.name || prior?.name || item.code,
      date:useNew?saleDate:prior?.date ?? null,lastSaleAt:useNew?item.lastSaleAt:null,lastMovementAt:item.lastMovementAt});
  }
  return {lastDate:cutoff,products:[...products.values()].map(item=>({...item,
    days:item.date && cutoff ? Math.max(0,Math.round((Date.parse(cutoff)-Date.parse(item.date))/dayMs)) : null,
  })).filter(item=>!windowDays || item.days===null || item.days<windowDays)
    .sort((a,b)=>(b.days ?? -1)-(a.days ?? -1) || a.name.localeCompare(b.name,'es-MX'))};
}

export function bindRotation({getState,archiveClient}) {
  const get=id=>document.getElementById(id);
  const branch=get('rotationBranch'), threshold=get('rotationDays'), search=get('rotationSearch');
  const windowSelect=get('rotationWindow'), sort=get('rotationSort');
  const selectedBranch=()=>branch.querySelector(':checked').value;
  const status=get('rotationStatus'), body=get('rotationRows'), sync=get('rotationSyncStatus');
  const number=new Intl.NumberFormat('es-MX');
  const formatDate=new Intl.DateTimeFormat('es-MX',{dateStyle:'medium',timeZone:'UTC'});
  const text=value=>value.toLocaleLowerCase('es-MX').normalize('NFD').replace(/[\u0300-\u036f]/g,'');
  const dateLabel=value=>formatDate.format(new Date(value+'T12:00:00Z'));
  let cachedState,current,active,snapshotStatus,offset=0;
  const cache=new Map();
  const pageSize=30;

  function show() {
    if (!current) return;
    const query=text(search.value.trim());
    const minimum=Number(threshold.value);
    const rows=current.products.filter(item=>(item.days===null ? minimum===0 : item.days>=minimum) && text(`${item.name} ${item.code}`).includes(query));
    if (sort.value==='recent') rows.sort((a,b)=>(a.days ?? Infinity)-(b.days ?? Infinity) || a.name.localeCompare(b.name,'es-MX'));
    const name=BRANCHES.find(item=>item.id===selectedBranch()).name;
    const cutoff=current.lastDate ? dateLabel(current.lastDate) : '';
    const scope=Number(windowSelect.value)>0 ? `Últimos ${windowSelect.value} días` : 'Todo el histórico';
    get('dataPeriod').textContent=cutoff ? `${name} · ${scope} al ${cutoff}` : name;
    sync.textContent=snapshotStatus?.snapshot ? `Actualización de NetSuite · ${mexicoClock.format(new Date(snapshotStatus.snapshot.updatedAt))} (hora de Ciudad de México)`
      : snapshotStatus?.error ? 'NetSuite · No se pudo consultar la actualización. Se muestran los antecedentes disponibles.'
      : 'NetSuite · Actualización pendiente';
    body.replaceChildren();
    if (!current.lastDate) status.textContent=`${name} no tiene Facturas asignadas en el histórico cargado. Revisa la cobertura por sucursal en Antecedentes.`;
    else status.textContent=`Corte de ventas de ${name}: ${cutoff} · ${number.format(rows.length)} de ${number.format(current.products.length)} códigos cumplen los filtros.`;
    for (const item of rows.slice(offset,offset+pageSize)) {
      const row=body.insertRow();
      const sale=item.lastSaleAt?mexicoClock.format(new Date(item.lastSaleAt)):item.date?dateLabel(item.date):'Sin venta registrada';
      const movement=item.lastMovementAt?mexicoClock.format(new Date(item.lastMovementAt))
        : snapshotStatus?.snapshot?'Sin dato':'Pendiente de NetSuite';
      for (const value of [item.name,item.code,sale,movement,item.days===null?'Sin dato':number.format(item.days)]) row.insertCell().textContent=value;
    }
    if (!rows.length) {
      const cell=body.insertRow().insertCell();
      cell.colSpan=5;
      cell.textContent=current.products.length ? 'Ningún producto cumple los filtros. Prueba Días sin venta → Todos o cambia la búsqueda.'
        : 'Sin productos vendidos en el periodo seleccionado.';
    }
    get('rotationPager').hidden=rows.length<=pageSize;
    get('rotationPrevious').disabled=offset===0;
    get('rotationNext').disabled=offset+pageSize>=rows.length;
    get('rotationPage').textContent=rows.length ? `${number.format(offset+1)}–${number.format(Math.min(offset+pageSize,rows.length))} de ${number.format(rows.length)}` : '';
  }

  function close() {
    active?.controller.abort();
    active=null;
  }

  async function readSnapshot(location,signal) {
    if (document.body.dataset.access!=='private') return {};
    try {
      const response=await fetch('/api/inventory/rotation?branch='+encodeURIComponent(location),{signal,cache:'no-store'});
      if (response.status===204 || response.status===404) return {};
      if (!response.ok || response.redirected) return {error:true};
      return {snapshot:await response.json()};
    } catch {
      return {error:true};
    }
  }

  async function open() {
    const state=getState();
    if (cachedState!==state) {close();cache.clear();cachedState=state;}
    const location=selectedBranch(), windowDays=Number(windowSelect.value), key=`${location}|${windowDays}`;
    if (active?.key===key) return;
    close();
    current=null;
    offset=0;
    const job={key,controller:new AbortController()};
    active=job;
    body.replaceChildren();
    get('rotationPager').hidden=true;
    sync.textContent='';
    status.textContent='Buscando la última venta de cada producto…';
    try {
      const history=cache.get(key) ?? (state.archive ? archiveClient.request('sales-rotation',{branch:location,windowDays},{signal:job.controller.signal,
        onProgress:progress=>{if(active===job) status.textContent=`Revisando Facturas · ${number.format(progress.rows)} renglones de la sucursal.`;}}) : (()=>{
        const rotation=createRotationSummary(location,{windowDays});
        state.records.forEach(rotation.visit);
        return rotation.finish();
      })());
      const [result,netSuite]=await Promise.all([history,readSnapshot(location,job.controller.signal)]);
      if (active!==job) return;
      cache.set(key,result);
      snapshotStatus=netSuite;
      const baseline=netSuite.snapshot && state.meta.demo ? {lastDate:null,products:[]} : result;
      current=combineRotation(baseline,netSuite.snapshot,windowDays);
      show();
    } catch(error) {
      if (active===job) status.textContent=error.message;
    } finally {
      if (active===job) active=null;
    }
  }

  branch.addEventListener('change',()=>void open());
  get('rotationRefresh').addEventListener('click',()=>void open());
  windowSelect.addEventListener('change',()=>void open());
  for (const filter of [threshold,search,sort]) filter.addEventListener('input',()=>{offset=0;show();});
  get('rotationPrevious').addEventListener('click',()=>{offset=Math.max(0,offset-pageSize);show();});
  get('rotationNext').addEventListener('click',()=>{offset+=pageSize;show();});
  return {open,close};
}
