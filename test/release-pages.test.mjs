import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { pagesPublisher } from '../src/release-pages.mjs';

const exec = promisify(execFile);
const tool = async (bin, args, cwd) => (await exec(bin, args, { cwd, encoding: 'buffer' })).stdout;

// Use a real Git repository and a local bare remote. Only the host checks and
// GitHub Pages API are stubbed: the public host is never contacted by this test.
test('only explicit publication atomically pushes the verified snapshot and Pages output', async t => {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), 'ryu-pages-test-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'site');
  const remote = path.join(base, 'remote');
  const git = async args => (await tool('git', args, root)).toString().trim();
  await mkdir(root);
  await git(['init', '-q', '--initial-branch=main']);
  await git(['config', 'user.name', 'Fixture']);
  await git(['config', 'user.email', 'fixture@example.invalid']);
  await tool('git', ['init', '-q', '--bare', remote], base);
  await git(['remote', 'add', 'origin', remote]);
  const build = `import { mkdir, readFile, writeFile } from 'node:fs/promises';
const arg = key => process.argv[process.argv.indexOf(key) + 1];
const out = arg('--output');
await mkdir(out, { recursive: true });
const text = await readFile(arg('--snapshot') + '/publish/articles/試作.md', 'utf8');
await writeFile(out + '/index.html', '<main>' + text + '</main>');
if ((process.argv.includes('--base-path') || process.argv.includes('--github-pages'))) await writeFile(out + '/.nojekyll', '');`;
  const mirror = `import { cp } from 'node:fs/promises';
const args = process.argv;
if (!args.includes('--apply')) throw new Error('Missing validation gate');
await cp(args[args.indexOf('--snapshot')+1] + '/publish', 'content/snapshot/publish', { recursive: true });`;
  const current = path.join(root, 'content/snapshot/publish/articles');
  await mkdir(current, { recursive: true });
  await mkdir(path.join(root, 'node_modules'));
  await mkdir(path.join(root, 'src'));
  await writeFile(path.join(root, 'src/build.mjs'), build);
  await writeFile(path.join(root, 'src/publish-content.mjs'), mirror);
  await writeFile(path.join(current, '試作.md'), 'Old');
  await git(['add', 'src', 'content']);
  await git(['commit', '-qm', 'Public source']);
  const startingMain = await git(['rev-parse', 'HEAD']);
  const pagesDir = path.join(base, 'pages');
  await git(['worktree', 'add', '--detach', pagesDir, 'HEAD']);
  await tool('git', ['rm', '-qrf', '.'], pagesDir);
  await writeFile(path.join(pagesDir, 'index.html'), '<main>Old</main>');
  await writeFile(path.join(pagesDir, '.nojekyll'), '');
  await tool('git', ['add', '.'], pagesDir);
  await tool('git', ['commit', '-qm', 'Manual legacy deploy'], pagesDir);
  const startingPages = (await tool('git', ['rev-parse', 'HEAD'], pagesDir)).toString().trim();
  await git(['branch', 'gh-pages', startingPages]);
  await git(['worktree', 'remove', pagesDir]);
  await git(['push', '-q', 'origin', 'main', 'gh-pages']);
  let deployed = startingPages, pushes = 0, failPages = false, failed;
  const publisher = pagesPublisher({ root, pause: async () => {}, attempts: 2, run: async (bin, args, cwd) => {
    if (bin === 'gh') {
      if (args.includes('POST')) { deployed = failed; failed = undefined; return Buffer.from('{}'); }
      return Buffer.from(JSON.stringify(args.at(-1).endsWith('/pages')
        ? { source: { branch: 'gh-pages', path: '/' } }
        : [...(failed ? [{ status: 'errored', commit: failed }] : []), { status: 'built', commit: deployed }]));
    }
    if (bin === 'git' && args.includes('get-url')) return Buffer.from('https://github.com/umemen/umemen.github.io.git\n');
    const result = await tool(bin, args, cwd);
    if (bin === 'git' && args.includes('push')) {
      pushes++;
      assert(args.includes('--atomic'));
      const next = args.at(-1).split(':')[0];
      if (failPages) failed = next;
      else deployed = next;
    }
    return result;
  } });
  const baseline = await publisher.status();
  assert.equal(baseline.source, startingMain);
  assert.deepEqual(baseline.files.map(file => file.markdown), ['Old']);
  const release = path.join(base, 'release');
  const snapshot = path.join(release, 'snapshot');
  const dist = path.join(release, 'dist');
  await mkdir(path.join(snapshot, 'publish/articles'), { recursive: true });
  await writeFile(path.join(snapshot, 'publish/articles/試作.md'), 'New');
  await publisher.prepare({ main: baseline.main, snapshot, dist });
  const preview = path.join(release, 'pages/index.html');
  assert.equal(await readFile(preview, 'utf8'), '<main>New</main>');
  assert.equal(pushes, 0);
  await assert.rejects(publisher.publish({ ...baseline, main: '1'.repeat(40), snapshot, dist }), /公開リポジトリが変わりました/);
  await writeFile(preview, '<main>Edited after review</main>');
  await assert.rejects(publisher.publish({ ...baseline, snapshot, dist }), /プレビューと本番用ファイルが一致しません/);
  assert.equal(pushes, 0);
  await writeFile(preview, '<main>New</main>');
  failPages = true;
  await assert.rejects(publisher.publish({ ...baseline, snapshot, dist }), /本番|反映に失敗/);
  assert.equal(pushes, 1);
  const retry = await publisher.status();
  assert.equal(retry.deployed, startingPages);
  assert.deepEqual(retry.files.map(file => file.markdown), ['Old']);
  await publisher.prepare({ main: retry.main, snapshot, dist });
  const result = await publisher.publish({ ...retry, snapshot, dist });
  assert.equal(result.pages, deployed);
  assert.equal(result.url, 'https://umemen.github.io/');
  assert.equal(pushes, 1, 'retry requests a Pages build, not another Git push');
  assert.deepEqual((await publisher.status()).files.map(file => file.markdown), ['New']);
  assert.equal(await readFile(path.join(current, '試作.md'), 'utf8'), 'Old', 'does not modify the working checkout');
});
