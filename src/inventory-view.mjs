const referenceKey = (kind, branch, code) => 'granjita-inventario:'+JSON.stringify([kind,branch,code]);

function readReference(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}

export function bindInventoryReferences({branch,product,canEdit}) {
  const form=document.getElementById('opsCapacityForm');
  const list=document.getElementById('opsCapacityList');
  const status=document.getElementById('opsCapacityStatus');
  const minimum=product.elements.namedItem('stockMin');
  const maximum=product.elements.namedItem('stockMax');
  let capacityBranch;

  function getLimits(code) {
    const saved=readReference(referenceKey('stock',branch.value,code),{});
    return {min:saved.min ?? null,max:saved.max ?? null};
  }

  function fillLimits(code) {
    minimum.setCustomValidity('');
    const saved=getLimits(code);
    minimum.value=saved.min ?? '';
    maximum.value=saved.max ?? '';
  }

  function saveLimits(branchId,code,limits) {
    if (!canEdit) return;
    const key=referenceKey('stock',branchId,code);
    if (limits.min===null && limits.max===null) localStorage.removeItem(key);
    else localStorage.setItem(key,JSON.stringify(limits));
  }

  function addCapacity({name='',kg=null}={}) {
    const number=list.children.length+1;
    const row=document.createElement('div');
    row.className='field-grid inventory-space';
    for (const field of [{key:'location',label:`Espacio ${number}`,value:name},{key:'kg',label:`Capacidad del espacio ${number} (kg)`,value:kg ?? ''}]) {
      const wrapper=document.createElement('div');
      wrapper.className='form-field';
      const label=document.createElement('label');
      const input=document.createElement('input');
      input.id=`opsCapacity-${number}-${field.key}`;
      input.name=field.key;
      input.value=field.value;
      input.readOnly=!canEdit;
      label.htmlFor=input.id;
      label.textContent=field.label;
      if (field.key==='kg') {
        input.type='number';input.min='0.001';input.step='0.001';input.placeholder='Por confirmar';
      } else {
        input.maxLength=80;input.placeholder='Ej. Cámara 2 o Bodega de congelados';
      }
      wrapper.append(label,input);
      row.append(wrapper);
    }
    list.append(row);
    return row;
  }

  function open() {
    if (capacityBranch===branch.value) return;
    capacityBranch=branch.value;
    const defaults=[{name:'Cámara 1'}];
    if (capacityBranch==='001') defaults.push({name:'Bodega'});
    const saved=readReference(referenceKey('capacidad',capacityBranch),defaults);
    list.replaceChildren();
    (Array.isArray(saved) && saved.length ? saved : defaults).forEach(addCapacity);
    status.textContent='';
  }

  document.getElementById('opsAddCapacity').addEventListener('click',()=>{
    if (canEdit) addCapacity().querySelector('input').focus();
  });
  form.addEventListener('submit',event=>{
    event.preventDefault();
    if (!canEdit || capacityBranch!==branch.value) return;
    const data=new FormData(form);
    const weights=data.getAll('kg');
    const entries=data.getAll('location').map((name,index)=>({name:name.trim(),kg:weights[index]===''?null:Number(weights[index])}))
      .filter(item=>item.name || item.kg!==null);
    if (entries.some(item=>!item.name)) {status.textContent='Escribe el nombre de cada espacio.';return;}
    if (new Set(entries.map(item=>item.name.toLocaleLowerCase('es-MX'))).size!==entries.length) {
      status.textContent='Usa un nombre distinto para cada cámara o bodega.';return;
    }
    try {
      localStorage.setItem(referenceKey('capacidad',capacityBranch),JSON.stringify(entries));
      status.textContent='Capacidades guardadas para esta sucursal.';
    } catch {
      status.textContent='Este navegador no pudo guardar las capacidades.';
    }
  });

  const clearError=()=>minimum.setCustomValidity('');
  minimum.addEventListener('input',clearError);
  maximum.addEventListener('input',clearError);
  return {open,getLimits,fillLimits,saveLimits,clearError,readLimits(){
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
