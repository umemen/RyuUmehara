import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs, promisify } from 'node:util';
import { imageType, isPublicDocument } from './public-paths.mjs';
import { legacyBasePath } from './legacy-pages.mjs';

const project = fileURLToPath(new URL('..', import.meta.url));
const repository = 'umemen/umemen.github.io';
const remotes = new Set([
  `https://github.com/${repository}.git`,
  `git@github.com:${repository}.git`,
  `ssh://git@github.com/${repository}.git`,
]);
const apiPath = `repos/${repository}/pages`;
const ref = name => `refs/remotes/origin/${name}`;
const sha = /^[0-9a-f]{40}$/;
const snapshotPrefix = 'content/snapshot/';
const exec = promisify(execFile);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const gitHash = bytes => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
const same = (a, b) => a.size === b.size && [...a].every(([key, val]) => b.get(key) === val);
const retry = '公開判定を更新し、差分を確認してから「公開する」を押し直してください。';

class ReleaseError extends Error {
  constructor(stage, message, recovery = retry) { super(message); this.stage = stage; this.recovery = recovery; }
}

async function defaultRun(bin, args, cwd) {
  const { stdout } = await exec(bin, args, {
    cwd, encoding: 'buffer', timeout: 120_000, maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' },
  });
  return stdout;
}

function detail(error) {
  // Node stacks, local paths, remote diagnostics and credentials do not go to the browser verbatim.
  const first = String(error.stderr ?? error.message ?? '').split('\n').map(line => line.trim()).find(Boolean) ?? '';
  const line = first.replace(/^(?:Error: |publish:content: )+/, '');
  return /^(?:Duplicate|Reserved|Invalid (?:slug|frontmatter)|Conflicting|Public URL|URL の|slug |Reviewed dist|Snapshot bytes|Unexpected path)/i.test(line) && !/https?:\/\//i.test(line)
    ? line.slice(0, 240) : '';
}

import { missingPublishedPaths } from './publication-guard.mjs';

// Git names and contents come only from the verified public checkout, never from the browser.
function validPublicFile(name) {
  return name.split('/').every(part => part && !part.startsWith('.') && !/[\\\x00-\x1f\x7f]/.test(part)) &&
    (isPublicDocument(name) || name.startsWith('publish/assets/') && imageType(name));
}

async function outputTree(root) {
  const tree = new Map();
  async function visit(dir = '') {
    for (const entry of await readdir(path.join(root, dir), { withFileTypes: true })) {
      const name = dir ? `${dir}/${entry.name}` : entry.name;
      const disk = path.join(root, name);
      if (entry.name.startsWith('.') && name !== '.nojekyll' || /[\\\x00-\x1f\x7f]/.test(entry.name)) throw new Error('Unexpected build output');
      if (entry.isDirectory()) await visit(name);
      else if (entry.isFile() && (await lstat(disk)).nlink === 1 && !/\.md$/i.test(entry.name)) tree.set(name, await readFile(disk));
      else throw new Error('Unexpected build output');
    }
  }
  if (!(await lstat(root)).isDirectory() || await realpath(root) !== root) throw new Error('Expected a real build directory');
  await visit();
  if (!tree.has('index.html') || !tree.has('.nojekyll')) throw new Error('Incomplete GitHub Pages build');
  return tree;
}

// Older manual deployments had no source trailer. Allow the known esbuild
// dependency-path comments to differ, but prove every executable byte and other file.
function legacyGraph(bytes) {
  return bytes.toString().replace(/^\/\/ (?:[^\n]*\/)?node_modules\/\.pnpm\//gm, '// node_modules/.pnpm/');
}

export function pagesPublisher({ root = project, run = defaultRun, pause = delay, attempts = 24 } = {}) {
  const git = (args, cwd = root) => run('git', ['-c', 'core.hooksPath=/dev/null', ...args], cwd);
  const text = async (args, cwd) => (await git(args, cwd)).toString().trim();
  const gh = async args => JSON.parse((await run('gh', ['api', ...args], root)).toString());
  const node = (checkout, file, args) => run(process.execPath, [path.join(checkout, 'src', file), ...args], checkout);
  async function checked(stage, work, message, recovery = retry) {
    try { return await work(); }
    catch (error) {
      if (error instanceof ReleaseError) throw error;
      throw new ReleaseError(stage, [message, detail(error)].filter(Boolean).join(' '), recovery);
    }
  }
  async function temp(work) {
    const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'ryu-release-')));
    try { return await work(dir); }
    finally { await rm(dir, { recursive: true, force: true }); }
  }
  async function checkout(dir, commit, work, dependencies = false) {
    if (!sha.test(commit)) throw new Error('Invalid checkout revision');
    await git(['worktree', 'add', '--detach', dir, commit]);
    try {
      if (dependencies) {
        // A private copy preserves pnpm's relative links and avoids embedding
        // local absolute paths in generated bundles. Never install from a build.
        await cp(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), {
          recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE,
        });
      }
      return await work(dir);
    } finally {
      await git(['worktree', 'remove', '--force', dir]);
    }
  }
  async function tree(commit, prefix) {
    if (!sha.test(commit)) throw new Error('Invalid public revision');
    const rows = (await git(['ls-tree', '-rz', commit, '--', ...(prefix ? [prefix] : [])])).toString().split('\0').filter(Boolean);
    return rows.map(row => {
      const match = /^(100644|100755) blob ([0-9a-f]{40})\t([^\x00]+)$/.exec(row);
      if (!match) throw new Error('Non-regular file in public Git tree');
      return [match[3], match[2]];
    });
  }
  const blob = object => git(['cat-file', 'blob', object]);
  async function manifest(source) {
    const entries = [];
    for (const [file, object] of await tree(source, `${snapshotPrefix}publish/`)) {
      const name = file.slice(snapshotPrefix.length);
      if (!validPublicFile(name)) throw new Error('Unexpected public snapshot path');
      const bytes = await blob(object);
      entries.push({ name, hash: hash(bytes), ...(isPublicDocument(name) ? { markdown: bytes.toString('utf8') } : {}) });
    }
    return entries;
  }
  async function verifyRemote() {
    const urls = await Promise.all([text(['remote', 'get-url', '--all', 'origin']), text(['remote', 'get-url', '--push', '--all', 'origin'])]);
    if (!urls.every(url => remotes.has(url))) throw new Error('Unexpected publishing repository');
  }
  async function heads() {
    await verifyRemote();
    await git(['fetch', '--no-tags', 'origin', `+refs/heads/main:${ref('main')}`, `+refs/heads/gh-pages:${ref('gh-pages')}`]);
    return { main: await text(['rev-parse', ref('main')]), pages: await text(['rev-parse', ref('gh-pages')]) };
  }
  async function pagesBuilds() {
    const builds = await gh([`${apiPath}/builds?per_page=30`]);
    if (!Array.isArray(builds)) throw new Error('Missing deployment history');
    return builds;
  }
  async function ancestor(source, target) { await git(['merge-base', '--is-ancestor', source, target]); }
  async function proveLegacy(main, deployed) {
    const expected = new Map(await tree(deployed));
    await temp(dir => checkout(path.join(dir, 'main'), main, async source => {
      const output = path.join(dir, 'dist');
      await node(source, 'build.mjs', ['--snapshot', path.join(source, 'content/snapshot'), '--base-path', legacyBasePath, '--output', output]);
      const rebuilt = await outputTree(output);
      if (expected.size !== rebuilt.size) throw new Error('Legacy page files differ');
      for (const [name, bytes] of rebuilt) {
        const current = expected.get(name);
        if (current === gitHash(bytes)) continue;
        if (name === 'static/force-graph.js' && current && legacyGraph(await blob(current)) === legacyGraph(bytes)) continue;
        throw new Error('Legacy Pages output does not match main');
      }
    }, true));
  }
  async function legacySource(main, deployed) {
    const cacheRef = `refs/chisen/verified-pages/${deployed}`;
    const cached = await text(['rev-parse', '--verify', cacheRef]).catch(() => '');
    const recent = (await text(['rev-list', '--first-parent', '--max-count=12', main])).split('\n');
    for (const candidate of new Set([cached, ...recent])) {
      if (!sha.test(candidate)) continue;
      try {
        await ancestor(candidate, main);
        await proveLegacy(candidate, deployed);
      } catch { continue; }
      await git(['update-ref', cacheRef, candidate]);
      return candidate;
    }
    throw new Error('No verified source commit for the legacy Pages output');
  }
  async function status({ includeFiles = true } = {}) {
    return checked('本番の確認', async () => {
      const branches = await heads();
      if (!sha.test(branches.main) || !sha.test(branches.pages)) throw new Error('Invalid branch head');
      const config = await gh([apiPath]);
      if (config.source?.branch !== 'gh-pages' || config.source?.path !== '/') throw new Error('Unexpected GitHub Pages configuration');
      const builds = await pagesBuilds();
      const deployed = builds.find(build => build.status === 'built')?.commit;
      if (!sha.test(deployed ?? '')) throw new ReleaseError('本番の確認', '検証できる本番デプロイがありません。');
      await ancestor(deployed, branches.pages);
      const message = await text(['show', '-s', '--format=%B', deployed]);
      let source = /^Chisen-Source: ([0-9a-f]{40})$/m.exec(message)?.[1];
      if (source) await ancestor(source, branches.main);
      else source = await checked('本番の確認', () => legacySource(branches.main, deployed),
        'これまでの公開版と GitHub の原稿を照合できません。公開済みの原稿を確定するまで送信しません。',
        'GitHub Pages で最後に成功した公開と、その公開に使った main を確認してください。');
      const latest = builds.find(build => build.commit === branches.pages);
      const pending = branches.pages !== deployed && !['errored', 'canceled'].includes(latest?.status);
      return {
        ...branches, deployed, source, pending,
        siteChanged: branches.main !== source,
        ...(includeFiles ? { files: await manifest(source) } : {}),
      };
    }, 'GitHub Pages または公開リポジトリを確認できませんでした。', 'GitHubにログインできているかとネット接続を確認し、「差分を更新」を押してください。');
  }
  async function assertCurrent(expected) {
    const actual = await status({ includeFiles: false });
    for (const key of ['main', 'pages', 'deployed']) {
      if (actual[key] !== expected[key]) throw new ReleaseError('差分の確認', '本番または公開リポジトリが変わりました。');
    }
    if (actual.pending) throw new ReleaseError('GitHub Pages', '前の公開を反映しています。完了を待ってください。');
    return actual;
  }
  const pagesOutput = dist => path.join(path.dirname(dist), 'pages');

  async function prepare({ main, snapshot, dist }) {
    // A brand-new Node process imports the selected site build on every call.
    return checked('公開ビルド', () => temp(dir => checkout(path.join(dir, 'main'), main, async source => {
      await node(source, 'build.mjs', ['--snapshot', snapshot, '--output', dist]);
      await node(source, 'build.mjs', ['--snapshot', snapshot, '--output', pagesOutput(dist), '--github-pages']);
      await outputTree(pagesOutput(dist));
    }, true)), '公開用サイトを生成できませんでした。', '公開候補のファイル名・slugや画像の参照を見直し、差分を更新してください。');
  }

  async function waitForPages(commit) {
    return checked('GitHub Pages', async () => {
      for (let i = 0; i < attempts; i++) {
        const build = (await pagesBuilds()).find(item => item.commit === commit);
        if (build?.status === 'built') return;
        if (['errored', 'canceled'].includes(build?.status)) {
          throw new ReleaseError('GitHub Pages', 'GitHubへの送信は済みましたが、サイトの反映に失敗しました。',
            'GitHub Pages の公開が失敗になっていることを確認し、差分を更新して再試行してください。');
        }
        if (i + 1 < attempts) await pause(5_000);
      }
      throw new ReleaseError('GitHub Pages', 'GitHubへの送信は済みました。本番への反映を待っています。',
        'しばらく待って「差分を更新」を押してください。反映中は二重に送信しません。');
    }, 'GitHub に送信しましたが、反映結果を確認できませんでした。');
  }

  async function publish({ main, pages, deployed, snapshot, dist }) {
    await assertCurrent({ main, pages, deployed });
    const result = await temp(dir => checkout(path.join(dir, 'main'), main, async source => {
      await checked('原稿の検証', () => node(source, 'publish-content.mjs', ['--snapshot', snapshot, '--input', dist, '--apply']),
        '確認した公開版と原稿・画像が一致しないか、安全性検証に失敗しました。');
      const output = path.join(dir, 'dist');
      const artifact = await checked('公開ビルド', async () => {
        await node(source, 'build.mjs', ['--snapshot', path.join(source, 'content/snapshot'), '--output', output, '--github-pages']);
        const generated = await outputTree(output);
        const reviewed = await outputTree(pagesOutput(dist));
        if (!same(new Map([...generated].map(([name, bytes]) => [name, hash(bytes)])), new Map([...reviewed].map(([name, bytes]) => [name, hash(bytes)])))) {
          throw new ReleaseError('公開ビルド', '書き出し時のプレビューと本番用ファイルが一致しません。');
        }
        return generated;
      }, '本番用の静的ファイルが検証を通りませんでした。');
      return checked('コミット', async () => {
        const prior = await tree(deployed);
        const missing = missingPublishedPaths(prior.map(([name]) => name), artifact);
        if (missing.length) {
          throw new ReleaseError('削除防止', `公開済みのページ・添付ファイルが${missing.length}件消えるため、送信を中止しました。`,
            '通常のVaultを開き、既存の公開URLと添付ファイルを維持してください。');
        }
        await git(['add', '-A', '--', 'content/snapshot/publish'], source);
        if (await text(['diff', '--cached', '--no-renames', '--diff-filter=D', '--name-only', '--', 'content/snapshot/publish'], source)) {
          throw new ReleaseError('削除防止', '公開原稿・添付ファイルの削除を含むため、送信を中止しました。',
            '通常のVaultに公開済みの原稿と添付ファイルを揃えてください。');
        }
        if (await text(['diff', '--cached', '--name-only'], source)) await git(['commit', '-m', 'Publish approved chisen content'], source);
        const sourceCommit = await text(['rev-parse', 'HEAD'], source);
        return checkout(path.join(dir, 'pages'), pages, async pageRoot => {
          // Only the isolated gh-pages worktree is replaced, never the local checkout.
          for (const entry of await readdir(pageRoot)) if (entry !== '.git') await rm(path.join(pageRoot, entry), { recursive: true });
          await cp(output, pageRoot, { recursive: true, errorOnExist: true });
          await git(['add', '-A', '--', '.'], pageRoot);
          const changed = await text(['diff', '--cached', '--name-only'], pageRoot);
          const message = `Chisen-Source: ${sourceCommit}`;
          const oldMessage = await text(['show', '-s', '--format=%B', 'HEAD'], pageRoot);
          if (changed || !oldMessage.split('\n').includes(message)) await git(['commit', '--allow-empty', '-m', 'Deploy approved chisen release', '-m', message], pageRoot);
          const pageCommit = await text(['rev-parse', 'HEAD'], pageRoot);
          const staged = new Map(await tree(pageCommit));
          if (!same(staged, new Map([...artifact].map(([name, bytes]) => [name, gitHash(bytes)])))) {
            throw new ReleaseError('コミット', 'Git の配信ファイルと検証済みのファイルが一致しません。');
          }
          return checked('GitHubへの送信', async () => {
            const latest = await heads();
            if (latest.main !== main || latest.pages !== pages) throw new ReleaseError('差分の確認', '公開リポジトリが変わりました。');
            if (sourceCommit !== main || pageCommit !== pages) {
              // Both refs move together or neither moves; neither push is forced.
              await git(['push', '--atomic', '--no-follow-tags', '--recurse-submodules=no', 'origin', `${sourceCommit}:refs/heads/main`, `${pageCommit}:refs/heads/gh-pages`]);
            } else if (pages !== deployed) {
              // A prior atomic push succeeded but GitHub Pages reported a failed build.
              await gh(['--method', 'POST', `${apiPath}/builds`]);
            }
            return { source: sourceCommit, pages: pageCommit };
          }, 'GitHubへの送信に失敗しました。', 'GitHubの認証・権限とネット接続を確認し、差分を更新して再試行してください。');
        });
      }, '公開ファイルをコミットできませんでした。', '公開用リポジトリの Git のユーザー設定を確認して再試行してください。');
    }, true));
    if (result.pages !== deployed) await waitForPages(result.pages);
    return { ...result, url: 'https://umemen.github.io/' };
  }
  return { status, prepare, publish };
}

async function main() {
  const { positionals: [action], values } = parseArgs({ allowPositionals: true, options: {
    main: { type: 'string' }, pages: { type: 'string' }, deployed: { type: 'string' }, snapshot: { type: 'string' }, dist: { type: 'string' },
  } });
  const publisher = pagesPublisher();
  if (!['status', 'prepare', 'publish'].includes(action)) throw new Error('Unknown operation');
  const result = await publisher[action](values);
  console.log(JSON.stringify({ ok: true, result }));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    const { stage = '公開準備', recovery = retry } = error;
    console.log(JSON.stringify({ ok: false, stage, error: error instanceof ReleaseError ? error.message : '公開処理を開始できませんでした。', recovery }));
    process.exitCode = 1;
  });
}
