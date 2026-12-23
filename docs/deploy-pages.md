# GitHub Pages に公開する

公開 URL は `https://umemen.github.io/` です。GitHub Pages は `gh-pages` ブランチの静的ファイルを配信します。`main` を更新するだけではサイトは変わりません。ローカルのサイトディレクトリ名 `RyuUmehara` は chisen のため維持できます。

## ビルドと確認

記事なしで確認する場合:

```sh
STAGE=$(mktemp -d)
pnpm build --empty --github-pages --output "$STAGE/dist"
pnpm preview --output "$STAGE/dist"
```

`http://127.0.0.1:4173/` で生成物を確認します。既公開記事を出すときは、確認済みの `content/snapshot` を使い、`--empty` を `--snapshot ./content/snapshot` に置き換えます。旧ページの `/RyuUmehara/` 以下はブラウザー側の転送ページと 404 フォールバックを生成します。記事の本文・画像は元のルートパスに生成し、旧 URL のパス・クエリ・フラグメントを維持します。

## 配信ファイルの更新

通常は chisen の確認・公開手順を使います。手動の場合は `gh-pages` ブランチの別の作業ツリーで、前回の生成物を確認済みの `"$STAGE/dist/"` の中身に置き換え、コミットして push します。`.nojekyll` も含めます。Vault、Markdown、chisen の編集画面、ソースコードはこのブランチに入れません。

公開できたかは `gh api repos/umemen/umemen.github.io/pages --jq '.status'` と公開 URL で確認できます。

## 旧 URL からの移行 (一度だけ)

`scripts/migrate-pages-root.sh` は公開済みソースと Pages の一致を確認し、テストとルート用ビルドを行ってからリポジトリを改名し、main と gh-pages を atomic push します。公開中の記事や添付ファイルが消える場合は中止します。未コミット変更がある場合も中止します。
