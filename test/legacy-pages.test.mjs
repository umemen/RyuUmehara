import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { legacyPages, legacyRedirectScript } from '../src/legacy-pages.mjs';

test('legacy redirects cover the exact generated pages and keep encoded paths', () => {
  const files = legacyPages(['index.html', 'articles/index.html', '引用 元/index.html']);
  assert.equal(files.get('.nojekyll'), '');
  assert.ok(files.has('404.html'));
  assert.match(files.get('RyuUmehara/index.html'), /href="\/"/);
  assert.match(files.get('RyuUmehara/articles/index.html'), /href="\/articles\/"/);
  assert.ok(files.get('RyuUmehara/引用 元/index.html').includes('href="/' + encodeURIComponent('引用 元') + '/"'));
  assert.ok(files.has('static/legacy-pages-redirect.js'));
});
test('redirect preserves path, query, fragment and origin and ignores other sites', () => {
  function redirect(pathname, search = '', hash = '') {
    let target;
    vm.runInNewContext(legacyRedirectScript, { location: { origin: 'https://umemen.github.io', pathname, search, hash, replace: url => { target = url; } } });
    return target;
  }
  assert.equal(redirect('/RyuUmehara'), 'https://umemen.github.io/');
  assert.equal(redirect('/RyuUmehara/'), 'https://umemen.github.io/');
  assert.equal(redirect('/RyuUmehara/%E5%BC%95%20%E7%94%A8/', '?x=1', '#h-1'), 'https://umemen.github.io/%E5%BC%95%20%E7%94%A8/?x=1#h-1');
  assert.equal(redirect('/RyuUmehara//example.com/'), 'https://umemen.github.io//example.com/');
  assert.equal(redirect('/special-gomoku/'), undefined);
  assert.equal(redirect('/RyuUmeharax/'), undefined);
});
