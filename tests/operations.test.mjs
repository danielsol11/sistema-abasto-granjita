import test from 'node:test';
import assert from 'node:assert/strict';
import {indexedDB} from 'fake-indexeddb';
import {comparableHourDates,comparableInvoiceDates,compareInvoiceMonths,consolidateShipments,forecastDates,forecastOrder,isCurrentApproval,orderLines,preparationSlot,productReference,summarizeOrderDay} from '../src/operations.mjs';
import {loadOrder,saveOrder} from '../src/storage.mjs';
import {projectStorageCapacity} from '../src/inventory-view.mjs';

test('proyecta la ocupación por espacio y distingue exceso, falta de reparto y datos pendientes',()=>{
  const room={kg:1000,occupied:700,assigned:null};
  const warehouse={kg:800,occupied:100,assigned:null};
  let projected=projectStorageCapacity([room],500);
  assert.equal(projected.rows[0].projected,1200);
  assert.equal(projected.rows[0].remaining,-200);
  assert.equal(projected.shortage,200);
  assert.equal(projected.unassigned,0);

  projected=projectStorageCapacity([{...room,assigned:200},{...warehouse,assigned:300}],500);
  assert.deepEqual(projected.rows.map(row=>row.remaining),[100,400]);
  assert.equal(projected.shortage,0);
  assert.equal(projected.unassigned,0);

  projected=projectStorageCapacity([{...room,assigned:400},{...warehouse,occupied:null}],500);
  assert.equal(projected.overflowing,1);
  assert.equal(projected.shortage,null);
  assert.equal(projected.unassigned,100);
  assert.equal(projected.rows[1].remaining,null);

  projected=projectStorageCapacity([{...room,assigned:0.1},{...warehouse,assigned:0.2}],0.3);
  assert.equal(projected.unassigned,0);
});

test('elige una hora de baja actividad del día anterior por sucursal y excluye cierres', () => {
  const makeDay = (date,early,mid,late,branch='001') => {
    const hours = Array(24).fill(0);
    hours.splice(14,3,early,mid,late);
    return {date,branch,hours,rows:early+mid+late,missingHourRows:0};
  };
  const dates = ['2026-11-09','2026-11-16','2026-11-23','2026-11-30','2026-12-07'];
  const sources = [{coverage:{days:[...dates.map(date => makeDay(date,40,20,5)),
    ...dates.map(date => makeDay(date,30,1,50,'003'))]}}];
  const calendar = [{type:'cierre',branch:'001',start:dates[0],end:dates[0]}];
  assert.deepEqual(preparationSlot(sources,calendar,'001','2026-12-15'),
    {date:'2026-12-14',hour:16,rows:5,days:4,observed:true});
  assert.equal(preparationSlot(sources,calendar,'003','2026-12-15').hour,15);
  assert.deepEqual(preparationSlot(sources,calendar,'002','2026-12-15'),
    {date:'2026-12-14',hour:15,days:0,observed:false});
});

test('usa kilos medidos por código, día de la semana y sucursal', () => {
  const row = (date,kg,code='A',branch='001') => ({date,kg,code,branch});
  const records = [row('2026-11-17',100),row('2026-11-24',50),row('2026-12-01',20),
    row('2026-12-01',null),row('2026-12-08',30),row('2026-12-08',20),row('2026-12-14',900),
    row('2026-12-08',400,'A','003'),row('2026-12-08',500,'B')];
  assert.deepEqual(comparableInvoiceDates(records,[],'001','2026-12-15'),
    ['2026-12-08','2026-12-01','2026-11-24','2026-11-17']);
  assert.deepEqual(productReference(records,[],'001','A','2026-12-15'),{days:3,kg:50});
});

test('el borrador incorpora sólo confirmados y no suma dos veces la venta prevista', () => {
  const order = {
    revision:3,approval:{reviewedRevision:3},
    products:{A:{name:'Producto A',stock:100,incoming:0,total:120,walkIn:60}},
    requests:[{code:'A',kg:80,status:'confirmado'},{code:'A',kg:90,status:'pendiente'},
      {code:'A',kg:90,status:'cancelado'},{code:'B',name:'Producto B',kg:20,status:'confirmado'}],
  };
  const [a,b] = orderLines(order);
  assert.equal(a.committed,80);
  assert.equal(a.kg,40);
  assert.equal(b.kg,null);
  assert.equal(isCurrentApproval(order),true);
  order.revision++;
  order.requests[0].status = 'cancelado';
  assert.equal(orderLines(order)[0].kg,20);
  assert.equal(isCurrentApproval(order),false);
});

test('el almacenamiento local evita que otra pestaña pise un pedido modificado', async () => {
  globalThis.indexedDB = indexedDB;
  const key = '001|2026-12-15';
  assert.equal(await loadOrder(key),null);
  const results = await Promise.allSettled([saveOrder(key,{revision:1,origin:'a'},0),saveOrder(key,{revision:1,origin:'b'},0)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length,1);
  assert.match(results.find(result => result.status === 'rejected').reason.message,/Otra pestaña/);
  assert.equal((await loadOrder(key)).revision,1);
});

test('propone 20 productos, compara días y aplica sólo un alza estacional con dos años de respaldo', () => {
  const weekly = ['2026-11-13','2026-11-20','2026-11-27','2026-12-04'];
  const seasonal = ['2024-12-13','2024-12-20','2025-12-12','2025-12-19'];
  const monthly = ['2026-11-11','2026-10-11','2026-09-11'];
  const day = (date,kilos) => ({date,...summarizeOrderDay(Array.from({length:21},(_,index) => ({
    code:'p'+index,product:'Producto '+index,kg:kilos+index,
  })))});
  const summaries = [...weekly.map(date => day(date,100)),...seasonal.map(date => day(date,200)),...monthly.map(date => day(date,80))];
  const dates = forecastDates(summaries.map(({date}) => ({date,branch:'001'})),[],'001','2026-12-11');
  assert.equal(dates.seasonal.length,4);
  assert.deepEqual(dates.calendarDay,monthly);
  const proposal = forecastOrder({...dates,weekly},summaries);
  assert.equal(proposal.lines.length,20);
  assert.equal(proposal.lines[0].code,'p20');
  assert.equal(proposal.lines[0].kg,150);
  assert.equal(proposal.lines[0].calendarDay.kg,100);
  assert.equal(proposal.lines[0].uplift,0.25);
  assert.equal(forecastOrder({...dates,weekly,seasonal:seasonal.slice(0,2)},summaries).lines[0].uplift,0);
});

test('la propuesta conserva existencias y ajustes y suma sólo los pedidos extraordinarios sobre la venta habitual', () => {
  const order = {
    forecast:{lines:[{code:'A',name:'Producto A',kg:100},{code:'Z',name:'Producto Z',kg:90}]},
    products:{A:{name:'Producto A',total:100,stock:20,incoming:0,walkIn:0,adjustment:-5}},
    excluded:['Z'],
    requests:[{code:'A',kg:30,status:'confirmado'},{code:'A',kg:40,status:'confirmado',extra:true}],
  };
  const [line] = orderLines(order);
  assert.equal(orderLines(order).length,1);
  assert.equal(line.committed,70);
  assert.equal(line.needed,140);
  assert.equal(line.calculated,120);
  assert.equal(line.kg,115);
  assert.equal(line.underCommitted,false);
});

test('CEDIS suma códigos iguales sólo en México y omite las revisiones vencidas', () => {
  const order = kg => ({revision:1,approval:{reviewedRevision:1,lines:[{code:'A',name:'Producto A',kg}]}});
  const data = {'001':order(12.1),'003':order(7.2),'002':order(5)};
  const result=consolidateShipments(data);
  assert.deepEqual(result.mexico,[{code:'A',name:'Producto A','001':12.1,'003':7.2,kg:19.3}]);
  assert.equal(result.byBranch[2].lines[0].kg,5);
  data['003'].revision=2;
  assert.equal(consolidateShipments(data).mexico[0].kg,12.1);
  assert.equal(consolidateShipments(data).byBranch[1].status,'Cambios por revisar');
  assert.equal(consolidateShipments({}).byBranch[0].status,'Sin pedido');
});

test('la comparación mensual conserva las fechas exactas y las horas filtran por sucursal y día comparable', () => {
  const days=['2025-12-05','2026-11-27','2026-12-04','2026-12-11'].map(date=>({date,branch:'001',rows:2,missingHourRows:0}));
  assert.deepEqual(compareInvoiceMonths([...days,{...days[0],branch:'002'}],'001','12',['2025','2026']),
    ['2025-12-05','2026-12-04','2026-12-11']);
  const closure={branch:'001',type:'cierre',start:'2026-11-27',end:'2026-11-27'};
  assert.deepEqual(comparableHourDates([{coverage:{days}}],[closure],'001','2026-12-11'),['2026-12-04','2025-12-05']);
});
