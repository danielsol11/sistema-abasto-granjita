import {BRANCHES,inferMapping,normalizeRows,generateDemo,analyze,mergeRecords,parseDate} from './engine.mjs';
import {readFiles,csvTemplate,downloadCSV} from './files.mjs';
import {loadState,saveState} from './storage.mjs?v=operaciones-1';
import {validateBackup} from './backup.mjs';
import {productPareto,renderBars,renderLines,renderPareto} from './charts.mjs?v=pareto';
import {summarizeHistory} from './history.mjs';
import {bindNavigation} from './navigation.mjs';
import {createArchiveClient} from './archive-client.mjs?v=rotacion-reciente';
import {bindRotation} from './rotation-view.mjs?v=rotacion-actualizacion';
import {bindComparisons} from './comparison-view.mjs?v=variacion-orden';
import {bindNotesView} from './notes-view.mjs?v=pareto';
import {bindCedis,bindOperations} from './operations-view.mjs?v=clasificacion-pedidos';
import {closedOn,compareInvoiceMonths,summarizeOrderDay} from './operations.mjs?v=abasto-3';

const $=id=>document.getElementById(id);
const e=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const finite=v=>typeof v==='number'&&Number.isFinite(v);
const nf=new Intl.NumberFormat('es-MX',{maximumFractionDigits:1});
const mf=new Intl.NumberFormat('es-MX',{style:'currency',currency:'MXN',maximumFractionDigits:0});
const compact=new Intl.NumberFormat('es-MX',{notation:'compact',maximumFractionDigits:1});
const MONTHS=['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
const DAYS=['Lunes','Martes','Miércoles','Jueves','Viernes','Sábado','Domingo'];
const fmt=v=>finite(v)?nf.format(v):'—';
const money=v=>finite(v)?mf.format(v):'—';
const dateText=(date,long=false)=>date?new Intl.DateTimeFormat('es-MX',{day:'2-digit',month:long?'long':'short',year:'numeric',timeZone:'UTC'}).format(new Date(date+'T12:00:00Z')):'Sin registros';
const shortDate=date=>date?date.slice(8,10)+'/'+date.slice(5,7)+'/'+date.slice(0,4):'—';
const branchName=id=>BRANCHES.find(b=>b.id===id)?.name||(id==='all'?'Todas las sucursales':id);
const branchColor=id=>BRANCHES.find(b=>b.id===id)?.color||'#3A6EA5';
const fieldNames={date:'Fecha de venta',branch:'Sucursal',code:'Código de producto',product:'Nombre de producto',kg:'Peso real en kilos, si existe',quantity:'Cantidad vendida',measureUnit:'Unidad de medida de la cantidad',amount:'Importe de venta · MXN',unit:'Presentación / clasificación',ticket:'Folio de nota o ticket',lineId:'ID de renglón, si existe',cancelled:'Indicador de cancelación',movement:'Tipo de movimiento'};
const descriptors={
 resumen:['EL PANORAMA DE TU OPERACIÓN','Cada sucursal, mejor preparada.','Encuentra el ritmo de tus ventas y prepara las próximas decisiones.'],
 patrones:['DIRECCIÓN Y ANÁLISIS','Conoce el ritmo de la venta.','Días, meses y fechas que ayudan a preparar la operación.'],
 productos:['PRODUCTOS Y PRESENTACIONES','Cada producto cuenta una historia.','Consulta kilos, importes y presentaciones con el histórico seleccionado.'],
 comparaciones:['DIRECCIÓN Y ANÁLISIS','Comparaciones','Compara sucursales, productos y años con el histórico de Facturas.'],
 rotacion:['DIRECCIÓN Y ANÁLISIS','Rotación de productos','Encuentra productos para revisar existencias y oportunidades de venta por sucursal.'],
 planeacion:['JEFES DE PISO','Prepara los próximos días.','Referencias de venta para cada sucursal a partir de días comparables.'],
 calendario:['CONTEXTO DE LA OPERACIÓN','Las fechas también cuentan.','Distingue cierres conocidos, temporadas y fechas importantes.'],
 antecedentes:['ANTECEDENTES','Facturas','Consulta la cobertura de las facturas que alimentan ventas y productos.'],
 notas:['ANTECEDENTES','Notas de venta (horas)','Consulta a qué horas se registran las ventas por sucursal.'],
 pedidos:['ABASTO','Pedidos','Planea el surtido por sucursal y revisa el histórico detrás del pedido.'],
 'call-center':['ABASTO','Call center','Captura pedidos y horas de recolección para alimentar el borrador de la sucursal.'],
 'jefes-piso':['ABASTO','Jefes de piso','Elige la sucursal y la fecha de entrega. Aquí revisas y autorizas el mismo borrador que ves en Pedidos.'],
 cedis:['ABASTO','Consolidado CEDIS','Consulta los kilos autorizados para cargar las rutas de México y Calpulalpan.']
};
const icons={overview:'<rect x="3" y="3" width="7" height="7" rx="1.3"/><rect x="14" y="3" width="7" height="7" rx="1.3"/><rect x="3" y="14" width="7" height="7" rx="1.3"/><rect x="14" y="14" width="7" height="7" rx="1.3"/>',trend:'<path d="M4 19V5m0 14h16M7 14l4-4 4 2 5-7"/>',box:'<path d="M12 3l9 5v9l-9 5-9-5V8zM3 8l9 5 9-5M12 13v9M7.5 5.5l9 5"/>',clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/>',calendar:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 11h18m-14 4h3m4 0h3"/>',database:'<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v7c0 4 16 4 16 0V5M4 12v7c0 4 16 4 16 0v-7"/>',route:'<circle cx="5" cy="5" r="2"/><circle cx="19" cy="19" r="2"/><path d="M7 5h8a4 4 0 0 1 0 8H9a4 4 0 0 0 0 6h8"/>',download:'<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',upload:'<path d="M12 16V4m-5 5 5-5 5 5M4 16v5h16v-5"/>',info:'<circle cx="12" cy="12" r="9"/><path d="M12 10v7m0-11v1"/>',plus:'<path d="M12 4v16M4 12h16"/>',reset:'<path d="M4 11a8 8 0 1 1 1 5M4 4v7h7"/>',menu:'<path d="M4 6h16M4 12h16M4 18h16"/>'};
document.querySelectorAll('[data-icon]').forEach(el=>{el.innerHTML=`<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[el.dataset.icon]||icons.overview}</svg>`;});

let state=null,analysis=null,pendingImport=null,toastTimer=null,saveSequence=0,productPage=0;
let historyCache=null,historyRecords=null,historySources=null;
const navigation=bindNavigation();
const archiveClient=createArchiveClient();
const rotationView=bindRotation({getState:()=>state,archiveClient});
const comparisonView=bindComparisons({getState:()=>state,getHistory,archiveClient});
const notesView=bindNotesView({getCalendar:()=>state?.calendar || []});
const cedisView=bindCedis();
const operationsView=bindOperations({
 getState:()=>state,
 getNotes:notesView.sources,
 notesVersion:notesView.version,
 queryNotesHours:notesView.profile,
 queryInvoices:async filters=>(await archiveClient.request('query',{filters,calendar:state.calendar,limit:200000})).records,
 queryOrderDays:(payload,options)=>archiveClient.request('order-days',payload,options)
});
let activeJob=null,archiveQueryKey='',archiveQuerySequence=0,archiveCoverageSequence=0,archiveQueryError='',archiveQueryPending=false,archiveQueryController=null;
const selectedMetric=()=>$('metricFilter').value||'kg';
const metricValue=row=>row?.[selectedMetric()];
const metricFormat=value=>selectedMetric()==='amount'?money(value):`${fmt(value)} kg`;
const chartFormat=value=>selectedMetric()==='amount'?money(value):fmt(value);
const unit=()=>selectedMetric()==='amount'?'MXN':'kg';
const filters=()=>({branch:$('branchFilter').value,product:$('productFilter').value,start:$('fromFilter').value,end:$('toFilter').value,metric:selectedMetric(),planningStart:$('planningStart').value});
const orderViews=['pedidos','call-center','jefes-piso'];
const orderBranchRoutes=new Map([['#pedidos-corralito','001'],['#pedidos-calle-7','003'],['#pedidos-calpulalpan','002']]);
const currentView=()=>orderBranchRoutes.has(location.hash)?'pedidos':location.hash==='#datos'?'antecedentes':location.hash==='#horarios'?'notas':location.hash==='#operacion'?'pedidos':Object.hasOwn(descriptors,location.hash.slice(1))?location.hash.slice(1):'resumen';
const percent=(value,total)=>finite(value)&&finite(total)&&total>0?nf.format(value/total*100)+' %':'—';
function toast(message,error=false){clearTimeout(toastTimer);$('toast').textContent=message;$('toast').classList.toggle('warning',error);$('toast').hidden=false;toastTimer=setTimeout(()=>$('toast').hidden=true,6000);}
async function persist(){if(!state)return;const sequence=++saveSequence;$('saveStatus').textContent='Guardando en este navegador…';try{await saveState({...state,filters:filters(),version:1});if(sequence===saveSequence)$('saveStatus').textContent='Guardado en este navegador';}catch(error){$('saveStatus').textContent='No se pudo guardar: conserva tus archivos';toast(error.message||'No se pudo guardar la información.',true);}}
function metricCard(label,value,note,accent=''){return `<article class="metric-card${accent?' '+accent:''}"><span class="metric-label">${e(label)}</span><strong class="metric-value">${e(value)}</strong><span class="metric-note">${e(note)}</span></article>`;}
function table(headers,rows,empty='No hay registros con estos filtros.'){return `<table class="data-table"><thead><tr>${headers.map(h=>`<th scope="col">${e(h)}</th>`).join('')}</tr></thead><tbody>${rows.length?rows.map(r=>`<tr>${r.map(c=>`<td>${c}</td>`).join('')}</tr>`).join(''):`<tr><td colspan="${headers.length}" class="table-empty">${e(empty)}</td></tr>`}</tbody></table>`;}
function empty(target,text='No hay registros con estos filtros.'){target.innerHTML=`<div class="empty-state"><strong>Sin información para esta vista</strong><p>${e(text)}</p></div>`;}
function resetDateRange(){if(state.archive){const end=state.archive.history.summary.last;const start=end?new Date(Date.parse(end+'T12:00:00Z')-6*86400000).toISOString().slice(0,10):'';$('fromFilter').value=start;$('toFilter').value=end||'';return;}const dates=state.records.map(r=>r.date).sort();$('fromFilter').value=dates[0]||'';$('toFilter').value=dates.at(-1)||'';}
function setProductOptions(value='all'){
 const catalog=state.archive?state.archive.sources.flatMap(source=>source.coverage?.products||[]):state.records;
 const items=[...new Map(catalog.map(r=>[r.code,r.product])).entries()].sort((a,b)=>a[1].localeCompare(b[1],'es'));
 $('productFilter').innerHTML='<option value="all">Todos los productos</option>'+items.map(([code,name])=>`<option value="${e(code)}">${e(name)} · ${e(code)}</option>`).join('');
 $('productFilter').value=items.some(([code])=>code===value)?value:'all';
}
function restoreFilters(saved={}){resetDateRange();$('branchFilter').value=BRANCHES.some(b=>b.id===saved.branch)?saved.branch:'all';$('metricFilter').value=saved.metric==='amount'?'amount':'kg';setProductOptions(saved.product);if(saved.start)$('fromFilter').value=saved.start;if(saved.end)$('toFilter').value=saved.end;if(saved.planningStart)$('planningStart').value=saved.planningStart;}
function updateDatasetChrome(){
 const demo=!!state.meta?.demo;$('datasetBadge').textContent=demo?'Demostración':'Ventas cargadas';$('datasetBadge').className='badge '+(demo?'amber':'green');
 $('sourceCount').textContent=demo?'Demo':String(state.sources.length);
 $('datasetNotice').hidden=!demo;
 const h=getHistory().summary;$('dataPeriod').textContent=h.first?`${dateText(h.first)} – ${dateText(h.last)}`:'Carga un histórico para empezar';
}
function refresh(recompute=true){
 if(!state)return;
 const f=filters(),view=currentView(),operations=orderViews.includes(view),independent=operations||['antecedentes','notas','calendario','cedis','comparaciones','rotacion'].includes(view);const invalid=f.start&&f.end&&f.start>f.end;
 if(view!=='rotacion')rotationView.close();
 if(view!=='comparaciones')comparisonView.close();
 $('filterError').hidden=independent||!invalid;
 if(invalid&&!independent){$('filterError').textContent='La fecha inicial debe ser igual o anterior a la fecha final.';return;}
 const d=descriptors[view];$('pageEyebrow').textContent=d[0];$('pageTitle').textContent=d[1];$('pageDescription').textContent=d[2];
 const navigationLabel=document.querySelector(`[data-view="${view}"]`);$('breadcrumbCurrent').textContent=navigationLabel?Array.from(navigationLabel.childNodes).filter(node=>node.nodeType===3).map(node=>node.textContent).join('').trim():d[1];
 document.querySelectorAll('.view').forEach(el=>el.hidden=el.id!==`view-${operations?'operacion':view}`);
 document.querySelectorAll('[data-view]').forEach(el=>{if(el.dataset.view===view)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');});
 $('globalFilters').hidden=independent;
 $('headerImport').hidden=['notas','cedis'].includes(view);
 $('datasetNotice').hidden=['notas','cedis'].includes(view)||operations||!state.meta.demo;
 $('printReport').hidden=view==='call-center';
 if(view==='notas'){
  $('dataPeriod').textContent='';
  $('datasetBadge').hidden=true;
  navigation.closeMobile({restoreFocus:false});
  void notesView.load();
  return;
 }
 $('datasetBadge').hidden=false;
 $('archiveQueryNotice').hidden=independent||!state.archive;
 navigation.closeMobile({restoreFocus:false});
 if(state.archive&&!independent){
  const summary=view==='resumen';
  const key=JSON.stringify([state.archive.id,f,state.calendar,summary]);
  if(key!==archiveQueryKey||(recompute&&!archiveQueryPending)||(!analysis&&!archiveQueryPending&&!archiveQueryError))scheduleArchiveQuery(f,key,summary);
  if(archiveQueryPending||archiveQueryError||!analysis){
   document.querySelectorAll('.view').forEach(el=>el.hidden=true);
   $('archiveQueryText').textContent=archiveQueryError||'Consultando el periodo seleccionado sin cargar todo el histórico en memoria…';return;
  }
  $('archiveQueryText').textContent=`${fmt(analysis.summary.rows)} registros en la consulta. ${summary?'Se incluyó todo el rango seleccionado.':'Esta vista admite hasta 200,000 registros por consulta.'}`;
 }else if(independent){if(recompute)analysis=null;}else if(recompute||!analysis)analysis=analyze(state.records,state.calendar,f);
 const period=independent?{start:getHistory().summary.first,end:getHistory().summary.last}:analysis.meta;
 $('dataPeriod').textContent=period.start&&period.end?'Periodo: '+dateText(period.start)+' – '+dateText(period.end):'Sin registros en la selección';
 $('planningStart').value=f.planningStart||analysis?.meta.planningStart||'';
 if(view==='resumen')renderSummary();else if(view==='patrones')renderPatterns();else if(view==='productos')renderProducts();else if(view==='comparaciones')void comparisonView.open();else if(view==='rotacion')void rotationView.open();else if(view==='planeacion')renderPlanning();else if(view==='calendario')renderCalendar();else if(view==='antecedentes'){renderData();setInvoiceComparison();}else if(view==='cedis')void cedisView.open();else void operationsView.open({section:view,branch:orderBranchRoutes.get(location.hash)});
}

let comparisonState = null;
let comparisonJob = null;
function resetInvoiceComparison() {
 comparisonJob?.abort();
 comparisonJob = null;
 $('compareStatus').textContent = '';
 $('invoiceCompareChart').replaceChildren();
 $('invoiceCompareTable').replaceChildren();
}
function setInvoiceComparison() {
 if (comparisonState === state) return;
 comparisonState = state;
 resetInvoiceComparison();
 const history = getHistory();
 const years = history.years.map(item=>String(item.year)).sort().reverse();
 for (const [index,id] of ['compareYear','comparePrior'].entries()) {
  const field=$(id);
  const previous=field.value;
  field.replaceChildren(...years.map(year=>new Option(year,year)));
  field.value=years.includes(previous)?previous:(years[index] ?? years[0] ?? '');
 }
 if (!$('compareMonth').options.length) {
  $('compareMonth').replaceChildren(...MONTHS.map((month,index)=>new Option(month,String(index+1).padStart(2,'0'))));
  $('compareMonth').value=history.summary.last?.slice(5,7) || '01';
 }
}

$('invoiceCompare').addEventListener('change',resetInvoiceComparison);
$('invoiceCompare').addEventListener('submit',async event=>{
 event.preventDefault();
 resetInvoiceComparison();
 const source=state;
 const years=[$('compareYear').value,$('comparePrior').value];
 const month=$('compareMonth').value,branch=$('compareBranch').value;
 const info=$('compareStatus');
 if (years[0]===years[1]) { info.textContent='Selecciona dos años distintos.'; return; }
 const job=new AbortController();
 comparisonJob=job;
 info.textContent='Consultando Facturas…';
 try {
  const days=source.archive?source.archive.sources.flatMap(item=>item.coverage.days):source.records;
  const dates=compareInvoiceMonths(days,branch,month,years);
  let result;
  if (source.archive && dates.length) {
   result=await archiveClient.request('order-days',{branch,archiveId:source.archive.id,dates,totalsOnly:true},{signal:job.signal});
  } else {
   const grouped=new Map(dates.map(date=>[date,[]]));
   for(const row of source.records) if(row.branch===branch)grouped.get(row.date)?.push(row);
   result=[...grouped].map(([date,rows])=>({date,...summarizeOrderDay(rows)}));
  }
  if (comparisonJob!==job || source!==state) return;
  const totals=new Map(result.map(row=>[row.date,row]));
  const count=Math.max(...years.map(year=>new Date(Date.UTC(+year,+month,0)).getUTCDate()));
  const labels=Array.from({length:count},(_,i)=>String(i+1).padStart(2,'0'));
  const value=(year,label)=>{const date=`${year}-${month}-${label}`,row=totals.get(date);return row&&row.rows>row.missing&&!closedOn(source.calendar,branch,date)?row.total:null;};
  const series=years.map((year,i)=>({label:year,color:['#5798d2','#67b394'][i],values:labels.map(label=>({label,value:value(year,label)}))}));
  renderLines($('invoiceCompareChart'),series,{unit:'kg',format:fmt});
  const rows=labels.map(label=>{
   const [a,b]=years.map(year=>value(year,label));
   return [e(label),fmt(a),fmt(b),a===null||b===null?'—':fmt(a-b)];
  });
  $('invoiceCompareTable').innerHTML=table(['Día',years[0]+' (kg)',years[1]+' (kg)','Diferencia (kg)'],rows);
  const partial=result.filter(row=>row.missing>0&&row.missing<row.rows&&!closedOn(source.calendar,branch,row.date)).length;
  info.textContent=result.length?`Se excluyen cierres registrados.${partial?' Hay '+partial+' fechas con algún renglón sin kilos.':''}`:'Sin facturas para esta selección.';
 } catch(error) {
  if (comparisonJob===job && error.name!=='AbortError') info.textContent=error.message;
 } finally {if(comparisonJob===job)comparisonJob=null;}
});
function scheduleArchiveQuery(f,key,summary){
 archiveQueryController?.abort();archiveQueryController=new AbortController();
 const sequence=++archiveQuerySequence,datasetId=state.archive.id;
 archiveQueryKey=key;archiveQueryError='';archiveQueryPending=true;analysis=null;
 archiveClient.request(summary?'sales-summary':'query',{filters:f,calendar:state.calendar,limit:200000},{signal:archiveQueryController.signal,
  onProgress:progress=>{
   if(summary&&sequence===archiveQuerySequence&&currentView()==='resumen')$('archiveQueryText').textContent=`Consolidando el periodo… ${fmt(progress.rows)} registros incluidos hasta ahora.`;
  }}).then(result=>{
  if(sequence!==archiveQuerySequence||state.archive?.id!==datasetId)return;
  analysis=result;archiveQueryPending=false;refresh(false);
 }).catch(error=>{if(sequence!==archiveQuerySequence)return;archiveQueryPending=false;archiveQueryError=error.message||'No se pudo consultar el histórico. Reduce el periodo e intenta de nuevo.';refresh(false);});
}
const PARETO_PAGE_SIZE=15;
const paretoPercent=new Intl.NumberFormat('es-MX',{style:'percent',maximumFractionDigits:1}).format;
let paretoPage=0,paretoModel=null,paretoAnalysis=null,paretoMetric='';

function renderProductPareto(){
 const metric=selectedMetric();
 if(paretoAnalysis!==analysis||paretoMetric!==metric) {
  paretoModel=productPareto(analysis.products,metric);
  paretoPage=0;
  paretoAnalysis=analysis;
  paretoMetric=metric;
 }
 const {entries,cutoff,excluded}=paretoModel;
 const count=entries.length;
 const pages=Math.max(1,Math.ceil(count/PARETO_PAGE_SIZE));
 paretoPage=Math.max(0,Math.min(paretoPage,pages-1));
 const offset=paretoPage*PARETO_PAGE_SIZE;
 const visible=entries.slice(offset,offset+PARETO_PAGE_SIZE);
 const metricLabel=metric==='kg'?'kilos vendidos':'importe de venta';
 $('paretoSummary').innerHTML=cutoff?`<strong>${fmt(cutoff.rank)} de ${fmt(count)} productos</strong><span>concentran ${paretoPercent(cutoff.cumulative)} de los ${metricLabel} con saldo positivo. El corte del 80 % se alcanza con ${e(cutoff.product)}.</span>`:'';
 $('paretoControls').hidden=pages<2;
 $('paretoPrevious').disabled=paretoPage===0;
 $('paretoNext').disabled=paretoPage===pages-1;
 $('paretoJump').disabled=!cutoff||Math.floor((cutoff.rank-1)/PARETO_PAGE_SIZE)===paretoPage;
 $('paretoRange').textContent=count?`Productos ${fmt(offset+1)}–${fmt(offset+visible.length)} de ${fmt(count)}`:'';
 $('paretoDetails').hidden=!count;
 $('paretoTable').innerHTML=count?table(['Lugar','Producto / código',unit(),'Participación','Acumulado'],
  visible.map(item=>[fmt(item.rank),`<span class="product-name">${e(item.product)}<small>${e(item.code)}</small></span>`,
   e(chartFormat(item.value)),paretoPercent(item.share),`<strong>${paretoPercent(item.cumulative)}</strong>`])):'';
 $('paretoNote').textContent=excluded?`${fmt(excluded)} productos quedan fuera del cálculo por tener saldo cero, negativo o sin dato en esta medida.`:'';
 renderPareto($('topProducts'),paretoModel,{offset,pageSize:PARETO_PAGE_SIZE,unit:unit(),format:chartFormat});
}
$('paretoPrevious').addEventListener('click',()=>{if(analysis){paretoPage--;renderProductPareto();}});
$('paretoNext').addEventListener('click',()=>{if(analysis){paretoPage++;renderProductPareto();}});
$('paretoJump').addEventListener('click',()=>{
 if(analysis&&paretoModel?.cutoff){paretoPage=Math.floor((paretoModel.cutoff.rank-1)/PARETO_PAGE_SIZE);renderProductPareto();}
});

function renderSummary(){
 const s=analysis.summary;
 $('summaryMetrics').innerHTML=metricCard('Kilos vendidos',finite(s.kg)?compact.format(s.kg)+' kg':'—',s.missingKgRows?`${fmt(s.missingKgRows)} renglones sin peso real`:'Peso real registrado','volume')+metricCard('Importe de venta',finite(s.amount)?'$'+compact.format(s.amount):'—',s.missingAmountRows?'Importe parcial · MXN':'Pesos mexicanos · MXN')+metricCard('Días con registros',fmt(s.dates),`${fmt(s.branches)} sucursales · ${fmt(s.products)} productos`)+metricCard(s.operations===null?'Folios identificados':'Operaciones',fmt(s.operations??s.ticketCount),s.operations===null?'Cobertura de folios incompleta':'Folio distinto por sucursal y fecha');
 $('trendUnit').textContent=unit();
 renderLines($('summaryTrend'),[{label:selectedMetric()==='kg'?'Kilos vendidos':'Importe de venta',color:'#5798d2',values:monthSlots(analysis.monthly)}],{unit:unit(),format:chartFormat});
 renderBars($('branchChart'),analysis.coverage.map(b=>({label:b.name,value:metricValue(b),color:b.color,
  detail:`${fmt(b.days)} días con registros · ${fmt(b.rows)} renglones`})),{unit:unit(),format:chartFormat,maxItems:3});
 const total=metricValue(s);$('branchChartNote').textContent=finite(total)?`${metricFormat(total)} en el periodo seleccionado. Los kilos y el importe se analizan por separado.`:'No hay una medida válida para este periodo.';
 renderBars($('summaryWeekdays'),analysis.weekdays.map(d=>({label:d.label,value:selectedMetric()==='kg'?d.avgKg:d.avgAmount,color:'#5798d2',detail:`${d.days} días-sucursal con registros`})),{unit:unit(),format:chartFormat,maxItems:7});
 renderProductPareto();
 $('summaryCoverage').innerHTML=analysis.coverage.map(b=>`<div class="coverage-item"><strong><span class="branch-dot" style="background:${b.color}"></span>${e(b.name)}</strong><span>${b.first?e(dateText(b.first)+' – '+dateText(b.last)):'Sin registros'}</span><div class="stat-row"><span>Días con registros</span><b>${fmt(b.days)}</b></div><div class="stat-row"><span>Cierres declarados</span><b>${fmt(b.closedDays)}</b></div><div class="stat-row"><span>Días sin registro ni cierre</span><b>${fmt(b.missingDates)}</b></div></div>`).join('');
}
function monthSlots(monthly){
 if(!monthly.length)return[];const first=monthly[0].date,last=monthly.at(-1).date;const out=[];let year=+first.slice(0,4),month=+first.slice(5,7);
 while(`${year}-${String(month).padStart(2,'0')}-01`<=last&&out.length<360){const row=monthly.find(m=>m.year===year&&m.month===month);out.push({label:`${MONTHS[month-1]} ${String(year).slice(2)}`,value:row?metricValue(row):null});if(++month>12){year++;month=1;}}
 return out;
}
function renderPatterns(){
 const good=analysis.weekdays.filter(d=>finite(selectedMetric()==='kg'?d.avgKg:d.avgAmount)).sort((a,b)=>(selectedMetric()==='kg'?b.avgKg:b.avgAmount)-(selectedMetric()==='kg'?a.avgKg:a.avgAmount));
 const peaks=[...analysis.daily].filter(d=>finite(metricValue(d))).sort((a,b)=>metricValue(b)-metricValue(a));
 $('patternMetrics').innerHTML=metricCard('Día con mayor promedio',good[0]?.label||'—',good[0]?metricFormat(selectedMetric()==='kg'?good[0].avgKg:good[0].avgAmount)+' por día-sucursal':'Sin registros comparables')+metricCard('Mayor fecha observada',peaks[0]?shortDate(peaks[0].date):'—',peaks[0]?metricFormat(metricValue(peaks[0])):'Sin datos')+metricCard('Meses con registros',fmt(analysis.monthly.length),'No se completan meses sin datos')+metricCard('Días-sucursal comparables',fmt(analysis.summary.branchDays),'Se excluyen cierres declarados');
 renderLines($('yearChart'),analysis.monthlyByYear.map((y,i)=>({label:String(y.year),color:['#5798d2','#67b394','#d9ad55','#b185cc'][i%4],values:MONTHS.map((label,index)=>({label,value:metricValue(y.values.find(v=>v.month===index+1))??null}))})),{unit:unit(),format:chartFormat});
 renderBars($('patternWeekdays'),analysis.weekdays.map(d=>({label:d.label,value:selectedMetric()==='kg'?d.avgKg:d.avgAmount,color:'#5798d2',
  detail:`${d.days} días-sucursal con registros`})),{unit:unit(),format:chartFormat,maxItems:7});
 $('peakDates').innerHTML=peaks.length?table(['Fecha','Venta registrada','Renglones'],peaks.slice(0,7).map(p=>[e(dateText(p.date)),`<strong>${e(metricFormat(metricValue(p)))}</strong>`,fmt(p.rows)])):'<div class="empty-state">Sin registros en este periodo.</div>';
}
function productRows(){let items=analysis.products;const query=$('productSearch').value.trim().toLocaleLowerCase('es');if(query)items=items.filter(p=>`${p.code} ${p.product}`.toLocaleLowerCase('es').includes(query));items=[...items];if($('productSort').value==='name')items.sort((a,b)=>a.product.localeCompare(b.product,'es'));else if($('productSort').value==='rows')items.sort((a,b)=>b.rows-a.rows);return items;}
function renderProducts(){
 const items=productRows(),pageSize=25,pages=Math.max(1,Math.ceil(items.length/pageSize));productPage=Math.min(productPage,pages-1);const shown=items.slice(productPage*pageSize,(productPage+1)*pageSize);
 $('productTable').innerHTML=table(['Producto / código','Kilos','Importe · MXN','Presentaciones','Renglones'],shown.map(p=>[`<span class="product-name">${e(p.product)}<small>${e(p.code)}</small></span>`,e(fmt(p.kg)),e(money(p.amount)),e(p.units.join(', ')||'No indicada'),e(fmt(p.rows))]))+`<div class="table-pagination"><span>${fmt(items.length)} productos · Página ${productPage+1} de ${pages}</span><div><button class="btn ghost small" type="button" data-product-page="-1" ${productPage===0?'disabled':''}>Anterior</button><button class="btn ghost small" type="button" data-product-page="1" ${productPage>=pages-1?'disabled':''}>Siguiente</button></div></div>`;
 renderBars($('productChart'),items.slice(0,12).map(p=>({label:p.product,value:metricValue(p),color:'#5798d2',
  detail:`Código ${p.code} · ${fmt(p.rows)} renglones`})),{unit:unit(),format:chartFormat,maxItems:12});
}
function renderPlanning(){
 $('planningTable').innerHTML=table(['Fecha','Sucursal','Referencia · kg','Referencia · MXN','Días comparables','Estado'],analysis.planning.map(p=>[`${e(dateText(p.date))}<small class="cell-note">${e(p.label)}</small>`,`<span class="branch-dot" style="background:${branchColor(p.branch)}"></span>${e(branchName(p.branch))}`,e(fmt(p.kg)),e(money(p.amount)),`${e(p.kgSamples)} con kilos / ${e(p.amountSamples)} con importe`,`<span class="badge ${p.closed?'amber':p.hasReference?'blue':'muted'}">${p.closed?'Cierre declarado':p.hasReference?'Referencia histórica':'Histórico insuficiente'}</span>`]),'Selecciona un periodo con ventas para construir referencias.');
}
function renderCalendar(){
 const items=[...state.calendar].sort((a,b)=>a.start.localeCompare(b.start));
 $('calendarList').innerHTML=items.length?items.map(c=>`<article class="calendar-event"><div class="stat-row"><span class="badge ${c.type==='cierre'?'amber':'blue'}">${c.type==='cierre'?'Cierre operativo':'Fecha importante'}</span><button class="btn ghost small" type="button" data-remove-event="${e(c.id)}" aria-label="Quitar ${e(c.title)}">Quitar</button></div><h3>${e(c.title)}</h3><p>${e(branchName(c.branch))} · ${e(shortDate(c.start))} – ${e(shortDate(c.end))}</p>${c.note?`<p class="muted-text">${e(c.note)}</p>`:''}</article>`).join(''):'<div class="empty-state"><strong>El calendario está listo para tus fechas</strong><p>Agrega cierres conocidos y eventos. Las fechas de la demostración se retiran al reemplazarla por tus ventas.</p></div>';
}
function renderData(){
 const history=getHistory(),s=history.summary,rows=s.rows;
 $('exportRecords').lastChild.textContent=state.archive?'Descargar histórico JSONL':'Exportar antecedentes';
 $('dataPeriod').textContent=s.first?`${dateText(s.first)} – ${dateText(s.last)}`:'Sin antecedentes cargados';
 $('historyMetrics').innerHTML=metricCard('Registros de venta',fmt(rows),`${fmt(s.productsCount)} productos · ${fmt(s.branchesCount)} sucursales`)+metricCard('Años registrados',fmt(s.yearsCount),history.years.map(y=>y.year).join(' · ')||'Sin años registrados')+metricCard('Meses con registros',fmt(s.monthsCount),'Periodos distintos de año y mes')+metricCard('Días con registros',fmt(s.daysCount),'Fechas distintas del histórico');
 $('dataStatus').innerHTML=[['Conjunto activo',state.meta.demo?'Demostración sintética':'Antecedentes cargados'],['Primera venta registrada',s.first?shortDate(s.first):'—'],['Última venta registrada',s.last?shortDate(s.last):'—'],['Archivos incorporados',state.meta.demo?'Demostración':fmt(state.sources.length)],['Con peso real',`${fmt(rows-s.missingKgRows)} · ${percent(rows-s.missingKgRows,rows)}`],['Última incorporación',state.meta.importedAt?new Date(state.meta.importedAt).toLocaleString('es-MX'):'Demostración']].map(([label,value])=>`<div class="stat-row"><span>${e(label)}</span><strong>${e(value)}</strong></div>`).join('')+'<div class="history-backups"><button type="button" class="btn secondary small" id="backupState">Descargar respaldo</button><button type="button" class="btn ghost small" id="restoreState">Restaurar respaldo</button></div><p class="form-help">El enlace y el código no contienen tus bases. Cada navegador conserva su propia información; utiliza el respaldo para trasladarla.</p>';
 const oldYear=$('historyYear').value;
 $('historyYear').innerHTML='<option value="all">Todos los años</option>'+history.years.map(y=>`<option value="${y.year}">${y.year}</option>`).join('');
 $('historyYear').value=history.years.some(y=>String(y.year)===oldYear)?oldYear:'all';
 $('historyYears').innerHTML=history.years.map(y=>`<button type="button" class="history-year" data-history-year="${y.year}" aria-pressed="${String(y.year)===String($('historyYear').value)}"><strong>${y.year}</strong><span>${fmt(y.rows)} registros</span><small>${y.months.map(m=>MONTHS[m-1]).join(' · ')}</small></button>`).join('')||'<p>No hay años registrados.</p>';
 renderHistoryPeriods();
 $('historyBranches').innerHTML=table(['Sucursal','Registros','Días con información','Primera venta','Última venta'],BRANCHES.map(b=>{const row=history.branches.find(r=>r.branch===b.id);return[`<span class="branch-dot" style="background:${b.color}"></span>${e(b.name)}`,e(fmt(row?.rows??0)),e(fmt(row?.days??0)),e(row?.first?shortDate(row.first):'Sin registros'),e(row?.last?shortDate(row.last):'Sin registros')];}));
 $('sourcesTable').innerHTML=table(['Archivo / hoja','Incorporado el','Registros leídos','Conservados','Periodo de ventas'],history.sources.map(source=>[`${e(source.name)}<small class="cell-note">${e(source.sheet||source.encoding||'Archivo de ventas')}</small>`,e(source.importedAt?new Date(source.importedAt).toLocaleString('es-MX'):'Sin fecha de carga registrada'),e(fmt(source.rows)),e(fmt(source.accepted)),e(source.first?`${shortDate(source.first)} – ${shortDate(source.last)}`:'Sin registros incorporados')]),state.meta.demo?'La demostración usa registros ficticios; todavía no hay archivos incorporados.':'No hay archivos registrados.');
 const warnings=[...(state.lastImport?.warnings||[])];
 if(s.missingKgRows)warnings.push(`${fmt(s.missingKgRows)} registros sin peso real. No se convierten cajas ni combos a kilos fijos.`);
 if(s.missingAmountRows)warnings.push(`${fmt(s.missingAmountRows)} registros sin importe. El dato ausente no equivale a cero.`);
 const stats=state.lastImport?.stats;
 $('qualityList').innerHTML=(stats?`<div class="notice"><div class="notice-copy"><strong>Última importación</strong><p>${fmt(stats.accepted)} incorporados · ${fmt(stats.rejected)} rechazados · ${fmt(stats.excluded)} cancelados o movimientos excluidos · ${fmt(stats.duplicates)} duplicados identificados.</p></div></div>`:'')+(warnings.length?`<ul class="status-list">${warnings.map(w=>`<li>${e(w)}</li>`).join('')}</ul>`:'<p>Todos los registros conservados tienen fecha, kilos e importe válidos.</p>')+(state.lastImport?.issues?.length?`<details><summary>Ver observaciones de los registros (${fmt(state.lastImport.issues.length)})</summary>${table(['Fila','Campo','Observación'],state.lastImport.issues.slice(0,100).map(i=>[e(i.row),e(fieldNames[i.field]||i.field),e(i.reason)]))}</details>`:'');
 const localMode=location.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(location.hostname);
 $('loadLocalPath').disabled=!localMode||!!activeJob;$('localFilePath').disabled=!localMode;
 $('localPathHelp').textContent=localMode?'Escribe una ruta dentro de la carpeta Empresa_Codex, absoluta o relativa a esa carpeta. Solo se lee el archivo que indiques; no se modifica.':'La lectura por ruta requiere abrir Iniciar Granjita.cmd y entrar a http://127.0.0.1:4173. Desde este enlace utiliza Seleccionar archivos.';
}
function getHistory(){
 if(state.archive)return state.archive.history;
 if(historyRecords!==state.records||historySources!==state.sources){historyCache=summarizeHistory(state.records,state.sources);historyRecords=state.records;historySources=state.sources;}
 return historyCache;
}
async function renderHistoryPeriods(){
 const year=$('historyYear').value,branch=$('historyBranch').value;
 const sequence=++archiveCoverageSequence;let scoped;
 try{scoped=state.archive?(year==='all'&&branch==='all'?getHistory():await archiveClient.request('coverage',{year,branch})):(year==='all'&&branch==='all'?getHistory():summarizeHistory(state.records.filter(r=>(year==='all'||r.date.startsWith(year+'-'))&&(branch==='all'||r.branch===branch))));}catch(error){toast(error.message,true);return;}
 if(sequence!==archiveCoverageSequence)return;
 $('historyMonths').innerHTML=table(['Año / mes','Registros','Días con información','Primer día','Último día'],scoped.months.map(m=>[`${e(MONTHS[m.month-1])} ${m.year}`,e(fmt(m.rows)),e(fmt(m.days)),e(shortDate(m.first)),e(shortDate(m.last))]),'No hay registros para este año y sucursal.');
 $('historyYears').querySelectorAll('[data-history-year]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.historyYear===year)));
}
function requestConfirmation(message){return new Promise(resolve=>{const dialog=$('confirmDialog');$('confirmMessage').textContent=message;const done=value=>{dialog.close();$('confirmAccept').onclick=null;$('confirmCancel').onclick=null;dialog.oncancel=null;resolve(value);};$('confirmAccept').onclick=()=>done(true);$('confirmCancel').onclick=()=>done(false);dialog.oncancel=event=>{event.preventDefault();done(false);};dialog.showModal();});}
function archiveProgress(progress={}){
 const phases={inspect:'Revisando el formato',hash:'Identificando el archivo',import:'Guardando por bloques',read:'Leyendo por bloques',export:'Preparando el respaldo',restore:'Restaurando por bloques',rollback:'Cancelando y retirando la carga incompleta',commit:'Guardando el histórico activo'};
 if(progress.phase==='commit')$('cancelArchiveJob').disabled=true;
 $('archiveProgressTitle').textContent=phases[progress.phase]||'Procesando antecedentes en esta computadora';
 const file=progress.name?`${progress.fileIndex||1}/${progress.fileCount||1} · ${progress.name}`:'';
 $('archiveProgressText').textContent=[file,finite(progress.rows)?`${fmt(progress.rows)} renglones procesados`:null].filter(Boolean).join(' · ');
 if(finite(progress.loaded)&&finite(progress.total)&&progress.total>0)$('archiveProgress').value=Math.min(100,progress.loaded/progress.total*100);else $('archiveProgress').removeAttribute('value');
}
async function runArchiveOperation(command,payload={}){
 if(activeJob)throw new Error('Espera a que termine la operación actual o cancélala antes de iniciar otra.');
 const controller=new AbortController();activeJob={controller,command};
 $('archiveProgressPanel').hidden=false;$('cancelArchiveJob').disabled=false;archiveProgress();
 ['headerImport','noticeImport','dropzone','loadLocalPath'].forEach(id=>$(id).disabled=true);
 try{return await archiveClient.request(command,payload,{signal:controller.signal,onProgress:archiveProgress});}
 finally{activeJob=null;$('archiveProgressPanel').hidden=true;['headerImport','noticeImport','dropzone'].forEach(id=>$(id).disabled=false);if(state&&currentView()==='antecedentes')renderData();}
}
async function applyArchive(metadata,{calendar=state?.calendar||[],savedFilters={}}={}){
 state={version:1,records:[],calendar,sources:metadata.sources,archive:metadata,meta:{demo:false,archived:true,importedAt:metadata.importedAt},lastImport:metadata.lastImport};
 analysis=null;archiveQueryKey='';archiveQueryError='';historyCache=null;
 restoreFilters(savedFilters);updateDatasetChrome();location.hash='antecedentes';refresh();
 try{await saveState({...state,filters:filters()});$('saveStatus').textContent='Histórico guardado por bloques en este navegador';}catch(error){$('saveStatus').textContent='Histórico guardado; no se pudieron guardar las preferencias';toast('Las ventas quedaron guardadas por bloques. No se pudieron guardar las preferencias de esta pantalla.',true);}
}
async function exportArchive(){
 try{const blob=await runArchiveOperation('export',{calendar:state.calendar,filters:filters()});downloadBlob(blob,'granjita_respaldo_completo.jsonl');toast('Respaldo completo preparado. Conserva el archivo descargado.');}catch(error){toast(error.name==='AbortError'?'Preparación del respaldo cancelada.':error.message,true);}
}
function downloadBlob(blob,name){const link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(link.href),10000);}
async function selectFiles(fileList){
 if(!fileList?.length)return;
 if(!state){toast('Espera a que termine de recuperarse la información guardada y vuelve a seleccionar el archivo.',true);return;}
 try{
  location.hash='antecedentes';
  const files=Array.from(fileList),allCSV=files.every(file=>/\.(?:csv|tsv|txt)$/i.test(file.name));
  if(state.archive&&!allCSV)throw new Error('Para agregar Excel a este histórico, guárdalo como CSV. Selecciona juntos los CSV que quieras incorporar.');
  if(!allCSV&&files.some(file=>/\.(?:csv|tsv)$/i.test(file.name)&&file.size>64*1048576))throw new Error('Selecciona los CSV grandes en una carga aparte de los archivos de Excel.');
  toast('Revisando los archivos en esta computadora…');
  const parsed=allCSV?await runArchiveOperation('inspect',{files}):await readFiles(files);
  const hasNotesHeader = headers => headers.some(header=>/^folio_nota_de_venta$/i.test(header));
  if(allCSV?parsed.files.some(file=>hasNotesHeader(file.headers)):hasNotesHeader(parsed.headers))throw new Error('Abre Antecedentes → Notas de venta para incorporar ese archivo por separado.');
  if(!parsed.rows.length)throw new Error('Los archivos no contienen renglones de datos.');
  if(allCSV){parsed.kind='archive';parsed.selectedFiles=files;parsed.inspections=parsed.files;parsed.sources=parsed.files;}
  pendingImport=parsed;const mapping=inferMapping(parsed.headers);$('importMode').value=state.meta.demo?'replace':'append';
  $('importSummary').textContent=allCSV?`${files.length} archivo(s) · ${fmt(files.reduce((n,file)=>n+file.size,0)/1048576)} MB. La vista previa muestra una muestra; el archivo completo se leerá y guardará por bloques.`:`${parsed.sources.length} archivo(s) · ${fmt(parsed.rows.length)} renglones. Revisa las columnas antes de incorporar la información.`;
  $('mappingGrid').innerHTML=Object.entries(fieldNames).map(([key,label])=>`<div class="form-field"><label for="map-${key}">${e(label)}${['date','branch'].includes(key)?' *':''}</label><select id="map-${key}" data-mapping="${key}"><option value="">No disponible</option>${parsed.headers.map(h=>`<option value="${e(h)}" ${mapping[key]===h?'selected':''}>${e(h)}</option>`).join('')}</select></div>`).join('');
  if(allCSV)$('mappingGrid').insertAdjacentHTML('afterbegin',files.map((file,index)=>`<div class="form-field"><label for="source-branch-${index}">Sucursal de ${e(file.name)}</label><select id="source-branch-${index}" data-source-branch="${index}"><option value="">Detectar desde la columna seleccionada</option>${BRANCHES.map(b=>`<option value="${b.id}">${e(b.name)} · confirmada para todo el archivo</option>`).join('')}</select></div>`).join(''));
  $('quantityIsKg').checked=!!mapping.quantityIsKg;
  $('importWarnings').hidden=!parsed.warnings.length;$('importWarnings').textContent=parsed.warnings.join(' ');
  $('importResult').innerHTML='';$('importPreview').innerHTML=table(['Fecha','Sucursal','Código / producto','Cantidad / peso','Importe'],parsed.rows.slice(0,3).map(row=>[e(row[mapping.date]),e(row[mapping.branch]),e(row[mapping.product]||row[mapping.code]),e(row[mapping.kg]??row[mapping.quantity]),e(row[mapping.amount])]));
  $('importDialog').showModal();
 }catch(error){toast(error.name==='AbortError'?'Lectura cancelada. El histórico anterior se conservó.':error.name==='NotReadableError'?'El navegador no pudo leer el archivo seleccionado. Vuelve a seleccionarlo y revisa que esté disponible en esta computadora.':error.message||'No se pudo leer el archivo.',true);}finally{$('salesFiles').value='';}
}
function importMapping(){const mapping={quantityIsKg:$('quantityIsKg').checked};document.querySelectorAll('[data-mapping]').forEach(el=>mapping[el.dataset.mapping]=el.value||null);return mapping;}
function selectedBranchesByFile(){
 return Object.fromEntries(Array.from(document.querySelectorAll('[data-source-branch]')).filter(el=>el.value).map(el=>[el.dataset.sourceBranch,el.value]));
}
function normalizePending(){
 if(!pendingImport)throw new Error('Selecciona un archivo primero.');const mapping=importMapping();
 const overrides=selectedBranchesByFile();
 if(!mapping.date||(!mapping.branch&&Object.keys(overrides).length!==pendingImport.selectedFiles?.length))throw new Error('Selecciona la fecha y la columna de sucursal o confirma la sucursal de cada archivo.');
 if(!mapping.product&&!mapping.code)throw new Error('Selecciona el producto o su código.');
 if(!mapping.kg&&!mapping.quantity&&!mapping.amount)throw new Error('Selecciona una columna de kilos, cantidad con su unidad, o importe.');
 if(pendingImport.kind==='archive'){
  const parts=pendingImport.selectedFiles.map((file,index)=>normalizeRows(pendingImport.rows.filter(r=>r.__sourceIndex===index),mapping,{sourceId:'muestra-'+index,branchOverride:overrides[index],quantityIsKg:mapping.quantityIsKg}));
  const stats={accepted:0,rejected:0,excluded:0,duplicates:0};
  for(const part of parts)for(const key of Object.keys(stats))stats[key]+=part.stats[key];
  return {stats,records:parts.flatMap(p=>p.records),issues:parts.flatMap(p=>p.issues),warnings:['Resultados de la muestra. Los totales se calculan al guardar el archivo completo.',...pendingImport.warnings]};
 }
 const known=new Set(state.sources.map(s=>s.signature));const append=$('importMode').value==='append'&&!state.meta.demo;
 const kept=pendingImport.sources.filter(s=>!append||!known.has(s.signature));const signatures=new Set(kept.map(s=>s.signature));
 const rows=pendingImport.rows.filter(r=>signatures.has(r.__sourceId));
 const result=normalizeRows(rows,mapping,{sourceId:'import-'+Date.now(),quantityIsKg:mapping.quantityIsKg});
 result.sources=kept;result.warnings=[...pendingImport.warnings];if(kept.length<pendingImport.sources.length)result.warnings.push(`${pendingImport.sources.length-kept.length} archivo(s) ya importados se omitieron.`);
 return result;
}
function showImportResult(result){
 const s=result.stats;
 $('importResult').innerHTML=`<div class="notice ${s.accepted?'success':'warning'}"><div class="notice-copy"><strong>${fmt(s.accepted)} registros utilizables</strong><p>${fmt(s.rejected)} rechazados · ${fmt(s.excluded)} excluidos · ${fmt(s.duplicates)} duplicados identificados.</p>${result.warnings.length?`<p>${e(result.warnings.join(' '))}</p>`:''}</div></div>`+(result.issues.length?`<details ${!s.accepted?'open':''}><summary>Revisar observaciones</summary>${table(['Fila','Campo','Motivo'],result.issues.slice(0,30).map(i=>[e(i.row),e(fieldNames[i.field]||i.field),e(i.reason)]))}</details>`:'');
 $('importPreview').innerHTML=table(['Fecha','Sucursal','Producto','Kilos','Importe','Presentación'],result.records.slice(0,5).map(r=>[e(shortDate(r.date)),e(branchName(r.branch)),e(r.product),e(fmt(r.kg)),e(money(r.amount)),e(r.unit)]));
}
async function commitImport(){
 $('commitImport').disabled=true;
 try{
  const result=normalizePending();showImportResult(result);
  if(pendingImport.kind==='archive'){
   const replace=$('importMode').value==='replace'||state.meta.demo;
   if(replace&&!state.meta.demo&&!await requestConfirmation('Se cambiará el histórico activo de este navegador. Puedes descargar un respaldo antes de continuar.'))return;
   const before=state.archive?.id,calendar=state.meta.demo?[]:state.calendar;
   const payload={files:pendingImport.selectedFiles,inspections:pendingImport.inspections,mapping:importMapping(),branchOverrides:selectedBranchesByFile(),mode:replace?'replace':'append',calendar};
   if(!replace&&!state.archive)payload.legacy={records:state.records,sources:state.sources};
   $('importDialog').close();
   const metadata=await runArchiveOperation('import',payload);
   pendingImport=null;
   if(metadata.id===before){toast('Los archivos ya estaban incorporados.');return;}
   await applyArchive(metadata,{calendar});
   toast(`${fmt(metadata.history.summary.rows)} registros en el histórico guardado.`);
   return;
  }
  if(!result.records.length)throw new Error(result.sources.length?'No hay registros utilizables. Revisa las columnas y observaciones.':'Los archivos ya están cargados. No se agregó una copia.');
  const replace=$('importMode').value==='replace'||state.meta.demo;
  if(replace&&!state.meta.demo&&!await requestConfirmation('Se reemplazarán las ventas cargadas en este navegador. Conserva tus archivos o descarga un respaldo antes de continuar.'))return;
  const merged=mergeRecords(replace?[]:state.records,result.records);
  if(merged.records.length>750000)throw new Error('Esta primera versión admite hasta 750,000 renglones en el conjunto activo. Selecciona un periodo menor; tu información anterior se conservó.');
  const importedAt=new Date().toISOString(),sourceCounts=new Map();
  merged.records.forEach(r=>sourceCounts.set(r.sourceId,(sourceCounts.get(r.sourceId)||0)+1));
  const sourceRows=result.sources.map(s=>({...s,accepted:sourceCounts.get(s.signature)||0,importedAt})).filter(s=>s.accepted>0);
  const warning=[...result.warnings];if(merged.duplicates)warning.push(`${merged.duplicates} registros con identidad repetida se omitieron.`);if(merged.conflicts)warning.push(`${merged.conflicts} registros en conflicto conservaron la versión existente; revisa la observación.`);
  const incorporated=merged.records.length-(replace?0:state.records.length);
  const candidate={version:1,records:merged.records,calendar:state.meta.demo?[]:state.calendar,sources:replace?sourceRows:[...state.sources,...sourceRows],meta:{demo:false,importedAt},lastImport:{stats:{...result.stats,accepted:incorporated,duplicates:result.stats.duplicates+(merged.duplicates||0)},issues:[...result.issues,...(merged.issues||[])].slice(0,500),warnings:warning}};
  $('saveStatus').textContent='Guardando antecedentes…';
  try{await saveState(candidate);}catch(error){$('saveStatus').textContent='No se guardó la carga; se conserva el histórico anterior';throw error;}
  state=candidate;
  $('planningStart').value='';restoreFilters({});updateDatasetChrome();$('importDialog').close();pendingImport=null;analysis=null;location.hash='antecedentes';refresh();$('saveStatus').textContent='Antecedentes guardados en este navegador';toast(`${fmt(incorporated)} registros incorporados y guardados en Antecedentes.`);
 }catch(error){toast(error.name==='AbortError'?'Carga cancelada. Se conserva el histórico anterior.':error.message||'No se pudo incorporar la información.',true);}finally{$('commitImport').disabled=false;}
}
function downloadText(text,name,type='application/json'){const blob=new Blob([text],{type});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);}
function exportedRecords(){const records=currentView()==='antecedentes'?state.records:analysis.records;return records.map(r=>({fecha:r.date,sucursal:branchName(r.branch),codigo:r.code,producto:r.product,kilos:r.kg??'',cantidad:r.quantity??'',um:r.measureUnit??'',importe:r.amount??'',presentacion:r.unit,folio:r.ticket??''}));}

['headerImport','noticeImport','dropzone'].forEach(id=>$(id).addEventListener('click',()=>$('salesFiles').click()));
$('salesFiles').addEventListener('change',event=>selectFiles(event.target.files));
$('cancelArchiveJob').addEventListener('click',()=>{if(!activeJob)return;$('cancelArchiveJob').disabled=true;$('archiveProgressTitle').textContent='Cancelando…';activeJob.controller.abort();});
$('historyFilters').addEventListener('submit',event=>event.preventDefault());
['historyYear','historyBranch'].forEach(id=>$(id).addEventListener('change',renderHistoryPeriods));
$('historyYears').addEventListener('click',event=>{const button=event.target.closest('[data-history-year]');if(button){$('historyYear').value=button.dataset.historyYear;renderHistoryPeriods();}});
$('localPathForm').addEventListener('submit',async event=>{
 event.preventDefault();const filePath=$('localFilePath').value.trim(),status=$('localPathResult');if(!filePath){status.textContent='Escribe la ruta del archivo.';return;}
 $('loadLocalPath').disabled=true;status.textContent='Leyendo el archivo local…';
 try{
  const response=await fetch('/api/local-file',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({path:filePath})});
  if(!response.ok){let message='La lectura por ruta no está disponible aquí. Utiliza Seleccionar archivos o abre Iniciar Granjita.cmd.';try{message=(await response.json()).error||message;}catch{}throw new Error(message);}
  const name=decodeURIComponent(response.headers.get('X-Granjita-Filename')||'ventas.csv');
  const file=new File([await response.blob()],name,{type:response.headers.get('Content-Type')||'application/octet-stream'});
  status.textContent='Archivo leído. Revisa las columnas antes de incorporarlo.';await selectFiles([file]);
 }catch(error){status.textContent=error.message||'No se pudo leer el archivo.';toast(status.textContent,true);}finally{$('loadLocalPath').disabled=false;}
});
$('closeImport').addEventListener('click',()=>$('importDialog').close());
$('previewImport').addEventListener('click',()=>{try{showImportResult(normalizePending());}catch(error){toast(error.message,true);}});
$('commitImport').addEventListener('click',commitImport);
$('globalFilters').addEventListener('submit',event=>event.preventDefault());
['branchFilter','fromFilter','toFilter','productFilter','metricFilter','planningStart'].forEach(id=>$(id).addEventListener('change',()=>{productPage=0;refresh();persist();}));
$('resetFilters').addEventListener('click',()=>{restoreFilters({});$('planningStart').value='';refresh();persist();});
$('productSearch').addEventListener('input',()=>{productPage=0;renderProducts();});$('productSort').addEventListener('change',()=>{productPage=0;renderProducts();});
$('productTable').addEventListener('click',event=>{const button=event.target.closest('[data-product-page]');if(button){productPage+=Number(button.dataset.productPage);renderProducts();}});
$('exportProducts').addEventListener('click',()=>downloadCSV(productRows().map(p=>({codigo:p.code,producto:p.product,kilos:p.kg??'',importe:p.amount??'',presentaciones:p.units.join(' / '),renglones:p.rows})),'granjita_productos.csv'));
$('exportRecords').addEventListener('click',()=>{if(state.archive){void exportArchive();return;}downloadCSV(exportedRecords(),'granjita_ventas_filtradas.csv');});
$('downloadTemplate').addEventListener('click',()=>downloadCSV(csvTemplate(),'plantilla_ventas_granjita.csv'));
$('printReport').addEventListener('click',()=>{
 const view=currentView();
 if(orderViews.includes(view))operationsView.print();
 else if(view==='cedis')void cedisView.print();
 else window.print();
});
window.addEventListener('hashchange',()=>{refresh(false);window.scrollTo({top:0,behavior:'instant'});});
$('calendarForm').addEventListener('submit',async event=>{
 event.preventDefault();const start=$('eventStart').value,end=$('eventEnd').value;if(!parseDate(start)||!parseDate(end)){toast('Selecciona fechas válidas entre 1900 y 2199.',true);return;}if(start>end){toast('La fecha final debe ser igual o posterior a la inicial.',true);return;}
 const title=$('eventTitle').value.trim();if(!title)return;
 const candidate={...state,calendar:[...state.calendar,{id:crypto.randomUUID(),branch:$('eventBranch').value,start,end,type:$('eventType').value,title,note:$('eventNote').value.trim()}]};
 try{await saveState({...candidate,filters:filters()});state=candidate;$('calendarForm').reset();refresh();$('saveStatus').textContent='Guardado en este navegador';toast('Fecha agregada al calendario.');}catch(error){toast(error.message,true);}
});
$('calendarList').addEventListener('click',async event=>{const button=event.target.closest('[data-remove-event]');if(!button)return;const candidate={...state,calendar:state.calendar.filter(c=>c.id!==button.dataset.removeEvent)};try{await saveState({...candidate,filters:filters()});state=candidate;refresh();$('saveStatus').textContent='Guardado en este navegador';toast('Fecha retirada del calendario.');}catch(error){toast(error.message,true);}});
$('restoreDemo').addEventListener('click',async()=>{if(!state.meta.demo&&!await requestConfirmation('Volverás a la demostración y se retirarán las ventas y fechas cargadas de esta vista. Descarga antes un respaldo si quieres conservar este conjunto.'))return;const demo=generateDemo(),candidate={...demo,version:1,sources:[],lastImport:null};try{await saveState(candidate);if(state.archive)await archiveClient.request('clear');state=candidate;$('planningStart').value='';restoreFilters({});updateDatasetChrome();analysis=null;refresh();$('saveStatus').textContent='Demostración guardada en este navegador';toast('Demostración lista para explorar.');}catch(error){toast(error.message,true);}});
document.addEventListener('click',async event=>{
 if(event.target.closest('#backupState')){if(state.archive)await exportArchive();else downloadText(JSON.stringify({...state,version:1,filters:filters()},null,2),'granjita_respaldo.json');return;}
 if(event.target.closest('#restoreState')){
  const input=document.createElement('input');input.type='file';input.accept='.json,.jsonl';input.onchange=async()=>{const file=input.files?.[0];if(!file)return;try{
   if(/\.jsonl$/i.test(file.name)){
    if(!await requestConfirmation('Se restaurará este respaldo como histórico activo.'))return;
    const metadata=await runArchiveOperation('restore',{file});
    await applyArchive(metadata,{calendar:metadata.calendar,savedFilters:metadata.filters});
    toast('Respaldo restaurado y guardado.');return;
   }
   if(file.size>256*1024*1024)throw new Error('El respaldo supera el límite de 256 MB.');const restored=validateBackup(JSON.parse(await file.text()));
   if(!await requestConfirmation('Se restaurarán las ventas y el calendario del respaldo seleccionado, reemplazando el conjunto activo.'))return;
   await saveState(restored);if(state.archive)await archiveClient.request('clear');state=restored;restoreFilters(restored.filters);updateDatasetChrome();analysis=null;refresh();$('saveStatus').textContent='Respaldo guardado en este navegador';toast('Respaldo restaurado y guardado.');
  }catch(error){toast(error.message||'No se pudo restaurar el respaldo.',true);}};input.click();
 }
});

async function start(){
 try{
  const saved=await loadState();
  let archived;
  try{archived=await archiveClient.request('active');}catch(error){if(saved?.archive)throw error;}
  if(archived){
   const same=saved?.archive?.id===archived.id;
   state={version:1,records:[],calendar:(same?saved.calendar:archived.calendar)||[],sources:archived.sources,archive:archived,meta:{demo:false,archived:true,importedAt:archived.importedAt},lastImport:archived.lastImport};
   restoreFilters((same?saved.filters:archived.filters)||{});
  }else if(saved?.version===1&&!saved.archive&&Array.isArray(saved.records)&&Array.isArray(saved.calendar)&&Array.isArray(saved.sources)){state=saved;restoreFilters(saved.filters);}else{const demo=generateDemo();state={...demo,version:1,sources:[],lastImport:null};restoreFilters({});}
  updateDatasetChrome();refresh();$('saveStatus').textContent=state.meta.demo?'Demostración sintética · sin datos reales':'Información recuperada de este navegador';document.documentElement.dataset.ready='true';
 }
 catch(error){console.error(error);$('saveStatus').textContent='No se pudo recuperar la información guardada';$('datasetNotice').hidden=false;$('datasetNotice').className='notice warning';$('datasetNotice').innerHTML='<div class="notice-copy"><strong>No pudimos abrir la información guardada</strong><p>Conserva tus archivos y recarga la página. Si el problema continúa, usa otro navegador o contacta al responsable del sistema.</p></div>';toast(error.message||'No se pudo iniciar la herramienta.',true);}
}
start();
