import {createRotationSummary} from './engine.mjs?v=rotacion';

export function bindRotation({getState,archiveClient}) {
  const get=id=>document.getElementById(id);
  const branch=get('rotationBranch'), threshold=get('rotationDays'), search=get('rotationSearch');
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
    body.replaceChildren();
    if (!current.lastDate) status.textContent='Esta sucursal todavía no tiene Facturas registradas en el histórico.';
    else status.textContent=`Histórico hasta el ${dateLabel(current.lastDate)} · ${number.format(rows.length)} productos con ${threshold.value} días o más sin venta registrada.`;
    for (const item of rows.slice(offset,offset+pageSize)) {
      const row=body.insertRow();
      for (const value of [item.name,item.code,dateLabel(item.date),number.format(item.days)]) row.insertCell().textContent=value;
    }
    if (!rows.length) {
      const cell=body.insertRow().insertCell();
      cell.colSpan=4;
      cell.textContent='Sin productos con esta selección.';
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
    const location=branch.value;
    if (active?.branch===location) return;
    close();
    current=cache.get(location);
    offset=0;
    if (current) {show();return;}
    const job={branch:location,controller:new AbortController()};
    active=job;
    body.replaceChildren();
    get('rotationPager').hidden=true;
    status.textContent='Buscando la última venta de cada producto…';
    try {
      const result=state.archive ? await archiveClient.request('sales-rotation',{branch:location},{signal:job.controller.signal,
        onProgress:progress=>{if(active===job) status.textContent=`Revisando Facturas · ${number.format(progress.rows)} renglones de la sucursal.`;}}) : (()=>{
        const rotation=createRotationSummary(location);
        state.records.forEach(rotation.visit);
        return rotation.finish();
      })();
      if (active!==job) return;
      cache.set(location,result);
      current=result;
      show();
    } catch(error) {
      if (active===job) status.textContent=error.message;
    } finally {
      if (active===job) active=null;
    }
  }

  branch.addEventListener('change',()=>void open());
  for (const filter of [threshold,search]) filter.addEventListener('input',()=>{offset=0;show();});
  get('rotationPrevious').addEventListener('click',()=>{offset=Math.max(0,offset-pageSize);show();});
  get('rotationNext').addEventListener('click',()=>{offset+=pageSize;show();});
  return {open,close};
}
