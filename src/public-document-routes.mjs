import path from 'node:path';
import { isAlias, isMap, isScalar, parseDocument } from 'yaml';

const routeKey = slug => slug.normalize('NFC').toLowerCase().normalize('NFC');
// Static output entries, local/retired route prefixes, and names the deploy
// validator refuses in static output (src, preview, vault, …).
const reserved = ['static', 'media', 'doc', 'publish', 'index.html', '_headers',
  'ryuumehara', '404.html', '_preview', 'preview', 'snapshot', 'vault', 'src', 'node_modules', '_worker.js'];

function documentSlug({ id, tree }) {
  const frontmatter = tree.children[0];
  if (frontmatter?.type === 'yaml') {
    const yaml = parseDocument(frontmatter.value);
    if (yaml.errors.length) throw new Error(`Invalid YAML frontmatter in ${id}: ${yaml.errors[0].message}`);
    if (isMap(yaml.contents) && yaml.has('slug')) {
      const value = yaml.get('slug', true);
      const node = isAlias(value) ? value.resolve(yaml) : value;
      return isScalar(node) ? node.value : undefined;
    }
  }
  return path.posix.basename(id).replace(/\.md$/i, '');
}

export function publicDocumentURL(docs, pagePaths) {
  const taken = new Map(reserved.map(name => [name, `/${name}`]));
  for (const route of pagePaths) if (route !== '/') taken.set(routeKey(route.split('/')[1]), route);
  const urls = new Map();
  for (const doc of docs.values()) {
    const slug = documentSlug(doc);
    if (typeof slug !== 'string' || !slug || slug !== slug.trim() || !slug.isWellFormed()
      || slug.startsWith('.') || slug.endsWith('.') || /[<>:"/\\|?*#%\p{Cc}]/u.test(slug)
      || Buffer.byteLength(slug) > 255) {
      throw new Error(`Invalid public slug in ${doc.id}: expected one non-empty URL segment`);
    }
    const key = routeKey(slug);
    if (taken.has(key)) {
      throw new Error(`Public URL collision for ${doc.id}: /${slug}/ conflicts with ${taken.get(key)}`);
    }
    taken.set(key, doc.id);
    urls.set(doc.id, `/${encodeURIComponent(slug)}/`);
  }
  return id => urls.get(id);
}
