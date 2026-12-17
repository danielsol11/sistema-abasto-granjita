import {BRANCHES,createRotationSummary} from './engine.mjs?v=rotacion-reciente';

export function bindRotation({getState,archiveClient}) {
  const get=id=>document.getElementById(id);
  const branch=get('rotationBranch'), threshold=get('rotationDays'), search=get('rotationSearch');
  const windowSelect=get('rotationWindow'), sort=get('rotationSort');
  const selectedBranch=()=>branch.querySelector(':checked').value;
  const status=get('rotationStatus'), body=get('rotationRows');
  const number=new Intl.NumberFormat('es-MX');
  const formatDate=new Intl.DateTimeFormat('es-MX',{dateStyle:'medium',timeZone:'UTC'});
  const text=value=>value.toLocaleLowerCase('es-MX').normalize('NFD').replace(/[\u0300-\u036f]/g,'');
  const dateLabel=value=>formatDate.format(new Date(value+'T12:00:00Z'));
  let cachedState,current,active,offset=0;
  const cache=new Map();
  const pageSize=30;

  function show() {
    if (!current) return;
    const query=text(search.value.trim());
    const rows=current.products.filter(item=>item.days>=Number(threshold.value) && text(`${item.name} ${item.code}`).includes(query));
    if (sort.value==='recent') rows.sort((a,b)=>a.days-b.days || a.name.localeCompare(b.name,'es-MX'));
    const name=BRANCHES.find(item=>item.id===selectedBranch()).name;
    const cutoff=current.lastDate ? dateLabel(current.lastDate) : '';
    const scope=Number(windowSelect.value)>0 ? `Últimos ${windowSelect.value} días` : 'Todo el histórico';
    get('dataPeriod').textContent=cutoff ? `${name} · ${scope} al ${cutoff}` : name;
    body.replaceChildren();
    if (!current.lastDate) status.textContent=`${name} no tiene Facturas asignadas en el histórico cargado. Revisa la cobertura por sucursal en Antecedentes.`;
    else status.textContent=`Corte de ${name}: ${cutoff} · ${number.format(rows.length)} de ${number.format(current.products.length)} códigos vendidos en el periodo cumplen los filtros.`;
    for (const item of rows.slice(offset,offset+pageSize)) {
      const row=body.insertRow();
      for (const value of [item.name,item.code,dateLabel(item.date),number.format(item.days)]) row.insertCell().textContent=value;
    }
    if (!rows.length) {
      const cell=body.insertRow().insertCell();
      cell.colSpan=4;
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

  async function open() {
    const state=getState();
    if (cachedState!==state) {close();cache.clear();cachedState=state;}
    const location=selectedBranch(), windowDays=Number(windowSelect.value), key=`${location}|${windowDays}`;
    if (active?.key===key) return;
    close();
    current=cache.get(key);
    offset=0;
    if (current) {show();return;}
    const job={key,controller:new AbortController()};
    active=job;
    body.replaceChildren();
    get('rotationPager').hidden=true;
    status.textContent='Buscando la última venta de cada producto…';
    try {
      const result=state.archive ? await archiveClient.request('sales-rotation',{branch:location,windowDays},{signal:job.controller.signal,
        onProgress:progress=>{if(active===job) status.textContent=`Revisando Facturas · ${number.format(progress.rows)} renglones de la sucursal.`;}}) : (()=>{
        const rotation=createRotationSummary(location,{windowDays});
        state.records.forEach(rotation.visit);
        return rotation.finish();
      })();
      if (active!==job) return;
      cache.set(key,result);
      current=result;
      show();
    } catch(error) {
      if (active===job) status.textContent=error.message;
    } finally {
      if (active===job) active=null;
    }
  }

  branch.addEventListener('change',()=>void open());
  windowSelect.addEventListener('change',()=>void open());
  for (const filter of [threshold,search,sort]) filter.addEventListener('input',()=>{offset=0;show();});
  get('rotationPrevious').addEventListener('click',()=>{offset=Math.max(0,offset-pageSize);show();});
  get('rotationNext').addEventListener('click',()=>{offset+=pageSize;show();});
  return {open,close};
}
