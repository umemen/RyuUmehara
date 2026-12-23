import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { publicAsset, publicAssetNames } from './public-assets.mjs';
import { imageType, isPublicDocument } from './public-paths.mjs';
import { publicDocumentURL } from './public-document-routes.mjs';
import { makeLibrary } from './render.mjs';
import { documentPage, page, pagePaths } from './pages.mjs';
import { aboutArt } from './about-art.mjs';
import { legacyPages } from './legacy-pages.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = name => path.join(root, 'src', name);
const inside = (parent, child) => {
  const relative = path.relative(parent, child);
  return !relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
};
const groups = ['articles', 'notes', 'assets'];
const contentPolicy = "default-src 'none'; script-src 'self' https://giscus.app/client.js; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; media-src 'self'; connect-src 'self'; frame-src https://giscus.app; frame-ancestors 'none'; base-uri 'none'; object-src 'none'";

async function readSnapshot(input) {
  const target = path.resolve(input);
  const snapshot = await realpath(target);
  if (path.basename(snapshot) !== 'snapshot' || (await lstat(target)).isSymbolicLink()) {
    throw new Error('chisen が出力した snapshot ディレクトリを指定してください。');
  }
  const top = await readdir(snapshot, { withFileTypes: true });
  if (top.length !== 1 || top[0].name !== 'publish' || !top[0].isDirectory()) {
    throw new Error('snapshot 直下には publish ディレクトリのみが必要です。');
  }
  const publish = path.join(snapshot, 'publish');
  const sections = await readdir(publish, { withFileTypes: true });
  if (sections.some(entry => !groups.includes(entry.name) || !entry.isDirectory())) {
    throw new Error('snapshot/publish の内容が chisen の書き出し形式と異なります。');
  }
  const files = new Map();
  async function scan(directory, prefix) {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.')) continue;
      const disk = path.join(directory, entry.name);
      const id = prefix + '/' + entry.name;
      if (entry.isSymbolicLink()) throw new Error(`snapshot にシンボリックリンクが含まれています: ${id}`);
      if (entry.isDirectory()) await scan(disk, id);
      else if (entry.isFile() && (isPublicDocument(id) || (id.startsWith('publish/assets/') && imageType(id)))) {
        files.set(id, await readFile(disk));
      }
    }
  }
  for (const entry of sections) await scan(path.join(publish, entry.name), 'publish/' + entry.name);
  return files;
}

export async function buildSite({ snapshot, empty = false, output = path.join(root, 'dist'), config, basePath = '', githubPages = false } = {}) {
  if (githubPages && basePath) throw new Error('--github-pages requires a root URL (no --base-path).');
  if (basePath && !/^\/[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(basePath)) throw new Error('Use a single URL segment for --base-path (e.g. /RyuUmehara).');
  if (Boolean(snapshot) === empty) throw new Error('--snapshot <chisen の出力先> または --empty を指定してください。');
  const destination = path.resolve(output);
  if (snapshot && (inside(destination, await realpath(snapshot)) || inside(await realpath(snapshot), destination))) {
    throw new Error('snapshot と公開出力のディレクトリは分けてください。');
  }
  const files = empty ? new Map() : await readSnapshot(snapshot);
  const documents = [...files].filter(([id]) => isPublicDocument(id)).map(([id, bytes]) => [id, bytes.toString('utf8')]);
  const library = makeLibrary(files.keys(), documents, { makeDocumentURL: docs => publicDocumentURL(docs, pagePaths) });
  const view = config ?? JSON.parse(await readFile(source('content/site.json'), 'utf8'));
  await mkdir(path.dirname(destination), { recursive: true });
  const stage = await mkdtemp(path.join(path.dirname(destination), '.dist-'));
  async function put(name, bytes) {
    if (basePath && name.endsWith('.html')) {
      // Match parsed-shaped opening tags only, not literal markup examples in article text.
      bytes = bytes.replace(/<[a-z][\w:-]*(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi, tag =>
        tag.replace(/(\s(?:href|src)\s*=\s*["'])\/(?!\/)/gi, `$1${basePath}/`));
    } else if (basePath && name.endsWith('.css')) {
      bytes = String(bytes).replace(/(url\(\s*["']?)\/(?!\/)/gi, `$1${basePath}/`);
    }
    const file = path.join(stage, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes);
  }
  try {
    const pageFiles = [];
    for (const url of pagePaths) {
      const name = url.slice(1) + 'index.html';
      await put(name, page(url, library, view));
      pageFiles.push(name);
    }
    for (const doc of library.docs.values()) {
      const directory = decodeURIComponent(library.documentURL(doc.id).slice(1));
      const name = directory + 'index.html';
      await put(name, await documentPage(doc, library, view));
      pageFiles.push(name);
    }
    for (const [id, bytes] of files) if (!isPublicDocument(id)) await put(`media/${id}`, bytes);
    for (const name of publicAssetNames) await put(`static/${name}`, await publicAsset(name));
    await put('static/about-title-graphic.svg', aboutArt());
    await put('_headers', `/*\n  Content-Security-Policy: ${contentPolicy}\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: same-origin\n`);
    if (basePath) await put('.nojekyll', ''); // Historical project-site build.
    if (githubPages) for (const [name, bytes] of legacyPages(pageFiles)) await put(name, bytes);
    await rm(destination, { recursive: true, force: true });
    await rename(stage, destination);
    return destination;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values: { ['base-path']: basePath, ['github-pages']: githubPages, ...values } } = parseArgs({ options: {
    snapshot: { type: 'string' }, empty: { type: 'boolean' }, output: { type: 'string' }, 'base-path': { type: 'string' }, 'github-pages': { type: 'boolean' },
  } });
  console.log(await buildSite({ ...values, basePath, githubPages }));
}
