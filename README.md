# どうぶつどっち？どっち？ラン

かわいい動物が自動で走り、二択の扉をえらんで駆けぬけるエンドレスアクション。「はにわと土偶」の第二弾。

```
npm run dev        # 開発サーバー（http://localhost:5180 など）
npm test           # テスト
npm run typecheck  # 型チェック
npm run build      # 公開用ファイルを dist/ に出力（.env.production の値が入る）
```

## 構成

| 部分 | 置き場所 | 公開先 |
|---|---|---|
| ゲーム本体 | `src/`・`index.html` | GitHub Pages（main に push すると `.github/workflows/deploy.yml` で自動公開） |
| ランキングのサーバー | `server/` | Cloudflare Workers ＋ D1（`kanji-run-ranking`） |
| 対戦のサーバー（ランクマッチ・プライベートルーム） | `server-online/` | Cloudflare Workers ＋ Durable Objects（`kanji-run-online`） |

内部の名前（`kanji-run-*`、localStorage のキーなど）は旧仮称のまま。変えると保存データやサーバーの名前がずれるので変えない。

## 公開の手順（はじめて公開するとき）

秘密の値（`TOKEN_SECRET`・`SIGN_SECRET`・`TURNSTILE_SECRET`）は、ご自分で入力してください。チャットやファイルには書かないでください。
PowerShell で、このフォルダで実行します。

### 1. Cloudflare にログイン（はにわと同じアカウント）

```
npx wrangler login
npx wrangler whoami
```

### 2. ランキングのサーバー

詳しい手順は [server/README.md](server/README.md) の「本番に出す手順」。

1. D1 を作る：`npx wrangler d1 create kanji-run-ranking`
2. 表示された `database_id` を `server/wrangler.jsonc` の `env.production` の `REPLACE-WITH-D1-DATABASE-ID` に入れる（秘密の値ではない）
3. `npm run server:db:remote`（表を作る）
4. `npm run server:deploy:check`（アップロードしない試し）
5. `npm run server:deploy`
6. `npx wrangler secret put TOKEN_SECRET --env production --config server/wrangler.jsonc`（値の作り方は server/README.md）
7. 表示された URL が `https://kanji-run-ranking.haniwa-dogu-sort.workers.dev` と合っているか確かめる

### 3. 対戦のサーバー

詳しい手順は [docs/online-design.md](docs/online-design.md) の 20.2。

1. Cloudflare のダッシュボードで Turnstile のウィジェットを作る（ホスト名 `naiyueganxia-sudo.github.io`、Managed）。サイトキーと秘密のキーが出る
2. `npm run online:deploy:check`
3. `npm run online:deploy`
4. secret を2つ入れる：`SIGN_SECRET`（作り方は 20.2。**あとで変えない**）と `TURNSTILE_SECRET`
   - 2つそろうまで、ランクマッチは開かない（プライベートルームは使える）
5. 表示された URL が `https://kanji-run-online.haniwa-dogu-sort.workers.dev` と合っているか確かめる

### 4. ゲーム本体の設定

`.env.production` の `VITE_TURNSTILE_SITE_KEY=` に、1 で出たサイトキーを入れる（公開してよい値）。サーバーの URL が 2・3 と違ったら直す。

### 5. GitHub に置いて公開

1. GitHub に新しいリポジトリを作る
2. リポジトリの Settings → Pages → Source を「GitHub Actions」にする
3. このフォルダを git で管理し、main に push する（push するとテスト → ビルド → 公開が自動で走る）

### 6. 公開後の確認

- ゲームを開いて1回遊ぶ、ランキングに載せる、ランクマッチとプライベートルームに入る
- `npx wrangler tail --env production --config server-online/wrangler.jsonc` でログを見る
- Cloudflare のダッシュボードの Workers → Metrics で、CPU の上限を超えたエラーが出ていないか（無料プランは1回 10ms。超えるなら Workers Paid 月 $5〜）

## 公開後の運用

- **記録の保存**：ランキングは各版の上位30件を残し、それ以外は90日で消す（毎日 3:30 の cron）
- **不正な記録を消す**：server/README.md の「管理者の削除」
- **更新**：main に push するとゲームが更新される。遊んでいる人がいるので、push・サーバーの deploy の時期は事前に決める
