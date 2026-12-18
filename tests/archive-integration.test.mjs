import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { createArchiveWorkerHandler } from '../src/archive-worker.mjs';
import { combineRotation } from '../src/rotation-view.mjs';

test('conserva la última venta de Facturas y toma movimiento y corte por separado',()=>{
  const history={lastDate:'2026-12-04',products:[
    {code:'9129',name:'Buche',date:'2026-12-04'},
    {code:'9371',name:'Pacotilla',date:'2026-11-25'},
  ]};
  const snapshot={salesThrough:'2026-12-18',products:[
    {code:'9129',name:'Buche',lastSaleAt:'2026-12-19T03:00:00Z',lastMovementAt:'2026-12-18T15:00:00Z'},
    {code:'9371',name:'Pacotilla',lastSaleAt:null,lastMovementAt:'2026-12-18T16:00:00Z'},
  ]};
  const result=combineRotation(history,snapshot,90);
  assert.deepEqual(result.products.map(item=>[item.code,item.date,item.days,item.lastMovementAt]),[
    ['9371','2026-11-25',23,'2026-12-18T16:00:00Z'],['9129','2026-12-18',0,'2026-12-18T15:00:00Z'],
  ]);
});

test('CSV worker appends, skips a duplicate, queries and restores a complete archive', async () => {
  const handle = createArchiveWorkerHandler();
  let sequence = 0;
  async function request(command, payload = {}) {
    let result;
    await handle({ id: ++sequence, command, payload }, message => {
      if (message.type !== 'progress') result = message;
    });
    if (result.type === 'error') throw new Error(result.error.message);
    return result.result;
  }
  const makeFile = (name, date, code, branch='001 Matriz') => new File([
    'fecha,almacen_nombre,ticket,detalle_id,codigo,descripcion,cantidad,um,importe,origen\n' +
    `${date} 00:15:00,${branch},1,${code},${code},Ejemplo,3,kilogramo,60,qa\n`
  ], name);
  const first = makeFile('ventas-2025.csv', '2025-01-01', 'A1');
  const second = makeFile('ventas-2026.csv', '2026-01-01', 'A2');
  const inspection = await request('inspect', { files: [first] });
  assert.equal(inspection.rows.length, 1);
  await request('import', { files: [first], inspections: inspection.files, mode: 'replace' });
  const active = await request('import', { files: [first, second], mode: 'append' });
  assert.equal(active.history.summary.rows, 2);
  assert.equal(active.sources.length, 2);
  assert.equal((await request('coverage', { year: '2026' })).summary.rows, 1);
  const rotation=await request('sales-rotation',{branch:'001'});
  assert.deepEqual(rotation,{lastDate:'2026-01-01',products:[
    {code:'A1',name:'Ejemplo',date:'2025-01-01',days:365},
    {code:'A2',name:'Ejemplo',date:'2026-01-01',days:0},
  ]});
  assert.deepEqual(await request('sales-rotation',{branch:'003'}),{lastDate:null,products:[]});
  const recent=await request('sales-rotation',{branch:'001',windowDays:90});
  assert.deepEqual(recent.products.map(item=>item.code),['A2']);
  const result = await request('query', { filters: { start: '2026-01-01', end: '2026-01-01' } });
  assert.equal(result.summary.kg, 3);
  const summary = await request('sales-summary', { filters: { branch:'001',start:'2025-01-01',end:'2026-01-01' } });
  assert.equal(summary.summary.kg, 6);
  assert.equal(summary.summary.operations, 2);
  assert.deepEqual(summary.monthly.map(row => [row.date,row.kg]),[['2025-01-01',3],['2026-01-01',3]]);
  const comparison = await request('sales-comparison',{filters:{branches:['001','003'],product:'A2',metric:'kg',
    start:'2026-01-01',end:'2026-01-02',years:['2025','2026']}});
  assert.deepEqual(comparison.trend,[[3,null],[null,null]]);
  assert.equal(comparison.annual[0][0].value,null);
  assert.equal(comparison.annual[1][0].value,3);
  assert.equal(comparison.products[0].branches['001'],3);
  const rangeOnly=await request('sales-comparison',{filters:{branches:['001'],start:'2026-01-01',end:'2026-01-02'}});
  assert.deepEqual(rangeOnly.trend,[[3,null]]);
  assert.deepEqual(rangeOnly.annual,[]);
  const annualOnly=await request('sales-comparison',{filters:{branches:['001'],years:['2025','2026'],scope:'years'}});
  assert.deepEqual(annualOnly.annual.map(months=>months[0].value),[3,3]);
  assert.deepEqual(annualOnly.products,[]);
  const multi=await request('sales-comparison',{filters:{branches:['001','003'],products:['A1','A2','A3'],years:['2025','2026'],scope:'years'}});
  assert.deepEqual(multi.series.map(item=>item.code),['A1','A2','A3']);
  assert.deepEqual(multi.series.map(item=>item.annual.map(months=>months[0].branches['001'])),[[3,undefined],[undefined,3],[undefined,undefined]]);
  assert.deepEqual(multi.series.map(item=>item.annual[0][0].branches['003']),[undefined,undefined,undefined]);
  const multiPeriod=await request('sales-comparison',{filters:{branches:['001'],products:['A1','A2'],start:'2025-01-01',end:'2026-01-01',grain:'month'}});
  assert.deepEqual(multiPeriod.series.map(item=>[item.trend[0][0],item.trend[0][12]]),[[3,null],[null,3]]);
  assert.equal(result.records[0].hour, 0);
  assert.deepEqual(await request('order-days', {
    branch:'001',archiveId:active.id,dates:['2025-01-01','2026-01-01','2026-01-02'],
  }), [
    {date:'2025-01-01',items:[{code:'A1',name:'Ejemplo',kg:3,complete:true}],total:3,missing:0,rows:1},
    {date:'2026-01-01',items:[{code:'A2',name:'Ejemplo',kg:3,complete:true}],total:3,missing:0,rows:1},
  ]);
  const hours = await request('order-hours',{branch:'001',archiveId:active.id,dates:['2025-01-01','2026-01-01'],codes:['A2']});
  assert.equal(hours.rows[0],2);
  assert.equal(hours.products.length,1);
  assert.equal(hours.products[0].code,'A2');
  assert.equal(hours.products[0].kg[0],3);
  await assert.rejects(request('query', { limit: 1 }), /límite|reduce|selección/i);
  const backup = await request('export');
  const restored = await request('restore', { file: new File([backup], 'respaldo.jsonl') });
  assert.notEqual(restored.id, active.id);
  assert.equal(restored.history.summary.rows, 2);
  await request('import',{files:[makeFile('calle7.csv','2026-01-02','C7','003 Calle 7'),
    makeFile('calpu.csv','2026-01-03','CAL','002 Calpulalpan')],mode:'append'});
  assert.deepEqual((await request('sales-rotation',{branch:'003',windowDays:90})).products.map(item=>item.code),['C7']);
  assert.deepEqual((await request('sales-rotation',{branch:'002',windowDays:90})).products.map(item=>item.code),['CAL']);
});

test('el resumen de archivo incluye más de 200 mil renglones y deduplica folios por sucursal y fecha', async () => {
  const row = {date:'2025-01-10',branch:'001',code:'A',product:'Producto A',kg:2,amount:4,ticket:'F1'};
  const handle = createArchiveWorkerHandler({ getActiveArchive:async()=>({}),
    scanArchiveRecords:async (active,filters,visit)=>{
      for (let index=0;index<200001;index++) visit(row);
      visit({...row,date:'2025-01-11',kg:null});
      visit({...row,branch:'003',kg:3});
    },
  });
  let result;
  await handle({id:1,command:'sales-summary',payload:{calendar:[{branch:'001',type:'cierre',start:'2025-01-10',end:'2025-01-10'}]}},message=>{
    if (message.type==='result') result=message.result;
  });
  assert.equal(result.summary.rows,200003);
  assert.equal(result.summary.kg,400005);
  assert.equal(result.summary.operations,3);
  assert.equal(result.summary.missingKgRows,1);
  assert.equal(result.weekdays[4].avgKg,3);
  assert.equal(result.products[0].kg,400005);
});
