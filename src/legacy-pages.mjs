// Root-hosted GitHub Pages compatibility for the former project-site URL.
export const legacyBasePath = '/RyuUmehara';

export const legacyRedirectScript = `(() => {
  const prefix = ${JSON.stringify(legacyBasePath)};
  const { origin, pathname, search, hash } = location;
  if (pathname === prefix || pathname.startsWith(prefix + '/')) {
    const path = pathname.slice(prefix.length) || '/';
    // Concatenate with the current origin, rather than resolving a potentially
    // protocol-relative path supplied by the URL.
    location.replace(origin + path + search + hash);
  }
})();\n`;

const html = (title, target) => `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><script src="/static/legacy-pages-redirect.js" defer></script></head>
<body><p>${title} <a href="${target}">移動先を開く</a></p></body></html>\n`;

// pageFiles are the actual generated HTML entry points, not guessed slugs.
export function legacyPages(pageFiles) {
  const files = new Map([
    ['.nojekyll', ''],
    ['static/legacy-pages-redirect.js', legacyRedirectScript],
    ['404.html', html('ページが見つかりません。', '/')],
  ]);
  for (const name of pageFiles) {
    if (name !== 'index.html' && !name.endsWith('/index.html')) throw new Error('Unexpected page entry');
    const target = '/' + name.slice(0, -'index.html'.length)
      .split('/').map(encodeURIComponent).join('/');
    files.set(legacyBasePath.slice(1) + '/' + name, html('ページを移動しました。', target));
  }
  return files;
}
