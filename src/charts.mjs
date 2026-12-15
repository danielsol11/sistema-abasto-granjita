const NS = 'http://www.w3.org/2000/svg';
const FALLBACK_COLORS = ['#70A8E2', '#4EAA66', '#BD414C', '#C7A45B', '#9C8ED4'];
const DAYS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
let sequence = 0;

function targetOf(element) {
  const target = typeof element === 'string' ? document.querySelector(element) : element;
  if (!target || typeof target.replaceChildren !== 'function') throw new TypeError('El contenedor de la gráfica no existe.');
  return target;
}
function node(tag, attrs = {}, text) {
  const el = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) if (value !== undefined && value !== null) el.setAttribute(key, String(value));
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}
function html(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}
function colorOf(value, fallback = FALLBACK_COLORS[0]) {
  return typeof value === 'string' && /^(#[0-9a-f]{3,8}|[a-z]{3,20}|rgba?\([\d\s.,%]+\))$/i.test(value) ? value : fallback;
}
function finite(value) { return typeof value === 'number' && Number.isFinite(value); }
function formatNumber(value, custom) {
  if (!finite(value)) return 'Sin dato';
  if (typeof custom === 'function') { try { return String(custom(value)); } catch {} }
  return new Intl.NumberFormat('es-MX', { maximumFractionDigits: 2 }).format(value);
}
function formatValue(value, options = {}) {
  const label = formatNumber(value, options.format);
  return finite(value) && options.unit ? `${label} ${options.unit}` : label;
}
function shortNumber(value) {
  if (Math.abs(value) >= 1000000) return `${new Intl.NumberFormat('es-MX', { maximumFractionDigits: 1 }).format(value / 1000000)} M`;
  if (Math.abs(value) >= 10000) return `${new Intl.NumberFormat('es-MX', { maximumFractionDigits: 0 }).format(value / 1000)} mil`;
  return new Intl.NumberFormat('es-MX', { maximumFractionDigits: Math.abs(value) < 10 ? 1 : 0 }).format(value);
}
function truncate(value, length = 28) {
  const label = String(value ?? 'Sin nombre');
  return label.length > length ? `${label.slice(0, length - 1)}…` : label;
}
function chartFigure(title, description, width, height, className) {
  const figure = html('figure', 'chart-frame');
  const id = `granjita-chart-${++sequence}`;
  const svg = node('svg', { viewBox: `0 0 ${width} ${height}`, class: `chart-svg ${className}`, role: 'group', 'aria-labelledby': `${id}-title ${id}-desc` });
  svg.append(node('title', { id: `${id}-title` }, title), node('desc', { id: `${id}-desc` }, description));
  figure.append(svg);
  return { figure, svg };
}
function accessibleTable(headers, rows) {
  const table = html('table', 'sr-only');
  const head = html('thead');
  const headerRow = html('tr');
  headers.forEach((value) => { const th = html('th', '', value); th.scope = 'col'; headerRow.append(th); });
  head.append(headerRow);
  const body = html('tbody');
  rows.forEach((values) => { const row = html('tr'); values.forEach((value) => row.append(html('td', '', value))); body.append(row); });
  table.append(head, body);
  return table;
}
function empty(target, message = 'No hay registros para los filtros seleccionados.') {
  const box = html('div', 'chart-empty');
  box.append(html('strong', '', 'Sin datos para esta vista'), html('p', '', message));
  target.replaceChildren(box);
  return box;
}
function ticksFor(min, max, count = 5) {
  if (!finite(min) || !finite(max)) return [0, 1];
  if (min === max) { if (max === 0) max = 1; else { min = Math.min(0, min); max *= 1.1; } }
  const raw = (max - min) / Math.max(1, count);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const normalized = raw / magnitude;
  const step = (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10) * magnitude;
  const low = Math.floor(min / step) * step;
  const high = Math.ceil(max / step) * step;
  const result = [];
  for (let value = low, index = 0; value <= high + step * .01 && index < 20; value += step, index++) result.push(Math.abs(value) < step * 1e-8 ? 0 : Number(value.toPrecision(12)));
  return result;
}
function addTooltip(shape, text) { shape.append(node('title', {}, text)); return shape; }

function interactiveMarks(figure) {
  const tooltip=html('div','chart-tooltip');
  tooltip.setAttribute('role','tooltip');
  tooltip.hidden=true;
  figure.append(tooltip);
  const marks=[];
  const details=new WeakMap();
  let current=null;
  let pinned=false;
  let keyboard=false;
  const markOf=target=>target?.closest?.('[data-chart-mark]');

  function position(mark,event) {
    const rect=mark.getBoundingClientRect();
    const left=event?.clientX ?? (rect.left+rect.right)/2;
    const top=event?.clientY ?? (rect.top+rect.bottom)/2;
    const x=Math.max(8,Math.min(left+14,window.innerWidth-tooltip.offsetWidth-8));
    const y=top+14+tooltip.offsetHeight<=window.innerHeight-8?top+14:Math.max(8,top-tooltip.offsetHeight-12);
    tooltip.style.left=x+'px';
    tooltip.style.top=y+'px';
  }

  function hide() {
    current?.removeAttribute('data-chart-active');
    current=null;
    pinned=false;
    keyboard=false;
    tooltip.hidden=true;
  }

  function show(mark,event,focused=false) {
    if (!details.has(mark)) return;
    if (current!==mark) {
      current?.removeAttribute('data-chart-active');
      current=mark;
      const [title,...lines]=details.get(mark);
      tooltip.replaceChildren(html('strong','',title),...lines.map(line=>html('span','',line)));
      mark.setAttribute('data-chart-active','');
    }
    keyboard=focused;
    tooltip.hidden=false;
    position(mark,event);
  }

  figure.addEventListener('pointerover',event=>{if(!pinned&&!keyboard)show(markOf(event.target),event);});
  figure.addEventListener('pointermove',event=>{if(!pinned&&!keyboard&&current&&markOf(event.target)===current)position(current,event);});
  figure.addEventListener('pointerout',event=>{if(!pinned&&!keyboard&&markOf(event.target)===current&&markOf(event.relatedTarget)!==current)hide();});
  figure.addEventListener('focusin',event=>{pinned=false;show(markOf(event.target),null,true);});
  figure.addEventListener('focusout',event=>{if(markOf(event.target)===current)hide();});
  figure.addEventListener('click',event=>{
    const mark=markOf(event.target);
    if(!mark)return;
    if(pinned&&current===mark){hide();return;}
    show(mark,event);
    pinned=true;
  });
  figure.addEventListener('keydown',event=>{
    if(event.key==='Escape'){hide();return;}
    const offset={ArrowLeft:-1,ArrowRight:1,ArrowUp:-1,ArrowDown:1}[event.key];
    const index=marks.indexOf(markOf(event.target));
    if(!offset||index<0)return;
    event.preventDefault();
    const next=marks[(index+offset+marks.length)%marks.length];
    marks[index].setAttribute('tabindex','-1');
    next.setAttribute('tabindex','0');
    next.focus();
  });
  return (mark,title,lines)=>{
    details.set(mark,[String(title),...lines.filter(Boolean).map(String)]);
    mark.setAttribute('data-chart-mark','');
    mark.setAttribute('tabindex',marks.length?'-1':'0');
    mark.setAttribute('aria-label',details.get(mark).join('. '));
    marks.push(mark);
    return mark;
  };
}
function addLegend(figure, series) {
  const legend = html('div', 'legend');
  series.forEach((item, index) => {
    const label = html('span', 'legend-item');
    const swatch = html('span', 'legend-swatch');
    swatch.style.background = colorOf(item.color, FALLBACK_COLORS[index % FALLBACK_COLORS.length]);
    label.append(swatch, document.createTextNode(String(item.label ?? `Serie ${index + 1}`)));
    legend.append(label);
  });
  figure.append(legend);
}

/** Native SVG bars. Null is missing; zero is an observed zero. */
export function renderBars(element, items = [], options = {}) {
  const target = targetOf(element);
  const opts = { unit: 'kg', maxItems: 10, horizontal: true, ...options };
  const data = Array.isArray(items) ? items.slice(0, Math.max(1, Number(opts.maxItems) || 10)) : [];
  if (!data.length || !data.some(item => finite(item.value))) return empty(target);
  const values = data.map(item => item.value).filter(finite);
  const ticks = ticksFor(Math.min(0, ...values), Math.max(0, ...values));
  const low = ticks[0], high = ticks.at(-1);
  const width = 780;
  const horizontal = opts.horizontal !== false;
  const height = horizontal ? Math.max(220, 66 + data.length * 43) : 330;
  const title = opts.title || `Comparación${opts.unit ? ` en ${opts.unit}` : ''}`;
  const { figure, svg } = chartFigure(title, `${data.length} categorías. Los valores ausentes se indican como sin dato.`, width, height, 'chart-bars');
  const mark=interactiveMarks(figure);

  if (horizontal) {
    const left = 205, top = 24, right = 100, bottom = 37;
    const plotWidth = width - left - right;
    const x = value => left + (value - low) / (high - low) * plotWidth;
    const zero = x(0);
    ticks.forEach(value => {
      const px = x(value);
      svg.append(node('line', { x1:px,y1:top,x2:px,y2:height-bottom,class:value===0?'chart-baseline':'chart-gridline' }));
      svg.append(node('text', { x:px,y:height-11,'text-anchor':'middle',class:'axis-text' }, shortNumber(value)));
    });
    data.forEach((item, index) => {
      const y = top + index * 43 + 17;
      const category = node('text', { x:left-13,y:y+5,'text-anchor':'end',class:'category-text' }, truncate(item.label, 25));
      addTooltip(category, String(item.label ?? 'Sin nombre'));
      svg.append(category);
      if (!finite(item.value)) {
        svg.append(node('text', { x:zero+8,y:y+5,class:'axis-text' }, 'Sin dato'));
        return;
      }
      const px = x(item.value);
      const bar = node('rect', { x:Math.min(zero,px), y:y-11, width:Math.abs(px-zero), height:24, rx:4, fill:colorOf(item.color), opacity:.94 });
      svg.append(bar);
      const label = node('text', { x:item.value<0?px-8:px+8,y:y+6,'text-anchor':item.value<0?'end':'start',class:'value-text' }, formatNumber(item.value, opts.format));
      if (item.value < 0 && px - 8 < left + 48) { label.setAttribute('x', zero + 8); label.setAttribute('text-anchor','start'); }
      svg.append(label);
      svg.append(mark(node('rect',{x:left-3,y:y-15,width:plotWidth+6,height:32,fill:'transparent'}),
        item.label??'Sin nombre',[formatValue(item.value,opts),item.detail]));
    });
  } else {
    const left = 66, right = 18, top = 25, bottom = 68;
    const plotHeight = height - top - bottom;
    const y = value => top + (high - value) / (high-low) * plotHeight;
    const step = (width-left-right)/data.length;
    const barWidth = Math.min(54,step*.62);
    ticks.forEach(value => {
      const py = y(value);
      svg.append(node('line',{x1:left,y1:py,x2:width-right,y2:py,class:value===0?'chart-baseline':'chart-gridline'}));
      svg.append(node('text',{x:left-10,y:py+4,'text-anchor':'end',class:'axis-text'},shortNumber(value)));
    });
    data.forEach((item,index) => {
      const cx=left+step*(index+.5);
      svg.append(addTooltip(node('text',{x:cx,y:height-bottom+23,'text-anchor':'middle',class:'axis-text'},truncate(item.label,data.length>8?8:13)),String(item.label??'Sin nombre')));
      if (!finite(item.value)) return;
      const py=y(item.value),zero=y(0);
      const bar=node('rect',{x:cx-barWidth/2,y:Math.min(py,zero),width:barWidth,height:Math.abs(py-zero),rx:3,fill:colorOf(item.color),opacity:.94});
      svg.append(bar);
      svg.append(node('text',{x:cx,y:item.value>=0?py-9:py+18,'text-anchor':'middle',class:'value-text'},shortNumber(item.value)));
      svg.append(mark(node('rect',{x:cx-step/2+1,y:top,width:step-2,height:plotHeight,fill:'transparent'}),
        item.label??'Sin nombre',[formatValue(item.value,opts),item.detail]));
    });
  }
  figure.append(accessibleTable(['Categoría', opts.unit || 'Valor'], data.map(item=>[String(item.label??'Sin nombre'),formatValue(item.value,opts)])));
  target.replaceChildren(figure);
  return figure;
}

/** Line series retain null/absent points as gaps rather than fabricating values. */
export function renderLines(element, series = [], options = {}) {
  const target=targetOf(element);
  const opts={unit:'kg',...options};
  const data=Array.isArray(series)?series.filter(item=>Array.isArray(item.values)):[];
  const labels=[...new Set(data.flatMap(item=>item.values.map(point=>String(point.label))))];
  const allValues=data.flatMap(item=>item.values.map(point=>point.value)).filter(finite);
  if(!labels.length||!allValues.length)return empty(target);
  const width=820,height=330,left=74,right=25,top=24,bottom=51;
  const ticks=ticksFor(Math.min(0,...allValues),Math.max(0,...allValues));
  const low=ticks[0],high=ticks.at(-1);
  const x=index=>left+(labels.length===1?(width-left-right)/2:index/(labels.length-1)*(width-left-right));
  const y=value=>top+(high-value)/(high-low)*(height-top-bottom);
  const {figure,svg}=chartFigure(opts.title||`Evolución${opts.unit?` en ${opts.unit}`:''}`,`${data.length} series y ${labels.length} periodos. Las interrupciones representan valores no disponibles.`,width,height,'chart-lines');
  const mark=interactiveMarks(figure);
  ticks.forEach(value=>{
    const py=y(value);
    svg.append(node('line',{x1:left,y1:py,x2:width-right,y2:py,class:value===0?'chart-baseline':'chart-gridline'}));
    svg.append(node('text',{x:left-12,y:py+4,'text-anchor':'end',class:'axis-text'},shortNumber(value)));
  });
  const stride=Math.max(1,Math.ceil(labels.length/9));
  labels.forEach((label,index)=>{
    if(index%stride!==0&&index!==labels.length-1)return;
    svg.append(addTooltip(node('text',{x:x(index),y:height-17,'text-anchor':'middle',class:'axis-text'},truncate(label,13)),label));
  });
  const maps=data.map(item=>new Map(item.values.map(point=>[String(point.label),point.value])));
  const notes=data.map(item=>new Map(item.values.filter(point=>point.detail).map(point=>[String(point.label),point.detail])));
  data.forEach((item,seriesIndex)=>{
    const color=colorOf(item.color,FALLBACK_COLORS[seriesIndex%FALLBACK_COLORS.length]);
    let segments=[],current=[];
    labels.forEach((label,index)=>{
      const value=maps[seriesIndex].get(label);
      if(finite(value))current.push([x(index),y(value),value,label]);
      else if(current.length){segments.push(current);current=[];}
    });
    if(current.length)segments.push(current);
    segments.forEach(segment=>{
      if(segment.length>1)svg.append(node('polyline',{points:segment.map(point=>`${point[0]},${point[1]}`).join(' '),fill:'none',stroke:color,'stroke-width':2.7,'stroke-linejoin':'round','stroke-linecap':'round','stroke-dasharray':item.dash || 'none'}));
      segment.forEach(([px,py,value,label])=>{
        const dot=node('circle',{cx:px,cy:py,r:labels.length>60?2.4:3.7,fill:color,stroke:'#26262A','stroke-width':1.5});
        svg.append(dot);
      });
    });
  });
  const step=labels.length===1?width-left-right:(width-left-right)/(labels.length-1);
  labels.forEach((label,index)=>{
    const from=Math.max(left,x(index)-step/2),to=Math.min(width-right,x(index)+step/2);
    svg.append(mark(node('rect',{x:from,y:top,width:to-from,height:height-top-bottom,fill:'transparent'}),
      label,data.map((item,i)=>{
        const detail=notes[i].get(label);
        return `${item.label??`Serie ${i+1}`} · ${formatValue(maps[i].get(label),opts)}${detail?' · '+detail:''}`;
      })));
  });
  addLegend(figure,data);
  figure.append(accessibleTable(['Periodo',...data.map((item,index)=>String(item.label??`Serie ${index+1}`))],labels.map(label=>[label,...maps.map(map=>formatValue(map.get(label),opts))])));
  target.replaceChildren(figure);
  return figure;
}

export function productPareto(products, metric, threshold=.8) {
  const items=products.filter(item=>finite(item[metric])&&item[metric]>0)
    .sort((a,b)=>b[metric]-a[metric]||String(a.code).localeCompare(String(b.code),'es'));
  const total=items.reduce((sum,item)=>sum+item[metric],0);
  let running=0;
  const entries=items.map((item,index)=>{
    const value=item[metric];
    running+=value;
    return {...item,value,rank:index+1,share:value/total,cumulative:running/total};
  });
  const cutoff=entries.find(item=>item.cumulative+1e-12>=threshold) ?? null;
  return {entries,total,cutoff,excluded:products.length-items.length,threshold};
}

export function renderPareto(element, model, {offset=0,pageSize=15,unit='kg',format}={}) {
  const target=targetOf(element);
  const data=model.entries.slice(offset,offset+pageSize);
  if (!data.length) return empty(target,'El Pareto requiere productos con venta positiva en la medida seleccionada.');
  const width=Math.max(720,124+data.length*61),height=367,left=68,right=64,top=31,bottom=100;
  const plotHeight=height-top-bottom;
  const ticks=ticksFor(0,model.entries[0].value);
  const max=ticks.at(-1);
  const volumeY=value=>top+(1-value/max)*plotHeight;
  const shareY=value=>top+(1-value)*plotHeight;
  const step=(width-left-right)/data.length;
  const x=index=>left+step*(index+.5);
  const plotRight=width-right;
  const base=height-bottom;
  const cutoffRank=model.cutoff?.rank ?? Infinity;
  const chartOptions={unit,format};
  const pct=new Intl.NumberFormat('es-MX',{style:'percent',maximumFractionDigits:1}).format;
  const {figure,svg}=chartFigure('Pareto de ventas por producto','Barras de venta y línea de porcentaje acumulado. El acumulado usa todos los productos con venta positiva.',width,height,'chart-pareto');
  const mark=interactiveMarks(figure);
  ticks.forEach(value=>{
    const y=volumeY(value);
    svg.append(node('line',{x1:left,y1:y,x2:plotRight,y2:y,class:value===0?'chart-baseline':'chart-gridline'}),
      node('text',{x:left-10,y:y+4,'text-anchor':'end',class:'axis-text'},shortNumber(value)));
  });
  for (const share of [0,.25,.5,.75,1]) {
    svg.append(node('text',{x:plotRight+9,y:shareY(share)+4,class:'axis-text'},pct(share)));
  }
  svg.append(node('text',{x:left,y:16,class:'axis-text'},unit),
    node('text',{x:plotRight,y:16,class:'axis-text','text-anchor':'end'},'% acumulado'));
  const band=Math.min(52,step*.73);
  data.forEach((item,index)=>{
    const cx=x(index), y=volumeY(item.value);
    const color=item.rank===cutoffRank?'#e5b65e':item.rank<cutoffRank?'#77acce':'#46576a';
    svg.append(node('rect',{x:cx-band/2,y,width:band,height:base-y,rx:3,fill:color}));
    svg.append(node('text',{x:cx+2,y:base+17,transform:`rotate(-43 ${cx+2} ${base+17})`,'text-anchor':'end',class:'axis-text'},truncate(item.product,17)));
  });
  const targetY=shareY(model.threshold);
  svg.append(node('line',{x1:left,y1:targetY,x2:plotRight,y2:targetY,stroke:'#e5b65e','stroke-width':1.4,'stroke-dasharray':'6 5'}),
    node('text',{x:plotRight+9,y:targetY-8,class:'pareto-target'},pct(model.threshold)));
  const points=[[left,shareY(offset?model.entries[offset-1].cumulative:0)],...data.map((item,index)=>[x(index),shareY(item.cumulative)])];
  svg.append(node('polyline',{points:points.map(point=>point.join(',')).join(' '),fill:'none',stroke:'#44d4db','stroke-width':3,'stroke-linejoin':'round'}));
  data.forEach((item,index)=>{
    const cx=x(index);
    svg.append(node('circle',{cx,cy:shareY(item.cumulative),r:item.rank===cutoffRank?5.5:3.8,fill:'#44d4db',stroke:'#1c252a','stroke-width':1.25}));
    svg.append(mark(node('rect',{x:cx-step/2+1,y:top,width:step-2,height:plotHeight,fill:'transparent'}),
      `#${item.rank} · ${item.product}`,[
        `Código: ${item.code}`,`Venta: ${formatValue(item.value,chartOptions)}`,
        `Participación: ${pct(item.share)}`,`Acumulado: ${pct(item.cumulative)}`,
        item.rank===cutoffRank?`Con este producto se alcanza el ${pct(model.threshold)}`:null,
        finite(item.rows)?`${formatNumber(item.rows)} renglones registrados`:null,
      ]));
  });
  addLegend(figure,[{label:'Venta del producto',color:'#77acce'},{label:'Porcentaje acumulado',color:'#44d4db'},
    {label:'Meta del 80 %',color:'#e5b65e'}]);
  figure.append(accessibleTable(['Producto','Código',unit,'Participación','Acumulado'],
    data.map(item=>[item.product,item.code,formatValue(item.value,chartOptions),pct(item.share),pct(item.cumulative)])));
  target.replaceChildren(figure);
  return figure;
}

function heatColor(value,max) {
  if(value<0){const ratio=Math.min(1,Math.abs(value)/(max||1));return `rgb(${Math.round(75+ratio*105)},${Math.round(47+ratio*20)},${Math.round(55+ratio*27)})`;}
  const ratio=Math.min(1,Math.abs(value)/(max||1));
  return `rgb(${Math.round(36+ratio*29)},${Math.round(55+ratio*78)},${Math.round(75+ratio*99)})`;
}

/** Day 0 = Monday; missing cells are distinct from measured zero values. */
export function renderHeatmap(element,cells=[],options={}){
  const target=targetOf(element);
  const opts={unit:'kg',...options};
  const valid=(Array.isArray(cells)?cells:[]).filter(cell=>Number.isInteger(cell.day)&&cell.day>=0&&cell.day<7&&Number.isInteger(cell.hour)&&cell.hour>=0&&cell.hour<24);
  const amounts=valid.map(cell=>cell.value).filter(finite);
  if(!amounts.length)return empty(target,'No hay horas de venta válidas para los filtros seleccionados.');
  const max=Math.max(...amounts.map(Math.abs),1);
  const map=new Map(valid.map(cell=>[`${cell.day}:${cell.hour}`,cell]));
  const wrap=html('div','heatmap-scroll');
  const figure=html('div','heatmap-figure');
  const mark=interactiveMarks(figure);
  const table=html('table','heatmap-table');
  const caption=html('caption','sr-only',opts.title||`Actividad por día de la semana y hora${opts.unit?` en ${opts.unit}`:''}`);
  table.append(caption);
  const thead=html('thead'),head=html('tr');
  const corner=html('th','','Día / hora');corner.scope='col';head.append(corner);
  for(let hour=0;hour<24;hour++){const th=html('th','',String(hour).padStart(2,'0'));th.scope='col';head.append(th);}
  thead.append(head);table.append(thead);
  const body=html('tbody');
  DAYS.forEach((dayLabel,day)=>{
    const row=html('tr'),label=html('th','',dayLabel);label.scope='row';row.append(label);
    for(let hour=0;hour<24;hour++){
      const cell=map.get(`${day}:${hour}`);
      const td=html('td');
      const hourLabel=`${String(hour).padStart(2,'0')}:00–${String(hour).padStart(2,'0')}:59`;
      if(!cell||!finite(cell.value)){
        td.className='missing';td.textContent='—';td.title=`${dayLabel}, ${hourLabel}: sin registros disponibles.`;
      }else{
        td.className=`has-value${cell.value===0?' zero':''}`;
        td.style.background=heatColor(cell.value,max);
        td.textContent=shortNumber(cell.value);
        td.title=`${dayLabel}, ${hourLabel}: ${formatValue(cell.value,opts)}${finite(cell.count)?`. Observaciones: ${cell.count}`:''}.`;
      }
      mark(td,`${dayLabel} · ${hourLabel}`,[cell&&finite(cell.value)?formatValue(cell.value,opts):'Sin registros disponibles',
        finite(cell?.count)?`Observaciones: ${cell.count}`:null]);
      td.removeAttribute('title');
      row.append(td);
    }
    body.append(row);
  });
  table.append(body);wrap.append(table);
  const key=html('div','heatmap-key');
  key.append(html('span','','Menor'));
  for(let index=0;index<5;index++){const swatch=html('span','scale-cell');swatch.style.background=heatColor(index/4*max,max);key.append(swatch);}
  key.append(html('span','','Mayor'),html('span','','· — Sin registros'));
  figure.append(wrap,key);
  target.replaceChildren(figure);
  return figure;
}
