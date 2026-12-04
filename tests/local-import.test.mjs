import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { MAX_LOCAL_FILE_BYTES, LocalImportError, resolveLocalFile, readLocalFile } from '../src/local-import.mjs';
import { createRequestHandler, createLocalServer, parsePort } from '../server.mjs';

const PROJECT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const WORKSPACE = path.dirname(PROJECT);
let fixture, allowed, project, csvPath, csvBytes;

before(async () => {
  const parent = path.join(WORKSPACE, 'tmp');
  await fs.mkdir(parent, { recursive:true });
  fixture = await fs.mkdtemp(path.join(parent, 'granjita-local-import-'));
  allowed = path.join(fixture, 'allowed');
  project = path.join(allowed, 'app');
  await fs.mkdir(project, { recursive:true });
  csvPath = path.join(allowed, 'ventas_á.csv');
  csvBytes = Buffer.from('fecha,sucursal,kilos,importe\n2026-01-02,Corralito,12,240\n');
  await fs.writeFile(csvPath, csvBytes);
  await fs.writeFile(path.join(allowed, 'datos.TSV'), 'fecha\tkilos\n2026-01-02\t3\n');
  await fs.writeFile(path.join(allowed, 'libro.xlsx'), Buffer.from([0x50,0x4b,3,4,10,20]));
  await fs.writeFile(path.join(allowed, 'libro.xls'), Buffer.from([0xd0,0xcf,0x11,0xe0]));
  await fs.writeFile(path.join(allowed, 'notas.txt'), 'No permitido');
  await fs.writeFile(path.join(allowed, 'limite.csv'), Buffer.alloc(32, 65));
  await fs.writeFile(path.join(fixture, 'fuera.csv'), 'No debe leerse');
  await fs.mkdir(path.join(allowed, 'carpeta.csv'));
  await fs.mkdir(path.join(allowed, '.resguardo'));
  await fs.writeFile(path.join(allowed, '.resguardo', 'oculto.csv'), 'No debe leerse');
  await fs.writeFile(path.join(project, 'index.html'), '<!doctype html><title>Prueba local</title>');
});

after(async () => {
  // Delete only the unique fixture created by this test, never its parent.
  const target = path.resolve(fixture);
  const relative = path.relative(path.resolve(WORKSPACE), target);
  assert(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
  assert(path.basename(target).startsWith('granjita-local-import-'));
  await fs.rm(target, { recursive:true, force:true });
});

async function rejectsStatus(operation, status) {
  await assert.rejects(operation, error => error instanceof LocalImportError && error.status === status && !error.message.includes(allowed));
}

test('read-only helper accepts workspace-relative and quoted absolute paths without changing bytes', async () => {
  const before = await fs.readFile(csvPath);
  const relative = await readLocalFile('ventas_á.csv', { workspaceRoot:allowed });
  const absolute = await readLocalFile(`"${csvPath}"`, { workspaceRoot:allowed });
  assert.deepEqual(relative.bytes, csvBytes);
  assert.deepEqual(absolute.bytes, csvBytes);
  assert.equal(absolute.filename, 'ventas_á.csv');
  assert.equal(absolute.type, 'text/csv');
  assert.equal(absolute.size, csvBytes.length);
  assert.deepEqual(await fs.readFile(csvPath), before);
});

test('helper preserves allowed formats and case-insensitive extensions', async () => {
  for (const [name, type] of [['datos.TSV','text/tab-separated-values'],['libro.xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],['libro.xls','application/vnd.ms-excel']]) {
    const file = await readLocalFile(name, { workspaceRoot:allowed });
    assert.equal(file.type, type);
    assert(file.bytes.length > 0);
  }
  assert.equal(MAX_LOCAL_FILE_BYTES, 64 * 1024 * 1024);
});

test('helper rejects traversal, outside files, UNC, URLs and alternate streams', async () => {
  for (const input of ['../fuera.csv', path.join(fixture, 'fuera.csv'), '\\\\equipo\\compartido\\ventas.csv', '//equipo/ventas.csv', 'ventas_á.csv:stream.xlsx']) {
    await rejectsStatus(() => resolveLocalFile(input, { workspaceRoot:allowed }), 403);
  }
  await rejectsStatus(() => resolveLocalFile('https://example.com/ventas.csv', { workspaceRoot:allowed }), 400);
});

test('helper rejects hidden/protected components even when followed by traversal', async () => {
  for (const name of ['.git','.codex','.agents','.aws','.resguardo']) {
    await rejectsStatus(() => resolveLocalFile(path.join(name, 'oculto.csv'), { workspaceRoot:allowed }), 403);
    await rejectsStatus(() => resolveLocalFile(`${name}${path.sep}..${path.sep}ventas_á.csv`, { workspaceRoot:allowed }), 403);
  }
});

test('helper rejects malformed paths, directories, unsupported types and missing files', async () => {
  for (const input of [null, 42, '', '   ', 'ventas\0.csv', 'ventas\n.csv']) await rejectsStatus(() => resolveLocalFile(input, { workspaceRoot:allowed }), 400);
  await rejectsStatus(() => resolveLocalFile('notas.txt', { workspaceRoot:allowed }), 415);
  await rejectsStatus(() => resolveLocalFile('carpeta.csv', { workspaceRoot:allowed }), 415);
  await rejectsStatus(() => resolveLocalFile('ausente.csv', { workspaceRoot:allowed }), 404);
});

test('file-size limits are applied before returning content', async () => {
  await rejectsStatus(() => readLocalFile('limite.csv', { workspaceRoot:allowed, maxBytes:31 }), 413);
  const file = await readLocalFile('limite.csv', { workspaceRoot:allowed, maxBytes:32 });
  assert.equal(file.bytes.length, 32);
  await assert.rejects(() => resolveLocalFile('limite.csv', { workspaceRoot:allowed, maxBytes:MAX_LOCAL_FILE_BYTES + 1 }), TypeError);
});

test('canonical symlink resolution cannot escape the allowed root or reach a hidden folder', async t => {
  const outsideLink = path.join(allowed, 'enlace-exterior');
  const hiddenLink = path.join(allowed, 'enlace-interno');
  try {
    await fs.symlink(fixture, outsideLink, process.platform === 'win32' ? 'junction' : 'dir');
    await fs.symlink(path.join(allowed, '.resguardo'), hiddenLink, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (['EPERM','EACCES','ENOTSUP','EINVAL'].includes(error.code)) { t.skip('El entorno no permite crear enlaces simbólicos para esta prueba.'); return; }
    throw error;
  }
  await rejectsStatus(() => resolveLocalFile(path.join('enlace-exterior', 'fuera.csv'), { workspaceRoot:allowed }), 403);
  await rejectsStatus(() => resolveLocalFile(path.join('enlace-interno', 'oculto.csv'), { workspaceRoot:allowed }), 403);
});

function request({ method='POST', url='/api/local-file', body=JSON.stringify({ path:'ventas_á.csv' }), headers={}, remoteAddress='127.0.0.1', localPort=4173 } = {}) {
  const req = Readable.from([Buffer.isBuffer(body) ? body : Buffer.from(body)]);
  req.method = method; req.url = url;
  req.headers = { host:'localhost:4173', origin:'http://localhost:4173', 'sec-fetch-site':'same-origin', 'content-type':'application/json', ...headers };
  for (const [key, value] of Object.entries(req.headers)) if (value === undefined) delete req.headers[key];
  req.socket = { remoteAddress, localPort };
  return req;
}

class Response {
  constructor() { this.statusCode = null; this.headers = {}; this.body = Buffer.alloc(0); }
  writeHead(status, headers) { this.statusCode = status; this.headers = Object.fromEntries(Object.entries(headers || {}).map(([key,value]) => [key.toLowerCase(),value])); }
  end(value) { this.body = value == null ? Buffer.alloc(0) : Buffer.from(value); this.finished = true; }
}

async function call(options = {}, handlerOptions = {}) {
  const res = new Response();
  await createRequestHandler({ projectRoot:project, workspaceRoot:allowed, ...handlerOptions })(request(options), res);
  assert.equal(res.finished, true);
  return res;
}

test('local API returns raw bytes and safe UTF-8 filename headers without CORS', async () => {
  const res = await call();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, csvBytes);
  assert.equal(res.headers['content-type'], 'text/csv');
  assert.equal(decodeURIComponent(res.headers['x-granjita-filename']), 'ventas_á.csv');
  assert.match(res.headers['content-disposition'], /filename\*=UTF-8''ventas_%C3%A1\.csv/);
  assert.equal(res.headers['access-control-allow-origin'], undefined);
  assert.equal(res.headers['cache-control'], 'no-store');
});

test('API blocks cross-origin, cross-site, invalid Host and non-loopback requests', async () => {
  const cases = [
    { headers:{ origin:'https://example.com' } },
    { headers:{ origin:'http://localhost:9999' } },
    { headers:{ origin:'null' } },
    { headers:{ 'sec-fetch-site':'cross-site' } },
    { headers:{ 'sec-fetch-site':'same-site' } },
    { headers:{ host:'example.com:4173' } },
    { headers:{ host:'localhost:9999' } },
    { remoteAddress:'192.168.1.10' },
  ];
  for (const input of cases) {
    const res = await call(input);
    assert.equal(res.statusCode, 403);
    assert.equal(typeof JSON.parse(res.body).error, 'string');
    assert.equal(res.headers['access-control-allow-origin'], undefined);
  }
});

test('API enforces POST and JSON, including an actual 4 KiB body limit', async () => {
  const cases = [
    [{ method:'GET' },405],
    [{ method:'OPTIONS' },405],
    [{ headers:{ 'content-type':'text/plain' } },415],
    [{ headers:{ 'content-encoding':'gzip' } },415],
    [{ body:'{' },400],
    [{ body:'[]' },400],
    [{ body:'null' },400],
    [{ body:'{}' },400],
    [{ body:'{"path":12}' },400],
    [{ body:JSON.stringify({ path:'x'.repeat(5000) }) },413],
    [{ headers:{ 'content-length':'5000' } },413],
  ];
  for (const [input, status] of cases) {
    const res = await call(input);
    assert.equal(res.statusCode, status);
    const value = JSON.parse(res.body);
    assert.equal(typeof value.error, 'string');
    assert(!value.error.includes(allowed));
  }
});

test('API file errors remain JSON without exposing the full requested path', async () => {
  const tooLarge = await call({ body:JSON.stringify({ path:'limite.csv' }) }, { maxFileBytes:16 });
  assert.equal(tooLarge.statusCode, 413);
  const outside = await call({ body:JSON.stringify({ path:path.join(fixture,'fuera.csv') }) });
  assert.equal(outside.statusCode, 403);
  const missing = await call({ body:JSON.stringify({ path:'ausente.csv' }) });
  assert.equal(missing.statusCode, 404);
  for (const res of [tooLarge,outside,missing]) {
    const error = JSON.parse(res.body).error;
    assert(!error.includes(fixture));
    assert(!error.includes('ausente.csv'));
  }
});

test('ordinary local static GET and HEAD remain available', async () => {
  const get = await call({ method:'GET', url:'/' });
  assert.equal(get.statusCode, 200);
  assert.match(get.body.toString(), /Prueba local/);
  const head = await call({ method:'HEAD', url:'/' });
  assert.equal(head.statusCode, 200);
  assert.equal(head.body.length, 0);
  assert(Number(head.headers['content-length']) > 0);
  const missing = await call({ method:'GET', url:'/ausente.js' });
  assert.equal(missing.statusCode, 404);
  const hidden = await call({ method:'GET', url:'/.codex/datos.csv' });
  assert.equal(hidden.statusCode, 403);
});

test('port can be selected without starting a server; importing the server has no listener', () => {
  assert.equal(parsePort([], {}), 4173);
  assert.equal(parsePort([], { PORT:'4200' }), 4200);
  assert.equal(parsePort(['--port','4321'], { PORT:'4200' }), 4321);
  assert.equal(parsePort(['--port=0'], {}), 0);
  for (const args of [['--port'],['--port=-1'],['--port=65536'],['--otro']]) assert.throws(() => parsePort(args, {}));
  const server = createLocalServer({ projectRoot:project, workspaceRoot:allowed });
  assert.equal(server.listening, false);
});
