import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const MODULE_ORDER = ['engine', 'files', 'storage', 'backup', 'charts', 'history', 'navigation', 'archive-client', 'operations', 'notes-view', 'inventory-view', 'operations-view', 'comparison-view', 'rotation-view', 'app'];
const WORKER_MODULES = ['engine', 'backup', 'csv-stream', 'archive-coverage', 'archive', 'operations', 'archive-worker'];
const LOCAL_IMPORTS = new Map([...MODULE_ORDER, ...WORKER_MODULES].map(name => [`./${name}.mjs`, `__granjita_${name.replaceAll('-', '_')}`]));

function inlineSource(source, tagName) {
  // HTML raw-text parsing ignores JavaScript/CSS quoting. Escaping only the
  // closing tag prevents an embedded string from ending its surrounding tag.
  return source.replace(new RegExp(`</${tagName}`, 'gi'), `<\\/${tagName}`);
}

function resolveBindings(specification, filename) {
  const parts = specification.split(',').map(part => part.trim()).filter(Boolean);
  return parts.map(part => {
    const match = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(part);
    if (!match) throw new Error(`Importación no compatible en ${filename}: ${part}`);
    return match[2] ? `${match[1]}: ${match[2]}` : match[1];
  }).join(', ');
}

function bundleModule(name, source) {
  const filename = `${name}.mjs`;
  const declarations = [];
  const exports = [];
  let code = source.replace(/^\s*import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"];?[ \t]*\r?$/gm, (_, bindings, specifier) => {
    const namespace = LOCAL_IMPORTS.get(specifier.split('?')[0]);
    if (!namespace) throw new Error(`Importación no local en ${filename}: ${specifier}`);
    declarations.push(`const { ${resolveBindings(bindings, filename)} } = ${namespace};`);
    return '';
  });
  if (/^[ \t]*import\b/m.test(code)) throw new Error(`Hay una importación no compatible en ${filename}.`);
  code = code.replace(/^([ \t]*)export[ \t]+((?:async[ \t]+)?(?:function\*?|class)|const|let|var)[ \t]+([\w$]+)/gm, (_, indent, kind, identifier) => {
    exports.push(identifier);
    return `${indent}${kind} ${identifier}`;
  });
  if (/^[ \t]*export\b/m.test(code)) throw new Error(`Hay una exportación no compatible en ${filename}.`);
  if (/\bimport\s*\(/.test(code) || /\bimport\.meta\b/.test(code)) throw new Error(`El módulo ${filename} requiere una carga de módulos no compatible con el archivo autónomo.`);

  const body = `'use strict';\n${declarations.join('\n')}\n${code.trim()}\n`;
  if (name === 'app') {
    if (exports.length) throw new Error('app.mjs no debe exportar una API en este empaquetado.');
    return { code: `/* ${filename} */\n(() => {\n${body}})();`, exports };
  }
  if (!exports.length) throw new Error(`El módulo ${filename} no exporta ninguna API.`);
  return {
    code: `/* ${filename} */\nconst ${LOCAL_IMPORTS.get('./'+filename)} = (() => {\n${body}\nreturn Object.freeze({ ${[...new Set(exports)].join(', ')} });\n})();`,
    exports,
  };
}

function replaceOnce(document, expression, replacement, description) {
  const matches = [...document.matchAll(new RegExp(expression.source, expression.flags.includes('g') ? expression.flags : `${expression.flags}g`))];
  if (matches.length !== 1) throw new Error(`Se esperaba una única referencia a ${description}; se encontraron ${matches.length}.`);
  return document.replace(expression, () => replacement);
}

function assertEmbeddedResources(document, css) {
  const markup = document
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '');
  const resourceTags = markup.match(/<(?:script|link|img|source|iframe|audio|video|object|embed)\b[^>]*>/gi) || [];
  for (const tag of resourceTags) {
    const value = /\b(?:src|href|data)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (value && !value.startsWith('data:') && !value.startsWith('#')) throw new Error(`Recurso sin incorporar en el HTML: ${value}`);
  }
  if (/@import\s/i.test(css)) throw new Error('El CSS conserva una importación externa.');
  for (const match of css.matchAll(/url\(\s*['"]?([^'"\)\s]+)['"]?\s*\)/gi)) {
    if (!match[1].startsWith('data:') && !match[1].startsWith('#')) throw new Error(`Recurso CSS sin incorporar: ${match[1]}`);
  }
  if (/<script\b[^>]*\bsrc\s*=/i.test(document)) throw new Error('Quedó un script externo.');
  if (/<script\b[^>]*\btype\s*=\s*['"]module['"]/i.test(document)) throw new Error('Quedó un script de módulos que requiere HTTP.');
}

/** Build a self-contained file from the current application, without modifying it. */
export async function buildStandalone({ projectRoot = path.dirname(fileURLToPath(import.meta.url)) } = {}) {
  const root = path.resolve(projectRoot);
  const inputPaths = [
    'index.html', 'styles.css', 'favicon.svg', 'vendor/xlsx.full.min.js',
    ...new Set([...MODULE_ORDER, ...WORKER_MODULES].map(name => `src/${name}.mjs`)),
  ];
  const buffers = await Promise.all(inputPaths.map(file => fs.readFile(path.join(root, file))));
  const sources = new Map(inputPaths.map((file, index) => [file, buffers[index].toString('utf8')]));
  const modules = MODULE_ORDER.map(name => bundleModule(name, sources.get(`src/${name}.mjs`)));
  const workerSource = WORKER_MODULES.map(name => bundleModule(name, sources.get(`src/${name}.mjs`)).code).join('\n\n');
  new vm.Script(workerSource, { filename: 'granjita-worker.js' });
  const application = `(() => {\n'use strict';\nglobalThis.__GRANJITA_ARCHIVE_WORKER_SOURCE__ = ${JSON.stringify(workerSource)};\n${modules.map(module => module.code).join('\n\n')}\n})();\n`;
  const vendor = sources.get('vendor/xlsx.full.min.js');
  const css = sources.get('styles.css');
  const favicon = `data:image/svg+xml;base64,${Buffer.from(sources.get('favicon.svg'), 'utf8').toString('base64')}`;

  // Compile both scripts before changing the output file. The compiled bundle
  // keeps each module's private scope, functions, constants and caches intact.
  new vm.Script(vendor, { filename: 'granjita-vendor-xlsx.js' });
  new vm.Script(application, { filename: 'granjita-application.js' });
  const safeVendor = inlineSource(vendor, 'script');
  const safeApplication = inlineSource(application, 'script');
  const safeCss = inlineSource(css, 'style');
  new vm.Script(safeVendor, { filename: 'granjita-embedded-xlsx.js' });
  new vm.Script(safeApplication, { filename: 'granjita-embedded-application.js' });

  let output = sources.get('index.html');
  output = replaceOnce(output, /<link\b[^>]*\brel=["']stylesheet["'][^>]*>/i,
    `<style data-granjita-styles>\n${safeCss}\n</style>`, 'styles.css');
  output = replaceOnce(output, /<link\b[^>]*\brel=["']icon["'][^>]*>/i,
    `<link rel="icon" href="${favicon}" type="image/svg+xml">`, 'favicon.svg');
  output = replaceOnce(output, /<script\b[^>]*\bsrc=["']\.\/vendor\/xlsx\.full\.min\.js["'][^>]*>\s*<\/script>/i,
    `<script data-granjita-vendor="xlsx">\n${safeVendor}\n</script>`, 'lector de Excel');
  output = replaceOnce(output, /<script\b[^>]*\bsrc=["']\.\/src\/app\.mjs(?:\?[^"']*)?["'][^>]*>\s*<\/script>/i,
    `<script data-granjita-application>\n${safeApplication}\n</script>`, 'aplicación');
  assertEmbeddedResources(output, css);

  const outputDirectory = path.join(root, 'entrega');
  const outputPath = path.join(outputDirectory, 'Granjita_Planeacion.html');
  await fs.mkdir(outputDirectory, { recursive: true });
  await fs.writeFile(outputPath, output, 'utf8');
  const inputHash = createHash('sha256');
  inputPaths.forEach((file, index) => { inputHash.update(file); inputHash.update('\0'); inputHash.update(buffers[index]); });
  const result = {
    path: outputPath,
    bytes: Buffer.byteLength(output, 'utf8'),
    sha256: createHash('sha256').update(output).digest('hex'),
    sourceSha256: inputHash.digest('hex'),
    embeddedModules: MODULE_ORDER,
    checks: { scriptsCompile: true, noExternalResources: true, noModuleScripts: true, originalsUnchanged: true },
  };
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await buildStandalone(), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
