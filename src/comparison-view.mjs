import {BRANCHES,createSalesComparison} from './engine.mjs?v=comparaciones-2';
import {renderLines} from './charts.mjs?v=comparaciones-2';

const comparisonBranches = new Map(BRANCHES.map(branch=>[branch.id,branch]));
const comparisonDashes = {'001':'none','003':'8 4','002':'2 4'};
const comparisonNumber = new Intl.NumberFormat('es-MX',{maximumFractionDigits:1});
const comparisonMoney = new Intl.NumberFormat('es-MX',{style:'currency',currency:'MXN',maximumFractionDigits:2});

export function bindComparisons({getState,getHistory,archiveClient}) {
  const get = id => document.getElementById(id);
  const form = get('comparisonFilters');
  const status = get('comparisonStatus');
  const yearStatus = get('comparisonYearStatus');
  let history, active, renderedRange = '', renderedYears = '';

  function formOptions() {
    const data = Object.fromEntries(new FormData(form));
    return {start:data.start,end:data.end,product:data.product,metric:data.metric,grain:data.grain,
      branches:[...form.querySelectorAll('[name="branch"]:checked')].map(input=>input.value),
      years:[...new Set([data.yearA,data.yearB].filter(Boolean))]};
  }

  function renderProducts(result, format) {
    const target = get('comparisonProducts');
    if (!result.products.length) {
      target.textContent = 'Sin productos con una medida válida en este periodo.';
      return;
    }
    const table = document.createElement('table');
    table.className='data-table comparison-bars';
    const headings = table.createTHead().insertRow();
    for (const heading of ['Producto',...result.branches.map(id=>comparisonBranches.get(id).name),'Total']) {
      const cell = document.createElement('th');
      cell.scope='col';
      cell.textContent=heading;
      headings.append(cell);
    }
    const body = table.createTBody();
    const scale = Math.max(1,...result.products.flatMap(item=>result.branches.map(id=>Math.abs(item.branches[id] ?? 0))));
    for (const item of result.products) {
      const row = body.insertRow();
      const button = document.createElement('button');
      button.type='button';
      button.className='btn ghost small';
      button.dataset.compareProduct=item.code;
      button.textContent=`${item.name} · ${item.code}`;
      button.title='Comparar este producto en las gráficas de fechas y años';
      row.insertCell().append(button);
      for (const id of result.branches) {
        const value = item.branches[id];
        const cell = row.insertCell();
        if (!Number.isFinite(value)) {cell.textContent='Sin dato';continue;}
        cell.textContent=format(value);
        const bar = document.createElement('span');
        bar.className='comparison-bar';
        bar.setAttribute('aria-hidden','true');
        bar.style.width=`${100*Math.abs(value)/scale}%`;
        bar.style.backgroundColor=comparisonBranches.get(id).color;
        if (value<0) bar.classList.add('negative');
        cell.append(bar);
      }
      row.insertCell().textContent=format(item.total);
    }
    target.replaceChildren(table);
  }

  function displayOptions(metric) {
    return {unit:metric==='amount'?'MXN':'kg',format:value=>(metric==='amount'?comparisonMoney:comparisonNumber).format(value)};
  }

  function showRange(result, options) {
    const chart = displayOptions(options.metric);
    const series = result.branches.map((id,index)=>({label:comparisonBranches.get(id).name,color:comparisonBranches.get(id).color,
      dash:comparisonDashes[id],values:result.periods.map((label,position)=>({label,value:result.trend[index][position]}))}));
    renderLines(get('comparisonTrend'),series,{...chart,title:result.daily?'Ventas diarias por sucursal':'Ventas mensuales por sucursal'});
    renderProducts(result,chart.format);
    get('comparisonTrendPeriod').textContent=`${result.daily?'Por día':'Por mes'} · ${options.start} a ${options.end}`;
    status.textContent=`${result.branches.length} ${result.branches.length===1?'sucursal seleccionada':'sucursales seleccionadas'} · ${options.metric==='amount'?'Importe en MXN':'Kilos vendidos'}`;
  }

  function showYears(result, options) {
    renderLines(get('comparisonYearChart'),result.years.map((year,index)=>({label:year,color:['#70a9df','#e8b765'][index],
      dash:index?'7 4':'none',values:result.annual[index].map(point=>({...point,
        detail:point.days?`${comparisonNumber.format(point.days)} días-sucursal con datos`:''}))})),
      {...displayOptions(options.metric),title:'Ventas mensuales de los años elegidos'});
    yearStatus.textContent=result.years.length ? '' : 'Elige al menos un año para ver sus meses.';
  }

  function read(options, job, progressTarget, message) {
    const state=getState();
    if (state.archive) {
      return archiveClient.request('sales-comparison',{filters:options},{signal:job.controller.signal,onProgress:progress=>{
        if (active===job) progressTarget.textContent=`${message} · ${comparisonNumber.format(progress.rows)} renglones leídos.`;
      }});
    }
    const comparison=createSalesComparison(options);
    state.records.forEach(comparison.visit);
    return comparison.finish();
  }

  async function open() {
    const currentHistory = getHistory();
    if (history!==currentHistory) {
      const {first,last} = currentHistory.summary;
      const years = currentHistory.years.map(row=>String(row.year)).sort().reverse();
      const previousProduct = get('comparisonProduct').value;
      get('comparisonProduct').replaceChildren(...Array.from(get('productFilter').options,option=>option.cloneNode(true)));
      if (Array.from(get('comparisonProduct').options).some(option=>option.value===previousProduct)) get('comparisonProduct').value=previousProduct;
      if (first && last) {
        const recent = new Date(Date.parse(last+'T12:00:00Z')-29*86400000).toISOString().slice(0,10);
        get('comparisonFrom').value=recent>first?recent:first;
        get('comparisonTo').value=last;
      }
      for (const [index,id] of ['comparisonYearA','comparisonYearB'].entries()) {
        get(id).replaceChildren(new Option('Sin selección',''),...years.map(year=>new Option(year,year)));
        get(id).value=years[index] ?? '';
      }
      history=currentHistory;
      renderedRange='';
      renderedYears='';
    }
    const {years,...range}=formOptions();
    const annual={years,branches:range.branches,product:range.product,metric:range.metric,scope:'years'};
    const rangeKey=JSON.stringify(range), yearKey=JSON.stringify(annual), key=rangeKey+yearKey;
    if (renderedRange===rangeKey && renderedYears===yearKey || active?.key===key) return;
    active?.controller.abort();
    const job = {key,controller:new AbortController()};
    active=job;
    let progressTarget=status;
    if (renderedYears!==yearKey) {
      renderedYears='';
      get('comparisonYearChart').replaceChildren();
      yearStatus.textContent='Se consultarán los años después del periodo seleccionado.';
    }
    try {
      if (renderedRange!==rangeKey) {
        renderedRange='';
        get('comparisonTrend').replaceChildren();
        get('comparisonProducts').replaceChildren();
        get('comparisonTrendPeriod').textContent='';
        status.textContent='Consultando el periodo seleccionado…';
        const result=await read(range,job,status,'Consultando el periodo');
        if (active!==job) return;
        showRange(result,range);
        renderedRange=rangeKey;
      }
      if (renderedYears!==yearKey) {
        progressTarget=yearStatus;
        if (years.length) {
          yearStatus.textContent='Consultando los años seleccionados…';
          const result=await read(annual,job,yearStatus,'Consultando los años');
          if (active!==job) return;
          showYears(result,annual);
        } else yearStatus.textContent='Elige al menos un año para ver sus meses.';
        renderedYears=yearKey;
      }
    } catch(error) {
      if (active===job) {
        progressTarget.textContent=error.message;
        if (progressTarget===status) yearStatus.textContent='Revisa la selección para consultar los años.';
      }
    } finally {
      if (active===job) active=null;
    }
  }

  form.addEventListener('change',()=>void open());
  form.addEventListener('submit',event=>{event.preventDefault();void open();});
  get('comparisonProducts').addEventListener('click',event=>{
    const button=event.target.closest('[data-compare-product]');
    if (!button) return;
    const field=get('comparisonProduct');
    if (!Array.from(field.options).some(option=>option.value===button.dataset.compareProduct)) {
      field.add(new Option(button.textContent,button.dataset.compareProduct));
    }
    field.value=button.dataset.compareProduct;
    field.focus();
    void open();
  });
  return {open,close(){active?.controller.abort();active=null;}};
}
