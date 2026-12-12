import {createArchiveClient} from './archive-client.mjs?v=abasto-3';
import {renderBars,renderHeatmap} from './charts.mjs?v=pareto';
import {comparableHourDates} from './operations.mjs?v=abasto-3';

const number = new Intl.NumberFormat('es-MX');
const hourLabel = hour => String(hour).padStart(2, '0') + ':00';

/** Aggregate every saved day that matches the filters, without sampling rows. */
export function notesHours(sources, branch, period) {
  const hours = Array(24).fill(0);
  const weekdays = Array.from({length:7}, () => Array(24).fill(0));
  const dates = new Set();
  let rows = 0;
  let missing = 0;
  for (const source of sources) {
    for (const day of source.coverage.days) {
      if (branch !== 'all' && day.branch !== branch) continue;
      if (period !== 'all' && !day.date.startsWith(period)) continue;
      dates.add(day.date);
      rows += day.rows;
      missing += day.missingHourRows;
      const weekday = (new Date(day.date+'T00:00:00Z').getUTCDay()+6)%7;
      day.hours.forEach((count, hour) => {
        hours[hour] += count;
        weekdays[weekday][hour] += count;
      });
    }
  }
  return {hours, weekdays, rows, missing, days: dates.size};
}

export function bindNotesView({getCalendar = () => []} = {}) {
  const get = id => document.getElementById(id);
  const client = createArchiveClient({notes:true});
  const picker = get('notesFiles');
  const status = get('notesStatus');
  const progress = get('notesProgress');
  const submit = get('notesCommit');
  let active = null;
  let selected = null;
  let controller = null;
  let loading = null;
  let initialized = false;
  let productQuery = null;

  async function profile({branch,date,calendar=getCalendar(),period='all',codes=[],signal}) {
    await load();
    const dates = comparableHourDates(active?.sources ?? [],calendar,branch,date,period);
    if (!dates.length) return {dates:[],rows:Array(24).fill(0),products:[]};
    return client.request('order-hours',{branch,dates,codes,archiveId:active.id},{signal});
  }

  function resetProduct() {
    productQuery?.abort();
    productQuery = null;
    get('notesProductChart').replaceChildren();
    get('notesProductStatus').textContent = '';
  }

  function render() {
    const sources = active?.sources || [];
    const result = notesHours(sources, get('notesBranch').value, get('notesPeriod').value);
    const branch = get('notesBranch').value;
    const catalog = new Map(sources.flatMap(source=>source.coverage.products)
      .filter(item=>branch==='all'||item.branch===branch).map(item=>[item.code,item.product]));
    get('notesCatalog').replaceChildren(...[...catalog].map(([code,name])=>new Option(name,code)));
    get('notesCoverage').textContent = active
      ? `${number.format(result.rows)} renglones en ${number.format(result.days)} fechas · ${number.format(result.missing)} sin hora válida. Histórico completo: ${number.format(active.history.summary.rows)} renglones en ${sources.length} archivo(s).`
      : 'Carga el CSV de notas de venta para ver las horas registradas.';
    get('notesHourlyDetail').hidden = !result.rows;
    get('notesPeak').textContent = '';
    if (!result.rows) return;
    const peak = Math.max(...result.hours);
    if (peak) get('notesPeak').textContent = `Mayor cantidad de renglones a las ${hourLabel(result.hours.indexOf(peak))} (${number.format(peak)}).`;
    const hourGrid = get('notesHours');
    hourGrid.replaceChildren(...result.hours.map((count,hour)=>{
      const cell=document.createElement('span');
      cell.className=count?'history-hour present':'history-hour';
      const label=document.createElement('strong');
      label.textContent=hourLabel(hour);
      const amount=document.createElement('small');
      amount.textContent=count?number.format(count):'Sin registros';
      cell.append(label,amount);
      return cell;
    }));
    const coveredHours=result.hours.filter(count=>count>0).length;
    get('notesHoursNote').textContent=`${coveredHours} de 24 franjas con registros · ${number.format(result.missing)} renglones sin hora válida.`;
    const chartOptions={unit:'renglones',format:value=>number.format(value)};
    renderBars(get('notesChart'), result.hours.map((value,hour)=>({label:hourLabel(hour),value:value||null,color:'#5798d2'})), {...chartOptions,maxItems:24});
    const cells=result.weekdays.flatMap((hours,day)=>hours.map((value,hour)=>({day,hour,value:value||null})));
    renderHeatmap(get('notesHeatmap'),cells,chartOptions);
  }

  function setActive(value) {
    resetProduct();
    active = value;
    const period = get('notesPeriod');
    const selectedPeriod = period.value;
    period.replaceChildren(new Option('Todo el histórico', 'all'));
    for (const year of active?.history.years || []) period.append(new Option(String(year.year), String(year.year)));
    for (const month of active?.history.months || []) period.append(new Option(month.period, month.period));
    if (Array.from(period.options).some(option => option.value === selectedPeriod)) period.value = selectedPeriod;
    render();
  }

  const load = () => {
    if(initialized || loading) return loading;
    loading = client.request('active').then(value => {setActive(value);initialized=true;}).catch(error => {status.textContent=error.message;}).finally(()=>{loading=null;});
    return loading;
  };

  async function run(command, payload) {
    controller = new AbortController();
    picker.disabled = true;
    submit.disabled = true;
    get('notesCancel').hidden = false;
    get('notesCancel').disabled = false;
    progress.hidden = false;
    progress.removeAttribute('value');
    try {
      return await client.request(command, payload, {signal:controller.signal,onProgress:update=>{
        const phases={inspect:'Revisando el formato',hash:'Identificando el archivo',import:'Guardando notas por bloques',commit:'Activando las notas guardadas'};
        status.textContent = [phases[update.phase] || 'Procesando', update.name, `${number.format(update.rows || 0)} renglones`].filter(Boolean).join(' · ');
        if(update.total>0) progress.value = Math.min(100, update.loaded / update.total * 100);
        if(update.phase==='commit')get('notesCancel').disabled=true;
      }});
    } finally {
      controller=null;
      picker.disabled=false;
      submit.disabled=!selected;
      progress.hidden=true;
      get('notesCancel').hidden=true;
    }
  }
  get('notesCancel').addEventListener('click',()=>{get('notesCancel').disabled=true;controller?.abort();});
  picker.addEventListener('change', async () => {
    const files = Array.from(picker.files);
    selected = null;
    submit.disabled = true;
    try {
      if (!files.length) return;
      await load();
      if (!initialized) throw new Error('No se pudo abrir el histórico de notas.');
      const inspection = await run('inspect', {files});
      const expected = ['hora','almacen','folio_nota_de_venta','fecha_sin_hora','producto','descripcion','cantidad','um','importe','cancelada'];
      if(inspection.files.some(file => !expected.every(column=>file.headers.includes(column)))) {
        throw new Error('Este apartado necesita el CSV de notas de venta con su hora, sucursal y folio. Selecciona el exporte de notas de venta.');
      }
      selected = {files, inspections:inspection.files};
      status.textContent = `${files.map(file=>file.name).join(', ')}. Se usará la columna hora y se excluirán las notas canceladas.`;
      submit.disabled=false;
    } catch(error) {
      status.textContent=error.name==='AbortError'?'Revisión cancelada.':error.message;
    } finally {picker.value='';}
  });
  submit.addEventListener('click', async () => {
    if (!selected || controller) return;
    try {
      const previous = active?.id;
      const value = await run('import', {...selected,mode:'append'});
      selected=null;
      submit.disabled=true;
      setActive(value);
      status.textContent = previous===value.id
        ? 'Estos archivos ya estaban incorporados.'
        : `Se guardaron ${number.format(value.lastImport.stats.accepted)} renglones de notas. ${number.format(value.lastImport.stats.excluded)} excluidos y ${number.format(value.lastImport.stats.rejected)} rechazados.`;
    } catch(error) {
      status.textContent=error.name==='AbortError'?'Carga cancelada.':error.message;
    }
  });
  for (const id of ['notesBranch','notesPeriod']) get(id).addEventListener('change',()=>{resetProduct();render();});
  get('notesProduct').addEventListener('input',resetProduct);
  get('notesProductForm').addEventListener('submit',async event=>{
    event.preventDefault();
    resetProduct();
    const info = get('notesProductStatus');
    const branch = get('notesBranch').value;
    const code = get('notesProduct').value.trim();
    if (branch === 'all' || !code) {info.textContent='Selecciona una sucursal y un código de producto.'; return;}
    const job = new AbortController();
    productQuery = job;
    info.textContent='Consultando Notas de venta…';
    try {
      const result=await profile({branch,period:get('notesPeriod').value,codes:[code],signal:job.signal});
      if (productQuery!==job) return;
      const item = result.products[0];
      if (!item) {info.textContent='El producto no tiene horas registradas en las fechas consultadas.'; return;}
      info.textContent=`${item.name} · ${result.dates.length} fechas, del ${result.dates.at(-1)} al ${result.dates[0]}.`;
      renderBars(get('notesProductChart'),item.rows.map((rows,hour)=>({label:hourLabel(hour),value:rows||null,
        detail:item.measured[hour]?`${number.format(item.kg[hour])} kg registrados`:undefined})),{unit:'renglones',maxItems:24,format:number.format});
    } catch(error) {
      if (productQuery===job && error.name!=='AbortError') info.textContent=error.message;
    } finally {
      if (productQuery===job) productQuery=null;
    }
  });
  return {load, async sources() {
    await load();
    return active?.sources ?? [];
  },profile,version:()=>active?.id};
}
