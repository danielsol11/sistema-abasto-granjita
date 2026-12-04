import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalImportError, readLocalFile } from './src/local-import.mjs';

const PROJECT_ROOT = path.dirname(fileURLToPath(import.meta.url));
const JSON_LIMIT = 4 * 1024;
const MIME = Object.freeze({ '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.mjs':'text/javascript; charset=utf-8', '.svg':'image/svg+xml', '.json':'application/json; charset=utf-8', '.txt':'text/plain; charset=utf-8' });

function jsonError(res, status, message, extra = {}) {
  const data = Buffer.from(JSON.stringify({ error:message }));
  res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8', 'Content-Length':data.length, 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff', 'Cross-Origin-Resource-Policy':'same-origin', ...extra });
  res.end(data);
}

function loopback(address) {
  return address === '::1' || address === '::ffff:127.0.0.1' || /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(address || '');
}

function localHost(req) {
  if (!loopback(req.socket?.remoteAddress)) throw new LocalImportError(403, 'Esta función solo está disponible desde esta computadora.');
  if (typeof req.headers.host !== 'string') throw new LocalImportError(403, 'El origen de la solicitud no está permitido.');
  let host;
  try { host = new URL(`http://${req.headers.host}`); }
  catch { throw new LocalImportError(403, 'El origen de la solicitud no está permitido.'); }
  const hostname = host.hostname.replace(/^\[|\]$/g, '');
  if (!['localhost','127.0.0.1','::1'].includes(hostname) || host.username || host.password || host.pathname !== '/' || host.search || host.hash) throw new LocalImportError(403, 'El origen de la solicitud no está permitido.');
  const port = Number(host.port || 80);
  if (Number.isInteger(req.socket?.localPort) && port !== req.socket.localPort) throw new LocalImportError(403, 'El origen de la solicitud no está permitido.');
  return host.origin;
}

function sameOrigin(req, expectedOrigin) {
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== expectedOrigin) throw new LocalImportError(403, 'La carga por ruta debe solicitarse desde el sistema local.');
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && !['same-origin','none'].includes(String(site).toLowerCase())) throw new LocalImportError(403, 'La carga por ruta debe solicitarse desde el sistema local.');
}

function readJsonBody(req) {
  const contentType = String(req.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') throw new LocalImportError(415, 'Envía la ruta con formato JSON.');
  const encoding = req.headers['content-encoding'];
  if (encoding !== undefined && String(encoding).toLowerCase() !== 'identity') throw new LocalImportError(415, 'La solicitud no admite contenido comprimido.');
  if (req.headers['content-length'] !== undefined) {
    const length = Number(req.headers['content-length']);
    if (!Number.isSafeInteger(length) || length < 0) throw new LocalImportError(400, 'La solicitud no es válida.');
    if (length > JSON_LIMIT) { req.resume?.(); throw new LocalImportError(413, 'La solicitud supera el límite permitido.'); }
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0, settled = false;
    const cleanup = () => { req.removeListener('data', onData); req.removeListener('end', onEnd); req.removeListener('aborted', onAborted); };
    const fail = error => { if (settled) return; settled = true; cleanup(); req.resume?.(); reject(error); };
    const onData = value => {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      total += chunk.length;
      if (total > JSON_LIMIT) return fail(new LocalImportError(413, 'La solicitud supera el límite permitido.'));
      chunks.push(chunk);
    };
    const onEnd = () => {
      if (settled) return;
      settled = true; cleanup();
      try {
        const text = new TextDecoder('utf-8', { fatal:true }).decode(Buffer.concat(chunks, total));
        const value = JSON.parse(text);
        if (!value || Array.isArray(value) || typeof value !== 'object' || typeof value.path !== 'string') throw new Error('invalid');
        resolve(value);
      } catch { reject(new LocalImportError(400, 'Envía un objeto JSON con una ruta de archivo válida.')); }
    };
    const onError = () => fail(new LocalImportError(400, 'No se pudo recibir la solicitud.'));
    const onAborted = () => fail(new LocalImportError(400, 'La solicitud se interrumpió.'));
    req.on('data', onData); req.on('end', onEnd); req.once('error', onError); req.on('aborted', onAborted);
  });
}

function filenameHeaders(filename) {
  const encoded = encodeURIComponent(filename);
  const rfc5987 = encoded.replace(/[!'()*]/g, value => `%${value.charCodeAt(0).toString(16).toUpperCase()}`);
  const ascii = filename.replace(/[^\x20-\x7E]|["\\]/g, '_').slice(0, 180) || 'ventas.csv';
  return { 'X-Granjita-Filename':encoded, 'Content-Disposition':`attachment; filename="${ascii}"; filename*=UTF-8''${rfc5987}` };
}

function inside(root, file) {
  const relative = path.relative(root, file);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function serveStatic(req, res, projectRoot, pathname) {
  if (!['GET','HEAD'].includes(req.method)) return jsonError(res, 405, 'Método no permitido.', { Allow:'GET, HEAD' });
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  if (relative.split(/[\\/]+/).some(part => part.startsWith('.'))) return jsonError(res, 403, 'Acceso no permitido.');
  const root = path.resolve(projectRoot), file = path.resolve(root, relative);
  if (!inside(root, file)) return jsonError(res, 403, 'Acceso no permitido.');
  try {
    const [realRoot, realFile] = await Promise.all([fs.realpath(root), fs.realpath(file)]);
    if (!inside(realRoot, realFile) || path.relative(realRoot, realFile).split(/[\\/]+/).some(part => part.startsWith('.'))) return jsonError(res, 403, 'Acceso no permitido.');
    const stat = await fs.stat(realFile);
    if (!stat.isFile()) return jsonError(res, 404, 'Archivo no encontrado.');
    const data = await fs.readFile(realFile);
    res.writeHead(200, { 'Content-Type':MIME[path.extname(realFile).toLowerCase()] || 'application/octet-stream', 'Content-Length':data.length, 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff', 'Cross-Origin-Resource-Policy':'same-origin' });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch { jsonError(res, 404, 'Archivo no encontrado.'); }
}

/** Importing this file never starts a server. */
export function createRequestHandler({ projectRoot = PROJECT_ROOT, workspaceRoot = path.dirname(projectRoot), maxFileBytes } = {}) {
  return async (req, res) => {
    try {
      const origin = localHost(req);
      if (typeof req.url !== 'string' || !req.url.startsWith('/')) return jsonError(res, 400, 'La solicitud no es válida.');
      let pathname;
      try { pathname = decodeURIComponent(new URL(req.url, origin).pathname); }
      catch { return jsonError(res, 400, 'La dirección solicitada no es válida.'); }
      if (pathname === '/api/local-file') {
        sameOrigin(req, origin);
        if (req.method !== 'POST') return jsonError(res, 405, 'Esta función requiere una solicitud POST.', { Allow:'POST' });
        const payload = await readJsonBody(req);
        const file = await readLocalFile(payload.path, { workspaceRoot, maxBytes:maxFileBytes });
        res.writeHead(200, { 'Content-Type':file.type, 'Content-Length':file.size, 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff', 'Cross-Origin-Resource-Policy':'same-origin', ...filenameHeaders(file.filename) });
        return res.end(file.bytes);
      }
      return await serveStatic(req, res, projectRoot, pathname);
    } catch (error) {
      if (error instanceof LocalImportError) return jsonError(res, error.status, error.message);
      return jsonError(res, 500, 'No se pudo completar la solicitud local.');
    }
  };
}

export function createLocalServer(options = {}) {
  const server = http.createServer(createRequestHandler(options));
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  return server;
}

export function parsePort(args = process.argv.slice(2), env = process.env) {
  let selection = env.PORT ?? '4173';
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--port') selection = args[++index];
    else if (arg.startsWith('--port=')) selection = arg.slice(7);
    else throw new Error('Usa --port seguido de un puerto válido.');
  }
  if (!/^\d+$/.test(String(selection ?? ''))) throw new Error('El puerto debe ser un número entre 0 y 65535.');
  const port = Number(selection);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('El puerto debe ser un número entre 0 y 65535.');
  return port;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const port = parsePort();
    const server = createLocalServer();
    server.on('error', () => { console.error('No se pudo iniciar el servidor local. Revisa si el puerto está ocupado.'); process.exitCode = 1; });
    server.listen(port, '127.0.0.1', () => console.log(`Local: http://127.0.0.1:${server.address().port}`));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
