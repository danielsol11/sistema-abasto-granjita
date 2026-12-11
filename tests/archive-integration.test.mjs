import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { createArchiveWorkerHandler } from '../src/archive-worker.mjs';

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
  const makeFile = (name, date, code) => new File([
    'fecha,almacen_nombre,ticket,detalle_id,codigo,descripcion,cantidad,um,importe,origen\n' +
    `${date} 00:15:00,001 Matriz,1,${code},${code},Ejemplo,3,kilogramo,60,qa\n`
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
  const result = await request('query', { filters: { start: '2026-01-01', end: '2026-01-01' } });
  assert.equal(result.summary.kg, 3);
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
});
