const referenceKey = (kind, branch, code) => 'granjita-inventario:'+JSON.stringify([kind,branch,code]);

function readReference(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}

const capacityNumber=new Intl.NumberFormat('es-MX',{maximumFractionDigits:3});
const capacityKg=value=>capacityNumber.format(value)+' kg';
const roundCapacity=value=>Math.round(value*1000)/1000;

export function projectStorageCapacity(spaces, orderKg) {
  const rows=spaces.map(space=>{
    const assigned=space.assigned ?? (spaces.length===1 ? orderKg : null) ?? 0;
    const projected=space.occupied===null ? null : roundCapacity(space.occupied+assigned);
    const remaining=space.kg===null || projected===null ? null : roundCapacity(space.kg-projected);
    return {...space,assigned,projected,remaining};
  });
  const missing=rows.filter(row=>row.remaining===null).length;
  const freeBefore=roundCapacity(rows.reduce((total,row)=>total+(row.remaining===null?0:Math.max(0,row.kg-row.occupied)),0));
  const assigned=roundCapacity(rows.reduce((total,row)=>total+row.assigned,0));
  return {rows,missing,assigned,unassigned:orderKg===null?null:roundCapacity(orderKg-assigned),
    shortage:orderKg===null || missing || !rows.length ? null : Math.max(0,roundCapacity(orderKg-freeBefore)),
    overflowing:rows.filter(row=>row.remaining!==null && row.remaining<0).length};
}

export function bindInventoryReferences({branch,product,canEdit}) {
  const form=document.getElementById('opsCapacityForm');
  const list=document.getElementById('opsCapacityList');
  const status=document.getElementById('opsCapacityStatus');
  const projection=document.getElementById('opsCapacityProjection');
  const minimum=product.elements.namedItem('stockMin');
  const maximum=product.elements.namedItem('stockMax');
  const conservation=product.elements.namedItem('conservation');
  const origin=product.elements.namedItem('origin');
  const family=product.elements.namedItem('family');
  let capacityBranch, delivery, orderKg=null, partial=false;

  function getLimits(code) {
    const saved=readReference(referenceKey('stock',branch.value,code),{});
    return {min:saved.min ?? null,max:saved.max ?? null};
  }

  function fillLimits(code) {
    minimum.setCustomValidity('');
    const saved=getLimits(code);
    minimum.value=saved.min ?? '';
    maximum.value=saved.max ?? '';
    const classification=getClassification(code);
    conservation.value=classification.conservation ?? '';
    origin.value=classification.origin ?? '';
    family.value=classification.family ?? '';
  }

  function getClassification(code) {
    return readReference(referenceKey('clasificacion','catalogo',code),{});
  }

  function saveClassification(code,classification) {
    if (!canEdit) return;
    const key=referenceKey('clasificacion','catalogo',code);
    if (classification.conservation || classification.origin || classification.family) localStorage.setItem(key,JSON.stringify(classification));
    else localStorage.removeItem(key);
  }

  function saveLimits(branchId,code,limits) {
    if (!canEdit) return;
    const key=referenceKey('stock',branchId,code);
    if (limits.min===null && limits.max===null) localStorage.removeItem(key);
    else localStorage.setItem(key,JSON.stringify(limits));
  }

  function addCapacity({id=crypto.randomUUID(),name='',kg=null,occupied=null,assigned=null}={}) {
    const number=list.children.length+1;
    const row=document.createElement('div');
    row.className='field-grid inventory-space';
    row.dataset.spaceId=id;
    const fields=[
      {key:'location',label:`Espacio ${number}`,value:name},
      {key:'kg',label:`Capacidad del espacio ${number} (kg)`,value:kg},
      {key:'occupied',label:`Ocupado antes de recibir · espacio ${number} (kg)`,value:occupied},
      {key:'assigned',label:`Kilos del pedido para el espacio ${number}`,value:assigned},
    ];
    for (const field of fields) {
      const wrapper=document.createElement('div');
      wrapper.className='form-field';
      const label=document.createElement('label');
      const input=document.createElement('input');
      input.id=`opsCapacity-${number}-${field.key}`;
      input.name=field.key;
      input.value=field.value ?? '';
      input.readOnly=!canEdit;
      label.htmlFor=input.id;
      label.textContent=field.label;
      if (field.key!=='location') {
        input.type='number';input.min=field.key==='kg'?'0.001':'0';input.step='0.001';input.placeholder='Por capturar';
        if (field.key!=='kg') input.disabled=!delivery;
      } else {
        input.maxLength=80;input.placeholder='Ej. Cámara 2 o Bodega de congelados';
      }
      wrapper.append(label,input);
      row.append(wrapper);
    }
    const result=document.createElement('p');
    result.className='inventory-space-result form-help';
    row.append(result);
    list.append(row);
    return row;
  }

  function getSettings(branchId) {
    const saved=readReference(referenceKey('capacidad',branchId),{});
    if (Array.isArray(saved)) return {spaces:saved,deliveries:{}};
    return saved;
  }

  function readSpaces() {
    return [...list.children].map(row=>{
      const field=name=>row.querySelector(`[name="${name}"]`);
      const number=name=>field(name).validity.valid && field(name).value!=='' ? field(name).valueAsNumber : null;
      return {id:row.dataset.spaceId,name:field('location').value.trim(),kg:number('kg'),occupied:number('occupied'),assigned:number('assigned'),row};
    }).filter(item=>item.name || [item.kg,item.occupied,item.assigned].some(value=>value!==null));
  }

  function showProjection() {
    const spaces=readSpaces();
    const {rows,missing,unassigned,shortage,overflowing}=projectStorageCapacity(spaces,orderKg);
    for (const row of list.children) row.querySelector('.inventory-space-result').textContent='';
    for (const item of rows) {
      const result=item.row.querySelector('.inventory-space-result');
      const input=item.row.querySelector('[name="assigned"]');
      input.placeholder=rows.length===1 && orderKg!==null?`${capacityKg(orderKg)} del pedido`:'Por asignar';
      const occupied=item.occupied===null?'Sin dato':capacityKg(item.occupied);
      const projected=item.projected===null?'Sin dato':capacityKg(item.projected);
      const remaining=item.remaining===null?'Espacio libre pendiente':item.remaining<0
        ? `Excede por ${capacityKg(-item.remaining)}` : `Libre después de recibir ${capacityKg(item.remaining)}`;
      result.textContent=`Ocupado ahora ${occupied} · Ocupado después ${projected} · ${remaining}`;
      result.classList.toggle('text-negative',item.remaining!==null && item.remaining<0);
    }
    const messages=[];
    if (orderKg===null) messages.push('Selecciona una fecha con el borrador cargado para proyectar el pedido.');
    else messages.push(`Pedido${partial?' parcial':''} de ${capacityKg(orderKg)}.`);
    if (shortage>0) messages.push(`No cabe todo el pedido. Faltan ${capacityKg(shortage)} de espacio.`);
    if (overflowing) messages.push(`${overflowing===1?'Un espacio supera':overflowing+' espacios superan'} su capacidad. Revisa el reparto.`);
    if (unassigned>0) messages.push(`Quedan ${capacityKg(unassigned)} por asignar.`);
    if (unassigned<0) messages.push(`Asignaste ${capacityKg(-unassigned)} de más respecto al pedido.`);
    if (missing || !rows.length) messages.push('Completa la capacidad y lo ocupado para confirmar si cabe todo.');
    if (orderKg>0 && !partial && unassigned===0 && shortage===0 && !overflowing) messages.push('Cabe todo el pedido con este reparto.');
    projection.textContent=messages.join(' ');
    projection.classList.toggle('text-negative',shortage>0 || !!overflowing || unassigned<0);
  }

  function open(nextDelivery) {
    if (capacityBranch===branch.value && delivery===nextDelivery) return;
    capacityBranch=branch.value;
    delivery=nextDelivery;
    orderKg=null;
    partial=false;
    const defaults=[{name:'Cámara 1'}];
    if (capacityBranch==='001') defaults.push({name:'Bodega'});
    const {spaces,deliveries}=getSettings(capacityBranch);
    const snapshots=new Map((deliveries?.[delivery] ?? []).map(item=>[item.id,item]));
    list.replaceChildren();
    (Array.isArray(spaces) && spaces.length ? spaces : defaults).forEach((space,index)=>{
      const id=space.id ?? `espacio-${index+1}`;
      addCapacity({...space,...snapshots.get(id),id});
    });
    status.textContent='';
    showProjection();
  }

  document.getElementById('opsAddCapacity').addEventListener('click',()=>{
    if (!canEdit) return;
    addCapacity().querySelector('input').focus();
    showProjection();
  });
  form.addEventListener('input',showProjection);
  form.addEventListener('submit',event=>{
    event.preventDefault();
    if (!canEdit || capacityBranch!==branch.value) return;
    const entries=readSpaces();
    if (entries.some(item=>!item.name)) {status.textContent='Escribe el nombre de cada espacio.';return;}
    if (new Set(entries.map(item=>item.name.toLocaleLowerCase('es-MX'))).size!==entries.length) {
      status.textContent='Usa un nombre distinto para cada cámara o bodega.';return;
    }
    try {
      const {deliveries={}}=getSettings(capacityBranch);
      if (delivery) deliveries[delivery]=entries.map(({id,occupied,assigned})=>({id,occupied,assigned}));
      const spaces=entries.map(({id,name,kg})=>({id,name,kg}));
      localStorage.setItem(referenceKey('capacidad',capacityBranch),JSON.stringify({spaces,deliveries}));
      status.textContent=delivery?'Capacidad y reparto guardados. Lo ocupado y asignado quedan registrados para esta fecha de entrega.'
        :'Capacidades guardadas para esta sucursal.';
    } catch {
      status.textContent='Este navegador no pudo guardar los datos.';
    }
  });

  const clearError=()=>minimum.setCustomValidity('');
  minimum.addEventListener('input',clearError);
  maximum.addEventListener('input',clearError);
  return {open,getLimits,fillLimits,saveLimits,getClassification,saveClassification,clearError,updateOrder(kg,incomplete){
    if (orderKg===kg && partial===incomplete) return;
    orderKg=kg;
    partial=incomplete;
    showProjection();
  },readLimits(){
    const min=minimum.value===''?null:minimum.valueAsNumber;
    const max=maximum.value===''?null:maximum.valueAsNumber;
    if (min!==null && max!==null && min>max) {
      minimum.setCustomValidity('El stock mínimo debe ser menor o igual que el máximo.');
      minimum.reportValidity();
      return null;
    }
    return {min,max};
  }};
}
