import {BRANCHES,createSalesComparison} from './engine.mjs?v=comparaciones-productos';
import {renderLines} from './charts.mjs?v=comparaciones-productos';

const comparisonBranches = new Map(BRANCHES.map(branch=>[branch.id,branch]));
const comparisonDashes = {'001':'none','003':'8 4','002':'2 4'};
const comparisonNumber = new Intl.NumberFormat('es-MX',{maximumFractionDigits:1});
const comparisonMoney = new Intl.NumberFormat('es-MX',{style:'currency',currency:'MXN',maximumFractionDigits:2});
const comparisonPercent = new Intl.NumberFormat('es-MX',{style:'percent',maximumFractionDigits:1,signDisplay:'exceptZero'});
const comparisonMonth = new Intl.DateTimeFormat('es-MX',{month:'long',timeZone:'UTC'});

export function bindComparisons({getState,getHistory,archiveClient}) {
  const get = id => document.getElementById(id);
  const form = get('comparisonFilters');
  const status = get('comparisonStatus');
  const yearStatus = get('comparisonYearStatus');
  const month = get('comparisonMonth');
  const productFields = ['comparisonProduct','comparisonProductB','comparisonProductC'].map(get);
  let history, active, annualResult, renderedRange = '', renderedYears = '';
  let variationOrder = 0;

  for (let index=0;index<12;index++) month.add(new Option(comparisonMonth.format(Date.UTC(2025,index,1)),String(index)));

  function productTitle(code, fallback=code) {
    if (code===null) return 'Todos los productos';
    return [...productFields[0].options].find(option=>option.value===code)?.textContent || fallback;
  }

  function syncProductOptions() {
    for (const field of productFields) {
      const otherCodes=new Set(productFields.filter(item=>item!==field).map(item=>item.value));
      for (const option of field.options) option.disabled=!!option.value && option.value!==field.value && otherCodes.has(option.value);
    }
  }

  function formOptions() {
    const data = Object.fromEntries(new FormData(form));
    return {start:data.start,end:data.end,products:productFields.map(field=>field.value).filter(Boolean),metric:data.metric,grain:data.grain,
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
      button.textContent=productTitle(item.code,`${item.name} · ${item.code}`);
      button.title='Agregar este producto a la comparación';
      const labelCell=row.insertCell();
      if (productFields.some(field=>field.value===item.code)) labelCell.textContent=button.textContent;
      else labelCell.append(button);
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
      row.insertCell().textContent=Number.isFinite(item.total)?format(item.total):'Sin dato';
    }
    target.replaceChildren(table);
  }

  function displayOptions(metric) {
    return {unit:metric==='amount'?'MXN':'kg',format:value=>(metric==='amount'?comparisonMoney:comparisonNumber).format(value)};
  }

  function showRange(result, options) {
    const chart = displayOptions(options.metric);
    renderProductCharts(get('comparisonTrend'),result,group=>result.branches.map((id,index)=>({label:comparisonBranches.get(id).name,
      color:comparisonBranches.get(id).color,dash:comparisonDashes[id],values:result.periods.map((label,position)=>({label,value:group.trend[index][position]}))})),chart);
    renderProducts(result,chart.format);
    get('comparisonTrendPeriod').textContent=`${result.daily?'Por día':'Por mes'} · ${options.start} a ${options.end}`;
    status.textContent=`${result.branches.length} ${result.branches.length===1?'sucursal seleccionada':'sucursales seleccionadas'} · ${options.metric==='amount'?'Importe en MXN':'Kilos vendidos'}`;
  }

  function renderProductCharts(target, result, seriesFor, chart) {
    target.replaceChildren();
    const separate=result.series.some(group=>group.code!==null);
    for (const group of result.series) {
      const title=productTitle(group.code);
      const plot=document.createElement('div');
      const section=document.createElement('section');
      if (separate) {
        const heading=document.createElement('h3');
        heading.textContent=title;
        section.append(heading);
      }
      section.append(plot);
      target.append(section);
      renderLines(plot,seriesFor(group),{...chart,title});
    }
  }

  function showMonth() {
    const target=get('comparisonMonthTable');
    target.replaceChildren();
    if (!annualResult) return;
    const {result,options}=annualResult;
    const {format}=displayOptions(options.metric);
    const showValue=value=>Number.isFinite(value)?format(value):'Sin dato';
    const table=document.createElement('table');
    table.className='data-table';
    const heading=table.createTHead().insertRow();
    const hasVariation=result.years.length===2;
    for (const text of ['Producto','Sucursal',...result.years,...(hasVariation?['Diferencia']:[])]) {
      const cell=document.createElement('th');
      cell.scope='col';
      cell.textContent=text;
      heading.append(cell);
    }
    const body=table.createTBody();
    const variations=[];
    for (const group of result.series) {
      for (const id of result.branches) {
        const values=group.annual.map(points=>points[Number(month.value)].branches[id]);
        const row=body.insertRow();
        row.insertCell().textContent=productTitle(group.code);
        row.insertCell().textContent=comparisonBranches.get(id).name;
        for (const value of values) row.insertCell().textContent=showValue(value);
        if (hasVariation) {
          const change=values[1]-values[0];
          row.insertCell().textContent=Number.isFinite(change)?(change>0?'+':'')+format(change):'Sin dato';
          const variation=row.insertCell();
          if (!Number.isFinite(change) || values[0]<=0) {
            variation.textContent=Number.isFinite(change)?'Sin base':'Sin dato';
            variations.push({row,rate:null});
            continue;
          }
          const rate=change/values[0];
          variations.push({row,rate});
          const parts=comparisonPercent.formatToParts(rate);
          const value=document.createElement('strong');
          value.textContent=parts.map(part=>part.value).join('');
          if (parts.some(part=>part.type==='plusSign')) value.className='text-positive';
          if (parts.some(part=>part.type==='minusSign')) value.className='text-negative';
          variation.append(value);
        }
      }
    }
    if (hasVariation) {
      const cell=document.createElement('th');
      cell.scope='col';
      const button=document.createElement('button');
      button.type='button';
      button.className='btn ghost small';
      const updateOrder=()=>{
        cell.setAttribute('aria-sort',variationOrder>0?'ascending':variationOrder<0?'descending':'none');
        button.textContent='Variación % '+(variationOrder>0?'↑':variationOrder<0?'↓':'↕');
        button.title=variationOrder<0?'Ordenar de menor a mayor variación':'Ordenar de mayor a menor variación';
        if (variationOrder===0) return;
        const ordered=variations.filter(item=>item.rate!==null).sort((a,b)=>variationOrder*(a.rate-b.rate));
        body.append(...[...ordered,...variations.filter(item=>item.rate===null)].map(item=>item.row));
      };
      button.addEventListener('click',()=>{variationOrder=variationOrder<0?1:-1;updateOrder();});
      updateOrder();
      cell.append(button);
      heading.append(cell);
    }
    target.append(table);
  }

  function showYears(result, options) {
    renderProductCharts(get('comparisonYearChart'),result,group=>result.years.map((year,index)=>({label:year,
      color:['#70a9df','#e8b765'][index],dash:index?'7 4':'none',values:group.annual[index].map(point=>({...point,
        detail:point.days?`${comparisonNumber.format(point.days)} días-sucursal con datos`:''}))})),displayOptions(options.metric));
    annualResult={result,options};
    showMonth();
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
      const catalog=Array.from(get('productFilter').options).filter(option=>option.value!=='all');
      for (const field of productFields) {
        const previous=field.value;
        field.replaceChildren(new Option('Sin selección',''),...catalog.map(option=>option.cloneNode(true)));
        if (catalog.some(option=>option.value===previous)) field.value=previous;
      }
      syncProductOptions();
      if (first && last) {
        const recent = new Date(Date.parse(last+'T12:00:00Z')-29*86400000).toISOString().slice(0,10);
        get('comparisonFrom').value=recent>first?recent:first;
        get('comparisonTo').value=last;
        month.value=String(Number(last.slice(5,7))-1);
      }
      for (const [index,id] of ['comparisonYearA','comparisonYearB'].entries()) {
        get(id).replaceChildren(new Option('Sin selección',''),...years.map(year=>new Option(year,year)));
        get(id).value=years.includes('2025') && years.includes('2026') ? ['2025','2026'][index] : years[index] ?? '';
      }
      history=currentHistory;
      renderedRange='';
      renderedYears='';
    }
    const {years,...range}=formOptions();
    const annual={years,branches:range.branches,products:range.products,metric:range.metric,scope:'years'};
    const rangeKey=JSON.stringify(range), yearKey=JSON.stringify(annual), key=rangeKey+yearKey;
    if (renderedRange===rangeKey && renderedYears===yearKey || active?.key===key) return;
    active?.controller.abort();
    const job = {key,controller:new AbortController()};
    active=job;
    let progressTarget=status;
    if (renderedYears!==yearKey) {
      renderedYears='';
      annualResult=null;
      showMonth();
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

  form.addEventListener('change',()=>{syncProductOptions();void open();});
  month.addEventListener('change',showMonth);
  form.addEventListener('submit',event=>{event.preventDefault();void open();});
  get('comparisonProducts').addEventListener('click',event=>{
    const button=event.target.closest('[data-compare-product]');
    if (!button) return;
    const field=productFields.find(input=>!input.value);
    if (!field) return;
    if (!Array.from(field.options).some(option=>option.value===button.dataset.compareProduct)) {
      field.add(new Option(button.textContent,button.dataset.compareProduct));
    }
    field.value=button.dataset.compareProduct;
    syncProductOptions();
    field.focus();
    void open();
  });
  return {open,close(){active?.controller.abort();active=null;}};
}
