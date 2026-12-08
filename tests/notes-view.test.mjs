import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import {inferMapping, normalizeRows} from '../src/engine.mjs';
import {createCoverageAccumulator} from '../src/archive-coverage.mjs';
import {notesHours} from '../src/notes-view.mjs';
import * as invoices from '../src/archive.mjs';
import * as notes from '../src/archive.mjs?notes-test';

test('note export keeps midnight, maps calle_7 and excludes cancellations from filtered hours', () => {
  const row = {fecha:'2026-09-07 00:15:00',fecha_sin_hora:'2026-09-07',hora:'0',almacen:'calle_7',folio_nota_de_venta:'123',producto:'01',descripcion:'Ejemplo',cantidad:'3',um:'kilogramo',importe:'60',cancelada:'No'};
  const normalized = normalizeRows([row,{...row,cancelada:'Si'},{...row,almacen:'corralito',hora:'5'},{...row,fecha_sin_hora:'2025-09-07',hora:'5'}],inferMapping(Object.keys(row)));
  assert.equal(normalized.stats.rejected,0);
  assert.equal(normalized.stats.excluded,1);
  const coverage=createCoverageAccumulator();
  coverage.add(normalized.records);
  const result=notesHours([{coverage:coverage.snapshot()}],'003','2026-09');
  assert.equal(result.rows,1);
  assert.equal(result.hours[0],1);
  assert.equal(result.hours[5],0);
  assert.equal(result.weekdays[0][0],1);
  assert.equal(result.weekdays.flat().reduce((sum,value)=>sum+value,0),1);
});

test('activating notes leaves the existing invoice archive active in its original database', async () => {
  const original=await invoices.beginArchiveImport({mode:'replace'});
  await invoices.commitArchiveImport(original,{id:original.id,version:2,sources:[]});
  notes.useNotesArchive();
  assert.equal(await notes.getActiveArchive(),null);
  const alternate=await notes.beginArchiveImport({mode:'replace'});
  await notes.commitArchiveImport(alternate,{id:alternate.id,version:2,sources:[]});
  assert.equal((await invoices.getActiveArchive()).id,original.id);
  assert.equal((await notes.getActiveArchive()).id,alternate.id);
});
