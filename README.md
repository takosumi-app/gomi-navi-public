# 成田ゴミ袋ナビ

成田市・富里市の指定ごみ袋の値段を、市民どうしで教えあって比べられるWebアプリ。

## ライセンスと、コードを公開している理由
- ライセンスは **GNU Affero General Public License v3.0 or later（AGPL-3.0-or-later）**。全文は [`LICENSE`](./LICENSE)
- このコードを使ってサービスを作るときは、改良したコードも同じライセンスで公開してください（みんなで良くしていくため）
- 公開している理由：地域の暮らしを少し良くする道具は、仕組みが見えるほうが信頼できて、ほかの町でも使い回せるから。秘密情報（APIキーなど）と個人情報はコードに入れず、Cloudflare の秘密の保管場所とデータベース側で守っている
- AGPL が及ぶのは**このリポジトリのコード**だけ。サイトに投稿された値段・お店の情報・写真などのデータは含まない（データの扱いはサイトの利用規約とプライバシーポリシーに従う）
- 弱点（セキュリティの問題）を見つけたら、公開の Issue に書かず [`SECURITY.md`](./SECURITY.md) の方法で知らせてください


## いまの状態（2026-12-13）
公開中：https://gomi.takosumi.app （2026-12-09 から友達向けβ。2026-12-17 に独自URLへ引っ越し。古い workers.dev の住所は新しい住所へ案内）

| 場所 | 中身 |
|---|---|
| `public/index.html` | 画面の骨組み（HTML） |
| `public/css/app.css` | 見た目。下にあるほど優先されるので順番を入れ替えない |
| `public/js/app.js` | 画面の動き。冒頭に仕組みの説明、`// ---------- [番号]` で区切ってある |
| `public/admin.html` | 運営者用の管理画面 |
| `src/worker.js` | サーバー（Cloudflare Worker）：AI読み取り・投稿・ログイン・Slack通知・週報 |
| `supabase/schema.sql` | データベースの表 |
| `prototype/index.html` | public を1ファイルにまとめたもの（自動で作る。手で直さない） |
| `tests/` | 自動テスト（下の「直したあとの確認」） |
| `tools/` | アイコン作り・prototype 作り |
| `docs/` | 規約の下書き、お店の候補リスト |

## 直したあとの確認（これまでできたことが壊れていないか）
1. `python3 tools/build_prototype.py`（prototype を作り直す）
2. `node tests/receipt_cases.test.js` と `node tests/tag_tray.test.js`（jsdom が必要）、`node tests/secrets_scan.test.mjs`、`node tests/worker_*.test.mjs`
3. `cd public && python3 -m http.server 8766` を動かしたまま `python3 tests/e2e.py /tmp/after`
   （Playwright。ホーム→撮影→お店選び→確認→送信→戻る→メニューまで実際に操作してスクショを撮る）
4. 直す前にも同じく撮っておき、スクショを見比べる

設計の決定事項と経緯は、運営者の個人リポジトリ（taku-os）の `projects/ゴミ袋価格共有.md` にある。

## 公開のしくみ
- `public/` の中身が、そのままサイトとして公開される（Cloudflare Workers の静的アセット）
- 設定は `wrangler.jsonc`。main ブランチに保存すると、自動で公開し直される
- AI読み取りはサーバー（/api/read）経由。ローカルや claude.ai 上ではデモの読み取りになる

## 使い方ガイドのきまり（Issue #3）
- 画面のボタン名や配置を変えたら、`public/js/app.js` の `HOWTO`（AIを使わずに即答する使い方の答え）と、`src/worker.js` の `USAGE_TXT`（AIに渡す使い方ガイド）も**いっしょに直す**

## コードを書く人へ（秘密を守るきまり）
- APIキー・パスワード・合言葉・個人のメールアドレスは、コードやテストに**書かない**。秘密は `wrangler secret put` で Cloudflare に入れる
- `node tests/secrets_scan.test.mjs` が、秘密らしき文字列や個人のメールアドレスが紛れ込んでいないか見張る（「直したあとの確認」に含める）
- 変更記録（コミット）に残るメールは、GitHub の匿名アドレス（`ユーザー名@users.noreply.github.com`）にする：
  `git config user.email "<ID>+<ユーザー名>@users.noreply.github.com"`（GitHub の Settings → Emails → 「Keep my email addresses private」を ON）
