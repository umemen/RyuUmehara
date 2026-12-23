# 記事を公開する

| リポジトリ | 責務 |
| --- | --- |
| `memo` (Private) | `me/drafts/` に下書き、`me/published/` に公開候補の正本。 |
| `chisen` | Vault を直接編集し、本番との差分・プレビューを表示する。「公開する」で検証済みの公開処理を依頼する。 |
| `umemen/umemen.github.io` (Public; ローカルは `RyuUmehara`) | サイトの実装・デザインと、公開操作のときだけコピーした Markdown・画像。原稿の修正は `memo` 側で行う。 |

## chisen から GitHub Pages に公開する

1. 記事を「公開候補にする」から「公開を確認」へ進む。差分は前回の書き出しではなく、最後に成功した GitHub Pages の公開版が基準。
2. 原文と画像を確認する。「プレビュー」では、外部に送信せず GitHub Pages 用の出力を開ける。
3. 「公開する」で、確認時点の候補を検証し、`main` の公開スナップショットと `gh-pages` の静的ファイルを一緒に送信する。Pages の反映結果まで画面に表示する。

公開中に候補やブランチが変わったら中止する。送信後に Pages が失敗した場合は、画面の案内どおり「差分を更新」して再試行する。原文には HTML に出ない情報も含まれるので、差分を確認してから押すこと。

サイト本体は先に公開リポジトリの `main` に反映する。ボタンはその版を別の Node.js プロセス・別の作業ツリーで使い、手元の未コミットコードや Vault 全体は送信しない。初回の利用には対象の公開リポジトリへの Git の書き込み権限と GitHub CLI の認証が必要。

公開スナップショットの Markdown ファイル名は記事タイトルに揃える。元の Vault は改名せず、公開対象間で改名が必要なリンクは公開用のコピーにだけ反映する。ファイル名の変更も差分に表示される。

## 手動で公開する場合

### 1. chisen で公開候補を確認する

`chisen` を起動し、書き終えた原稿を「公開候補にする」。公開確認画面で **Markdown・画像の差分** を確認してから「ローカルに書き出す」。「RyuUmehara の公開プレビューを開く」は、その回に生成した `dist/` を配信します。この段階では GitHub にも本番サイトにも送信しません。

Markdown の YAML やコメントなど、HTML に表示されない内容も公開リポジトリには残ります。表示だけでなく原文と画像も確認してください。

### 記事・公開メモの URL

記事も公開メモも `/{slug}/` で公開されます。`slug` を Markdown の YAML フロントマターに文字列で指定できます。省略すると、フォルダー名を除いた Markdown ファイル名から末尾の `.md` を外した名前を使います。たとえば `publish/notes/sub/読書メモ.md` は `/読書メモ/`、`slug: reading-notes` を指定すれば `/reading-notes/` です。日本語や名前の途中の空白はブラウザー用にパーセントエンコードされます。

`slug` は空でない単一のパス要素です。先頭・末尾の空白やドット、制御文字、`/`・`\`・`?`・`#`・`%` など URL やファイル名に不適切な文字は使えません。大文字・小文字の違いや Unicode の表記ゆれだけでは区別されません。同じ名前が記事と公開メモの間で重なるか、`/articles/`・`/notes/`・`/about/`・`/static/`・`/media/` などの既存ルートや予約名と重なると、ビルドは対象のファイル名を示して失敗します。

WikiLink や相対 Markdown リンクでは、公開用の `slug` ではなく、引き続き元のファイル名・パスを使います（例：`[[読書メモ]]`）。chisen 内の閲覧・編集は `/doc/{vault-id}/` のままです。公開先では旧 URL からのリダイレクトを作らないので、公開後に `slug` や既定 URL の元になるファイル名を変えると、以前の URL は使えなくなります。GitHub Pages のルートで `/{slug}/` になります。移行前の `/RyuUmehara/{slug}/` は同じ記事へブラウザー側で転送します。

### 2. 確認した分だけを公開リポジトリに反映する

`RyuUmehara` のチェックアウトで、`RELEASE` を chisen の書き出し結果に表示された `snapshot/` と `dist/` の共通の親ディレクトリに設定します。

```sh
pnpm run publish:content --snapshot "$RELEASE/snapshot" --input "$RELEASE/dist" --dry-run
pnpm run publish:content --snapshot "$RELEASE/snapshot" --input "$RELEASE/dist" --apply
```

同じ書き出し回であることと、`release.json` に記録した原稿・画像のハッシュを検証します。さらに別の一時ディレクトリで本番ビルドを照合し、確認済みの `dist/` とバイト単位で一致した場合だけ `--apply` で `content/snapshot/publish/` を更新します。削除も反映されます。**確認した `dist/` 自体は上書きしません。** Vault をコマンドに渡さないでください。

```sh
gh repo view --json nameWithOwner,visibility
# umemen/umemen.github.io (PUBLIC) であることを確認
git add -A -- content/snapshot/publish
git diff --cached --stat
git diff --cached -- content/snapshot/publish
# 公開してよい変更だけがステージ済みであることを確認
git commit -m "Publish approved content" -- content/snapshot/publish
git push
```

GitHub は公開リポジトリなので、push した原文・画像はデプロイ前でも公開されます。既に公開したファイルを削除しても、Git 履歴からは消えません。

### 3. 同じ `dist/` をデプロイする

[GitHub Pages](deploy-pages.md) に出す場合は、確認済みの公開原稿から Pages 向けにビルドし、公開時と同じパスでその出力を確認してから `gh-pages` に送ります。

[Cloudflare に出す場合](deploy.md)は、`pnpm run deploy --input "$RELEASE/dist"` に chisen で確認した出力を指定します。どちらの場合も、配信するのは静的出力だけです。`memo` リポジトリ全体、Vault、下書き、編集用サーバーは公開しません。
