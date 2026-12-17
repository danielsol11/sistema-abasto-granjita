import { inspectCSV, hashFile, streamCSV } from './csv-stream.mjs';
import { inferMapping, normalizeRows, analyze, createSalesSummary, createSalesComparison, createRotationSummary } from './engine.mjs?v=rotacion-reciente';
import { validateBackup } from './backup.mjs';
import { accumulateOrderHours, summarizeOrderDay } from './operations.mjs?v=abasto-3';
import { createCoverageAccumulator, summarizeArchiveSources } from './archive-coverage.mjs';
import { getActiveArchive, beginArchiveImport, stageArchiveRecords, commitArchiveImport, abortArchiveImport, queryArchiveRecords, scanArchiveRecords, iterateArchiveRecords, clearActiveArchive, useNotesArchive } from './archive.mjs?v=resumen-anual';

const BATCH_SIZE = 2000;
const QUERY_LIMIT = 200000;
const ISSUE_LIMIT = 500;
const WARNING_LIMIT = 200;
const BRANCH_IDS = new Set(['001','002','003']);
const CONTEXT_RECORD = Object.freeze({ id:'context-validation',date:'2000-01-01',hour:null,branch:'001',code:'context',product:'Contexto de respaldo',kg:0,amount:0,unit:'',ticket:null,sourceId:'context-validation' });

function abortError() { const error = new Error('La operación se canceló.'); error.name = 'AbortError'; return error; }
function checkAbort(signal) { if (signal?.aborted) throw abortError(); }
function fileList(value) {
  const files = Array.from(value || []);
  if (!files.length) throw new Error('Selecciona al menos un archivo CSV o TSV.');
  for (const file of files) {
    if (!file || typeof file.name !== 'string' || !Number.isSafeInteger(file.size) || file.size < 0 || typeof file.slice !== 'function') throw new TypeError('No se recibió un archivo de ventas válido.');
    if (!/\.(csv|tsv|txt)$/i.test(file.name)) throw new Error('Los históricos grandes se cargan como CSV o TSV. Incorpora los archivos Excel por separado.');
  }
  return files;
}
function count(value) { return typeof value === 'number' && Number.isFinite(value) ? value : 0; }
function emptyStats() { return { input:0,accepted:0,rejected:0,excluded:0,duplicates:0,conflicts:0,missingKg:0,missingAmount:0,missingHour:0,issueCount:0 }; }
function validateRecords(records) {
  if (!records.length) return [];
  return validateBackup({ version:1,records,calendar:[],sources:[],meta:{demo:false},lastImport:null }).records;
}
function contextOf(calendar = [], filters) {
  const result = validateBackup({ version:1,records:[CONTEXT_RECORD],calendar,sources:[],meta:{demo:false},lastImport:null,filters });
  return { calendar:result.calendar, ...(result.filters ? { filters:result.filters } : {}) };
}
function makeProgress(id, post) {
  let lastTime = 0, lastPhase = '';
  return (progress, force = false) => {
    const now = Date.now();
    if (!force && progress.phase === lastPhase && now - lastTime < 100) return;
    lastTime = now; lastPhase = progress.phase;
    post({ id,type:'progress',progress });
  };
}
function boundedMessages() {
  const warnings = [], seen = new Set(), issues = [];
  return {
    warnings, issues,
    warn(message) { const value = String(message); if (!seen.has(value) && warnings.length < WARNING_LIMIT) { seen.add(value); warnings.push(value); } },
    addIssues(values = []) { for (const issue of values) { if (issues.length >= ISSUE_LIMIT) break; issues.push({ ...issue }); } },
  };
}
function inspectionFor(value, file) {
  if (!value || !Array.isArray(value.headers) || value.headers.some(header => typeof header !== 'string') || ![',',';','\t'].includes(value.delimiter) || typeof value.encoding !== 'string') return null;
  if ((value.name !== undefined && value.name !== file.name) || (value.size !== undefined && value.size !== file.size)) throw new Error('El archivo cambió desde la revisión. Vuelve a seleccionarlo.');
  return value;
}

async function* backupLines(file, signal) {
  if (!file || typeof file.slice !== 'function' || !Number.isSafeInteger(file.size)) throw new TypeError('Selecciona un respaldo JSONL válido.');
  const decoder = new TextDecoder('utf-8',{fatal:true});
  let pending = '', number = 0, emitted = 0;
  const parse = function*(final = false) {
    let end;
    while ((end = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0,end).replace(/\r$/,''); pending = pending.slice(end+1); number++;
      const value = emitted === 0 ? line.replace(/^\uFEFF/,'') : line;
      if (!value.trim()) continue;
      if (value.length > (emitted === 0 ? 64*1024*1024 : 256*1024)) throw new Error('Una línea del respaldo supera el tamaño permitido.');
      emitted++; yield {line:value,number};
    }
    if (pending.length > (emitted === 0 ? 64*1024*1024 : 256*1024)) throw new Error('Una línea del respaldo supera el tamaño permitido.');
    if (final && pending.trim()) {
      const value = (emitted === 0 ? pending.replace(/^\uFEFF/,'') : pending).replace(/\r$/,''); pending = ''; number++; emitted++;
      yield {line:value,number};
    }
  };
  for (let offset = 0; offset < file.size; offset += 1024*1024) {
    checkAbort(signal);
    const end = Math.min(file.size,offset+1024*1024);
    pending += decoder.decode(await file.slice(offset,end).arrayBuffer(),{stream:true});
    for (const value of parse()) { checkAbort(signal); yield {...value,loaded:end}; }
  }
  pending += decoder.decode();
  for (const value of parse(true)) { checkAbort(signal); yield {...value,loaded:file.size}; }
}

function backupHeader(value) {
  if (!value || value.format !== 'granjita-archive' || value.version !== 2 || !value.metadata || !Array.isArray(value.metadata.sources)) throw new Error('El archivo no es un respaldo JSONL de antecedentes versión 2.');
  const expected = value.metadata.history?.summary?.rows;
  if (!Number.isSafeInteger(expected) || expected < 1) throw new Error('El respaldo no declara un conjunto de antecedentes válido.');
  const sources = new Map();
  for (const source of value.metadata.sources) {
    if (!source || typeof source !== 'object' || typeof source.name !== 'string' || !source.name.trim() || source.name.length > 1024 || typeof source.signature !== 'string' || !source.signature || source.signature.length > 1024) throw new Error('El respaldo contiene un archivo de origen no válido.');
    if (sources.has(source.signature)) throw new Error('El respaldo repite un archivo de origen.');
    if (!Number.isSafeInteger(source.rows) || source.rows < 0) throw new Error('El respaldo contiene un número de renglones de origen no válido.');
    const safe = { name:source.name,signature:source.signature,rows:source.rows };
    if (source.size !== undefined) { if (!Number.isSafeInteger(source.size) || source.size < 0) throw new Error('El tamaño del archivo de origen no es válido.'); safe.size = source.size; }
    for (const key of ['sheet','encoding']) if (source[key] !== undefined) { if (typeof source[key] !== 'string' || source[key].length > 1024) throw new Error('Los metadatos del archivo de origen no son válidos.'); safe[key] = source[key]; }
    if (source.delimiter !== undefined) { if (![',',';','\t'].includes(source.delimiter)) throw new Error('El separador del respaldo no es válido.'); safe.delimiter = source.delimiter; }
    if (source.headers !== undefined) { if (!Array.isArray(source.headers) || source.headers.length > 256 || source.headers.some(header => typeof header !== 'string' || header.length > 1024)) throw new Error('Los encabezados del respaldo no son válidos.'); safe.headers = [...source.headers]; }
    if (source.importedAt !== undefined) {
      if (typeof source.importedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(source.importedAt) || !Number.isFinite(Date.parse(source.importedAt))) throw new Error('La fecha de incorporación del respaldo no es válida.');
      safe.importedAt = source.importedAt;
    }
    const accepted = source.accepted;
    if (accepted !== undefined && (!Number.isSafeInteger(accepted) || accepted < 0 || accepted > source.rows)) throw new Error('Las cifras del archivo de origen no son válidas.');
    sources.set(source.signature,{ source:safe,expected:accepted,rows:0,storageId:null,accumulator:createCoverageAccumulator() });
  }
  return {expected,sources,context:contextOf(value.calendar ?? value.metadata.calendar ?? [],value.filters ?? value.metadata.filters)};
}

const DEFAULT_SERVICES = { inspectCSV,hashFile,streamCSV,inferMapping,normalizeRows,analyze,validateBackup,getActiveArchive,beginArchiveImport,stageArchiveRecords,commitArchiveImport,abortArchiveImport,queryArchiveRecords,scanArchiveRecords,iterateArchiveRecords,clearActiveArchive };

/** Dependency overrides support deterministic tests without opening a database. */
export function createArchiveWorkerHandler(overrides = {}) {
  const services = { ...DEFAULT_SERVICES, ...overrides };
  const jobs = new Map();
  let importOwner = null;

  async function inspect(payload, signal, progress) {
    const files = fileList(payload.files), metadata = [], previewRows = [], headers = [], headerSet = new Set();
    const messages = boundedMessages();
    for (let index = 0; index < files.length; index++) {
      checkAbort(signal);
      const file = files[index];
      progress({ phase:'inspect',fileIndex:index+1,fileCount:files.length,name:file.name,loaded:0,total:file.size,rows:0 },true);
      const result = await services.inspectCSV(file,{ signal,onProgress:value => progress({ phase:value.phase || 'inspect',fileIndex:index+1,fileCount:files.length,name:file.name,loaded:value.bytesRead || 0,total:value.totalBytes ?? file.size,rows:value.rowsRead || 0 }) });
      checkAbort(signal);
      for (const header of result.headers) if (!headerSet.has(header)) { headerSet.add(header); headers.push(header); }
      previewRows.push(...result.previewRows.slice(0,5).map(row => ({ ...row,__sourceName:file.name,__sourceIndex:index })));
      const warnings = (result.warnings || []).slice(0,WARNING_LIMIT).map(String);
      warnings.forEach(value => messages.warn(`${file.name}: ${value}`));
      metadata.push({ name:file.name,size:file.size,headers:[...result.headers],delimiter:result.delimiter,encoding:result.encoding,warnings });
      progress({ phase:'inspect',fileIndex:index+1,fileCount:files.length,name:file.name,loaded:file.size,total:file.size,rows:result.previewRows.length },true);
    }
    return { headers,rows:previewRows,files:metadata,warnings:messages.warnings };
  }

  async function seedLegacy(session, legacy, sources, signal, progress, importedAt) {
    if (!legacy?.records?.length) return 0;
    if (!Array.isArray(legacy.records) || !Array.isArray(legacy.sources || [])) throw new TypeError('Los antecedentes anteriores no tienen el formato esperado.');
    if (session.previous) throw new Error('Ya existe un archivo de antecedentes activo. Recupera ese conjunto antes de incorporar el histórico anterior.');
    const declared = new Map((legacy.sources || []).map(source => [source.signature || source.sourceId || source.id,source]));
    const staged = new Map();
    let processed = 0, inserted = 0;
    for (let start = 0; start < legacy.records.length; start += BATCH_SIZE) {
      checkAbort(signal);
      const batch = validateRecords(legacy.records.slice(start,start+BATCH_SIZE)), bySource = new Map();
      for (const record of batch) { if (!bySource.has(record.sourceId)) bySource.set(record.sourceId,[]); bySource.get(record.sourceId).push(record); }
      for (const [sourceId,records] of bySource) {
        let entry = staged.get(sourceId);
        if (!entry) {
          const storageId = crypto.randomUUID(); session.storageIds.push(storageId);
          entry = { storageId,accumulator:createCoverageAccumulator(),rows:0,accepted:0 };
          staged.set(sourceId,entry);
        }
        entry.rows += records.length;
        const result = await services.stageArchiveRecords(session,entry.storageId,records);
        checkAbort(signal);
        entry.accumulator.add(result.records); entry.accepted += result.records.length; inserted += result.records.length;
      }
      processed += batch.length;
      progress({ phase:'migration',fileIndex:0,fileCount:0,name:'Antecedentes existentes',loaded:processed,total:legacy.records.length,rows:processed });
    }
    for (const [sourceId,entry] of staged) if (entry.accepted) {
      const previous = declared.get(sourceId) || {};
      sources.push({ ...previous,name:String(previous.name || 'Antecedentes anteriores'),signature:sourceId,storageId:entry.storageId,
        rows:Math.max(entry.rows,count(previous.rows)),accepted:entry.accepted,importedAt:previous.importedAt || importedAt,coverage:entry.accumulator.snapshot() });
    }
    return inserted;
  }

  async function importFiles(payload, job, progress) {
    const signal = job.controller.signal, files = fileList(payload.files), mode = payload.mode === 'replace' ? 'replace' : 'append';
    const supplied = Array.isArray(payload.inspections) ? payload.inspections : payload.inspections?.files || [];
    const branchOverrides = payload.branchOverrides || {};
    for (const value of Object.values(branchOverrides)) if (value && !BRANCH_IDS.has(value)) throw new Error('Selecciona una sucursal válida para cada archivo.');
    const importedAt = new Date().toISOString(), messages = boundedMessages(), stats = emptyStats();
    let session = null, committed = false;
    try {
      checkAbort(signal);
      session = await services.beginArchiveImport({mode});
      const sources = mode === 'append' ? [...session.existingSources] : [];
      const migratedRows = mode === 'append' ? await seedLegacy(session,payload.legacy,sources,signal,progress,importedAt) : 0;
      const known = new Set(sources.map(source => source.signature));
      let skippedFiles = 0;
      for (let index = 0; index < files.length; index++) {
        checkAbort(signal);
        const file = files[index];
        const sendFile = (phase,value = {},force = false) => progress({ phase,fileIndex:index+1,fileCount:files.length,name:file.name,loaded:value.bytesRead || 0,total:value.totalBytes ?? file.size,rows:stats.input },force);
        sendFile('hash',{},true);
        const signature = await services.hashFile(file,{signal,onProgress:value => sendFile('hash',value)});
        checkAbort(signal);
        if (known.has(signature)) { skippedFiles++; messages.warn(`${file.name}: el archivo ya está incorporado y se omitió.`); sendFile('skip',{bytesRead:file.size},true); continue; }
        let inspection = inspectionFor(supplied[index],file);
        if (!inspection) inspection = await services.inspectCSV(file,{signal,onProgress:value => sendFile(value.phase || 'inspect',value)});
        for (const warning of inspection.warnings || []) messages.warn(`${file.name}: ${warning}`);
        const mapping = payload.mapping || services.inferMapping(inspection.headers);
        const accumulator = createCoverageAccumulator();
        let storageId = null, fileRows = 0, fileAccepted = 0, fileConflicts = 0;
        for await (const batch of services.streamCSV(file,{delimiter:inspection.delimiter,encoding:inspection.encoding,signal,batchSize:BATCH_SIZE,onProgress:value => sendFile('import',value)})) {
          checkAbort(signal);
          for (const row of batch.rows) { row.__sourceId = signature; row.__sourceName = file.name; }
          const normalized = services.normalizeRows(batch.rows,mapping,{sourceId:signature,quantityIsKg:!!mapping.quantityIsKg,branchOverride:branchOverrides[index] || undefined,maxIssues:ISSUE_LIMIT});
          fileRows += normalized.stats.input;
          for (const key of ['input','rejected','excluded','duplicates','issueCount']) stats[key] += count(normalized.stats[key]);
          messages.addIssues(normalized.issues);
          if (normalized.records.length) {
            const records = validateRecords(normalized.records);
            if (!storageId) { storageId = crypto.randomUUID(); session.storageIds.push(storageId); }
            const stored = await services.stageArchiveRecords(session,storageId,records);
            checkAbort(signal);
            accumulator.add(stored.records);
            fileAccepted += stored.records.length; stats.accepted += stored.records.length;
            stats.duplicates += count(stored.duplicates); stats.conflicts += count(stored.conflicts); fileConflicts += count(stored.conflicts);
            stats.missingKg += stored.records.filter(record => record.kg == null).length;
            stats.missingAmount += stored.records.filter(record => record.amount == null).length;
            stats.missingHour += stored.records.filter(record => record.hour == null).length;
          }
          sendFile('import',{bytesRead:batch.bytesRead,totalBytes:file.size});
        }
        if (fileConflicts) messages.warn(`${file.name}: ${fileConflicts} renglones con identidad conflictiva conservaron el registro existente.`);
        if (fileAccepted) {
          sources.push({ name:file.name,size:file.size,headers:[...inspection.headers],delimiter:inspection.delimiter,encoding:inspection.encoding,
            warnings:(inspection.warnings || []).slice(0,WARNING_LIMIT),signature,storageId,rows:fileRows,accepted:fileAccepted,importedAt,coverage:accumulator.snapshot() });
          known.add(signature);
        } else messages.warn(`${file.name}: no incorporó registros utilizables y no se marcó como archivo cargado.`);
        sendFile('import',{bytesRead:file.size},true);
      }
      checkAbort(signal);
      if (!stats.accepted && !migratedRows) {
        await services.abortArchiveImport(session); session = null;
        if (skippedFiles === files.length && mode === 'append') return await services.getActiveArchive();
        throw new Error('No se incorporaron registros utilizables. Los antecedentes anteriores se conservaron.');
      }
      const previousContext = session.previous?.calendar || [];
      const context = contextOf(payload.calendar ?? previousContext,payload.filters);
      const metadata = { id:session.id,version:2,sources,history:summarizeArchiveSources(sources),lastImport:{stats,issues:messages.issues,warnings:messages.warnings},importedAt,...context,
        ...(migratedRows ? { migratedRows } : {}) };
      checkAbort(signal);
      progress({phase:'commit',fileIndex:files.length,fileCount:files.length,name:'Antecedentes',loaded:stats.input,total:stats.input,rows:stats.input},true);
      job.committing = true;
      const result = await services.commitArchiveImport(session,metadata);
      committed = true;
      return result;
    } catch (error) {
      if (session && !committed) {
        try { await services.abortArchiveImport(session); }
        catch { const failure = new Error(`${error.message || 'No se pudo completar la importación.'} La limpieza temporal no pudo concluir; el conjunto anterior sigue activo.`); failure.name = error.name || 'Error'; throw failure; }
      }
      throw error;
    }
  }

  async function exportArchive(payload, signal, progress) {
    const active = await services.getActiveArchive();
    if (!active) throw new Error('No hay antecedentes archivados para respaldar.');
    const context = contextOf(payload.calendar ?? active.calendar ?? [],payload.filters ?? active.filters);
    const parts = [new Blob([JSON.stringify({format:'granjita-archive',version:2,metadata:active,...context})+'\n'],{type:'application/x-ndjson;charset=utf-8'})];
    let rows = 0;
    for await (const batch of services.iterateArchiveRecords(active,{batchSize:BATCH_SIZE,signal})) {
      checkAbort(signal);
      parts.push(new Blob(batch.map(record => JSON.stringify(record)+'\n'),{type:'application/x-ndjson;charset=utf-8'}));
      rows += batch.length;
      progress({phase:'export',fileIndex:0,fileCount:active.sources.length,name:'Respaldo de antecedentes',loaded:rows,total:active.history.summary.rows,rows});
    }
    checkAbort(signal);
    if (rows !== active.history.summary.rows) throw new Error('El archivo no coincide con sus metadatos. No se generó un respaldo parcial.');
    progress({phase:'export',fileIndex:active.sources.length,fileCount:active.sources.length,name:'Respaldo completo',loaded:rows,total:rows,rows},true);
    return new Blob(parts,{type:'application/x-ndjson;charset=utf-8'});
  }

  async function restoreArchive(payload, job, progress) {
    const file = payload.file, signal = job.controller.signal, importedAt = new Date().toISOString();
    let session = null, committed = false, header = null, batch = [], rows = 0, loaded = 0;
    const flush = async () => {
      if (!batch.length) return;
      const records = validateRecords(batch); batch = [];
      const grouped = new Map();
      for (const record of records) {
        if (!header.sources.has(record.sourceId)) throw new Error('El respaldo contiene registros de un origen no declarado.');
        if (!grouped.has(record.sourceId)) grouped.set(record.sourceId,[]);
        grouped.get(record.sourceId).push(record);
      }
      for (const [sourceId,selected] of grouped) {
        checkAbort(signal);
        const entry = header.sources.get(sourceId);
        if (!entry.storageId) { entry.storageId = crypto.randomUUID(); session.storageIds.push(entry.storageId); }
        const result = await services.stageArchiveRecords(session,entry.storageId,selected);
        if (result.records.length !== selected.length || count(result.duplicates) || count(result.conflicts)) throw new Error('El respaldo contiene identidades de venta repetidas o conflictivas.');
        entry.rows += result.records.length; entry.accumulator.add(result.records); rows += result.records.length;
      }
      progress({phase:'restore',fileIndex:1,fileCount:1,name:String(file?.name || 'Respaldo JSONL'),loaded,total:file.size,rows});
    };
    try {
      for await (const item of backupLines(file,signal)) {
        loaded = item.loaded;
        let value;
        try { value = JSON.parse(item.line); } catch { throw new Error(`No se pudo interpretar la línea ${item.number} del respaldo JSONL.`); }
        if (!header) { header = backupHeader(value); session = await services.beginArchiveImport({mode:'replace'}); }
        else { batch.push(value); if (batch.length >= BATCH_SIZE) await flush(); }
      }
      if (!header) throw new Error('El respaldo está vacío.');
      await flush(); checkAbort(signal);
      if (rows !== header.expected) throw new Error('El respaldo está incompleto o sus cifras no coinciden. Se conservaron los antecedentes anteriores.');
      const sources = [];
      for (const entry of header.sources.values()) {
        if (entry.expected !== undefined && entry.rows !== entry.expected) throw new Error('El respaldo no coincide con los registros declarados por archivo.');
        if (entry.rows > entry.source.rows) throw new Error('El respaldo contiene más registros que los declarados por su archivo de origen.');
        if (entry.rows) sources.push({...entry.source,storageId:entry.storageId,accepted:entry.rows,coverage:entry.accumulator.snapshot()});
      }
      const metadata = {id:session.id,version:2,sources,history:summarizeArchiveSources(sources),...header.context,importedAt,
        lastImport:{stats:{...emptyStats(),input:rows,accepted:rows},issues:[],warnings:['Respaldo JSONL restaurado y cobertura recalculada a partir de sus registros.']}};
      checkAbort(signal);
      progress({phase:'commit',fileIndex:1,fileCount:1,name:'Restauración de antecedentes',loaded:file.size,total:file.size,rows},true);
      job.committing = true;
      const active = await services.commitArchiveImport(session,metadata); committed = true;
      return active;
    } catch (error) {
      if (session && !committed) {
        try { await services.abortArchiveImport(session); }
        catch { const failure = new Error(`${error.message || 'No se pudo restaurar el respaldo.'} La limpieza temporal no pudo concluir; el conjunto anterior sigue activo.`); failure.name = error.name || 'Error'; throw failure; }
      }
      throw error;
    }
  }

  return async function handleWorkerRequest(message, post = () => {}) {
    const id = message?.id, command = message?.command, payload = message?.payload || {};
    if (command === 'cancel') {
      const target = jobs.get(payload.targetId), cancelled = !!target && !target.committing;
      if (cancelled) target.controller.abort();
      post({id,type:'result',result:{targetId:payload.targetId,cancelled}});
      return;
    }
    if ((typeof id !== 'string' && typeof id !== 'number') || (typeof id === 'number' && !Number.isFinite(id)) || jobs.has(id)) {
      post({id:id ?? null,type:'error',error:{name:'Error',message:'La solicitud de antecedentes no es válida.'}}); return;
    }
    const job = {controller:new AbortController(),committing:false};
    jobs.set(id,job);
    const progress = makeProgress(id,post);
    let ownsImport = false;
    try {
      let result;
      if (command === 'inspect') result = await inspect(payload,job.controller.signal,progress);
      else if (command === 'import' || command === 'restore') {
        if (importOwner !== null) throw new Error('Ya hay una importación en curso. Espera a que termine o cancélala.');
        importOwner = id; ownsImport = true;
        result = command === 'import' ? await importFiles(payload,job,progress) : await restoreArchive(payload,job,progress);
      } else if (command === 'active') result = await services.getActiveArchive();
      else if (command === 'coverage') {
        const active = await services.getActiveArchive();
        result = summarizeArchiveSources(active?.sources || [],{year:payload.year ?? 'all',branch:payload.branch ?? 'all'});
      } else if (command === 'sales-rotation') {
        const active=await services.getActiveArchive();
        if (!active) throw new Error('No hay antecedentes archivados para consultar.');
        const cutoff=active.history?.branches?.find(item=>item.branch===payload.branch)?.last;
        const rotation=createRotationSummary(payload.branch,{cutoff,windowDays:payload.windowDays});
        await services.scanArchiveRecords(active,rotation.filters,rotation.visit,{signal:job.controller.signal,
          onProgress:value=>progress({phase:'rotation',rows:value.matched})});
        checkAbort(job.controller.signal);
        result=rotation.finish();
      } else if (command === 'sales-comparison') {
        const active = await services.getActiveArchive();
        if (!active) throw new Error('No hay antecedentes archivados para consultar.');
        const comparison = createSalesComparison(payload.filters);
        let processed=0;
        for (const filters of comparison.archiveRanges) {
          let scanned=0;
          await services.scanArchiveRecords(active,filters,comparison.visit,{signal:job.controller.signal,onProgress:value=>{
            scanned=value.scanned;
            progress({phase:'comparison',rows:processed+scanned});
          }});
          processed+=scanned;
        }
        checkAbort(job.controller.signal);
        result = comparison.finish();
      } else if (command === 'sales-summary') {
        const active = await services.getActiveArchive();
        if (!active) throw new Error('No hay antecedentes archivados para consultar.');
        const summary = createSalesSummary(payload.calendar ?? active.calendar ?? [],payload.filters);
        await services.scanArchiveRecords(active,payload.filters || {},summary.visit,{signal:job.controller.signal,
          onProgress:value => progress({phase:'query',rows:value.matched})});
        checkAbort(job.controller.signal);
        result = summary.finish();
      } else if (command === 'query') {
        const limit = payload.limit ?? QUERY_LIMIT;
        if (!Number.isInteger(limit) || limit < 1 || limit > QUERY_LIMIT) throw new Error(`Selecciona un límite de consulta entre 1 y ${QUERY_LIMIT.toLocaleString('es-MX')} registros.`);
        const active = await services.getActiveArchive();
        if (!active) throw new Error('No hay antecedentes archivados para consultar.');
        const records = await services.queryArchiveRecords(active,payload.filters || {},{limit,signal:job.controller.signal,onProgress:value => progress({phase:'query',fileIndex:value.completedSources || 0,fileCount:value.totalSources ?? active.sources.length,name:'Consulta del histórico',loaded:value.scanned ?? value.rowsRead ?? 0,total:active.history.summary.rows,rows:value.matched || 0})});
        checkAbort(job.controller.signal);
        if (records.length > limit) throw new Error('La consulta supera el límite seleccionado. Filtra por sucursal, producto o fechas para analizarla completa.');
        result = services.analyze(records,payload.calendar ?? active.calendar ?? [],payload.filters || {});
      } else if (command === 'order-days' || command === 'order-hours') {
        const {dates,branch,archiveId,codes=[]} = payload;
        const hourly = command === 'order-hours';
        if (!BRANCH_IDS.has(branch) || !Array.isArray(dates) || dates.length > (hourly?8:62) ||
          !Array.isArray(codes) || codes.length > 24 || codes.some(code => typeof code !== 'string') ||
          dates.some(date => typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date))) throw new Error('Selección de fechas inválida.');
        const active = await services.getActiveArchive();
        if (!active || archiveId && active.id !== archiveId) throw new Error('Cambió el histórico activo. Vuelve a consultar.');
        result = [];
        const profile = {codes,rows:Array(24).fill(0),products:new Map()};
        for (const date of new Set(dates)) {
          checkAbort(job.controller.signal);
          const rows = await services.queryArchiveRecords(active,{branch,start:date,end:date},{signal:job.controller.signal});
          if (rows.length) {
            if (hourly) accumulateOrderHours(rows,profile);
            if (hourly) result.push(date);
            else {
              const summary = summarizeOrderDay(rows);
              if (payload.totalsOnly) delete summary.items;
              result.push({date,...summary});
            }
          }
          progress({phase:'order-days',loaded:result.length,total:dates.length},true);
        }
        if (hourly) result = {dates:result,rows:profile.rows,products:[...profile.products.values()]};
      } else if (command === 'export') result = await exportArchive(payload,job.controller.signal,progress);
      else if (command === 'clear') {
        if (importOwner !== null) throw new Error('Espera a que termine la importación o cancélala antes de cambiar el conjunto activo.');
        await services.clearActiveArchive(); result = null;
      } else throw new Error('El comando de antecedentes no está disponible.');
      post({id,type:'result',result});
    } catch (error) {
      post({id,type:'error',error:{message:String(error?.message || 'No se pudo completar la operación.'),name:String(error?.name || 'Error')}});
    } finally {
      jobs.delete(id);
      if (ownsImport && importOwner === id) importOwner = null;
    }
  };
}

export const handleWorkerRequest = createArchiveWorkerHandler();
if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof self.document === 'undefined') {
  self.onmessage = event => {
    if(event.data?.command==='initialize-notes'){useNotesArchive();return;}
    void handleWorkerRequest(event.data,message => self.postMessage(message));
  };
}
