import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildSite } from '../src/build.mjs';

test('a GitHub Pages build keeps routes and assets under the project URL', async t => {
  const temp = await mkdtemp(path.join(tmpdir(), 'ryu-pages-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const snapshot = path.join(temp, 'snapshot');
  for (const section of ['articles/nested', 'notes', 'assets']) await mkdir(path.join(snapshot, 'publish', section), { recursive: true });
  await writeFile(path.join(snapshot, 'publish/articles/nested/demo.md'), [
    '---\n{slug: "公開記事"} # URL only\n---\n# Example',
    '[example](https://example.com/)',
    '[[引用 元#見出し|WikiLink]] [Citation](../../notes/%E5%BC%95%E7%94%A8%20%E5%85%83.md)',
    '![[引用 元#見出し|Include]]',
  ].join('\n\n'));
  await writeFile(path.join(snapshot, 'publish/notes/引用 元.md'), '# Note\n\n## 見出し\n\n[Local to the source](#見出し) [[demo|Back to article]]\n\n![Image](../assets/test.png)');
  await writeFile(path.join(snapshot, 'publish/assets/test.png'), 'image');
  const output = await buildSite({ snapshot, basePath: '/RyuUmehara', output: path.join(temp, 'dist') });
  const get = name => readFile(path.join(output, name), 'utf8');
  assert.equal(await get('.nojekyll'), '');
  const about = await get('about/index.html');
  assert.match(about, /href="\/RyuUmehara\/works\/"/);
  assert.match(about, /src="\/RyuUmehara\/static\/about-portrait\.webp"/);
  assert.doesNotMatch(about, /(?:src|href)="\/(?!RyuUmehara\/)/);
  const article = `/RyuUmehara/${encodeURIComponent('公開記事')}/`;
  const note = `/RyuUmehara/${encodeURIComponent('引用 元')}/`;
  const section = `${note}#h-${encodeURIComponent('見出し')}`;
  for (const name of ['index.html', 'articles/index.html', 'notes/index.html', 'graph/index.html', '公開記事/index.html', '引用 元/index.html']) {
    const html = await get(name);
    assert.ok(html.includes(`href="${article}"`), name);
    if (name !== '引用 元/index.html') assert.ok(html.includes(`href="${note}"`), name);
    assert.doesNotMatch(html, /(?:src|href)="\/(?!RyuUmehara\/)/, name);
    assert.doesNotMatch(html, /href="[^"]*\/doc\//, name);
  }
  const contents = await get('公開記事/index.html');
  assert.match(contents, /href="https:\/\/example\.com\/" class="article-link-card"/);
  assert.ok(contents.includes(`href="${section}" class="wiki-link">WikiLink`));
  assert.ok(contents.includes(`href="${note}">Citation`));
  assert.ok(contents.includes(`<p class="wiki-embed-source"><a href="${section}">Include`));
  assert.ok(contents.includes(`href="${section}">Local to the source`));
  assert.ok(contents.includes('src="/RyuUmehara/media/publish/assets/test.png"'));
  assert.equal(await get('media/publish/assets/test.png'), 'image');
  await assert.rejects(get('demo/index.html'), { code: 'ENOENT' });
  await assert.rejects(get('doc/publish/articles/nested/demo.md/index.html'), { code: 'ENOENT' });
  assert.match(await get('static/home-scroll.css'), /url\('\/RyuUmehara\/static\/ru\.svg'\)/);
  await assert.rejects(buildSite({ empty: true, basePath: '/../work', output }), /single URL segment/);
});

test('root GitHub Pages build emits real paths and legacy redirect entry points', async t => {
  const temp = await mkdtemp(path.join(tmpdir(), 'ryu-pages-root-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const snapshot = path.join(temp, 'snapshot');
  await mkdir(path.join(snapshot, 'publish/articles'), { recursive: true });
  await writeFile(path.join(snapshot, 'publish/articles/公開記事.md'), '# Example');
  const output = await buildSite({ snapshot, githubPages: true, output: path.join(temp, 'dist') });
  const get = name => readFile(path.join(output, name), 'utf8');
  assert.equal(await get('.nojekyll'), '');
  assert.match(await get('index.html'), /href="\/articles\/"/);
  assert.doesNotMatch(await get('index.html'), /href="\/RyuUmehara\//);
  assert.ok((await get('RyuUmehara/公開記事/index.html')).includes('href="/' + encodeURIComponent('公開記事') + '/"'));
  assert.match(await get('404.html'), /legacy-pages-redirect\.js/);
  await assert.rejects(buildSite({ empty: true, githubPages: true, basePath: '/RyuUmehara', output }), /requires a root URL/);
});
