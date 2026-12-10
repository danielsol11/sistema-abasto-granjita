import test from 'node:test';
import assert from 'node:assert/strict';
import {indexedDB} from 'fake-indexeddb';
import {comparableInvoiceDates,isCurrentApproval,orderLines,preparationSlot,productReference} from '../src/operations.mjs';
import {loadOrder,saveOrder} from '../src/storage.mjs';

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
