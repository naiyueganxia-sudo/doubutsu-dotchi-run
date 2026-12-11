# ランキングのサーバー

「どうぶつどっち？どっち？ラン」のランキング。Cloudflare Workers ＋ D1。はにわと土偶（../haniwadoguu/server）と同じ考え方。
内部の名前は `kanji-run-ranking` のまま（Worker・D1 とも）。本番の公開・D1 の作成・secret の登録はユーザーが行う（下の「本番に出す手順」）。

## 手元の模擬サーバー

```
npm run server:db:local   # 手元のデータベースに表を当てる（server/migrations/。.wrangler/ に作られる。表を変えたら再実行）
npm run server:dev        # http://127.0.0.1:8789 で起動
```

- 鍵：`server/.dev.vars` の TOKEN_SECRET（手元専用）。
- ゲームから使うとき：`VITE_RANKING_API=http://127.0.0.1:8789` を付けて `npm run dev`（例：`.env.development.local` に書く）。
- API：`GET /api/run`・`GET /api/ranking`・`POST /api/scores`（src/net/rankingTypes.ts）。登録は名前ではなく動物（12種類の ID）。
- ゴースト（試作）：`GET /api/ghosts?n=&seed=`（表に載っている記録のうち操作記録つきを n 件。seed が同じ記録を優先）。登録で操作記録と版も保存する（migrations/0002）。ゴーストに出すのは、登録で本人が「出してよい」を選んだ記録だけ（ghostOk、migrations/0003。以前の行は出さない）。
- ゴーストの傾向（Q-44 の 22）：登録のとき（ghostOk のときだけ）に、検証で再生したゲームからコアの extractProfile で傾向（GhostProfile）を作って保存する（migrations/0004：ghost_profile・ghost_profile_version）。`/api/ghosts` は各記録に `profile` をつけて返す。保存した傾向の版が今の GHOST_VERSION と違う・ない記録は、選ばれたときに操作記録から作り直して書き戻す（1回の取得で ghostProfileRebuildMax 件まで。残りは `profile: null`）。
- 保存期間（Q-48）：上位（版ごとに表と同じ順で上から `retainTopPerVersion` 件＝仮値30）以外で、登録から `retentionMs`（90日）を過ぎた記録を、1日1回の cron（本番の設定だけ。UTC 18:30＝日本時間 3:30）で消す（index.ts の scheduled → handler.ts の purgeExpired）。ゴーストの候補は表の上位30件から選ぶので、ゴーストに出る記録は消えない。手元で試すには `http://127.0.0.1:8789/cdn-cgi/local/scheduled?time=<ミリ秒>`（手元では cron は自動で動かない）。
- 対戦のサーバー（server-online）は `GET /api/ghosts` をこのサーバーの workers.dev の URL で呼ぶ。同じアカウントの Worker どうしの fetch は、互換フラグ `global_fetch_strictly_public` がないとエラー 1042 になる（Cloudflare の文書）。server-online の本番の設定にはこのフラグが入っている（対戦担当）。

## 本番に出す手順（ユーザーが行う）

設定は `server/wrangler.jsonc` の `env.production`（Worker 名 `kanji-run-ranking`、workers_dev、ALLOWED_ORIGINS＝`https://naiyueganxia-sudo.github.io`、cron）。コマンドはこのフォルダ（twotakukuizu）の一番上で、PowerShell で打つ。

1. ログインして、はにわと同じアカウントか確かめる（ブラウザが開く）
   ```powershell
   npx wrangler login
   ```
   ```powershell
   npx wrangler whoami
   ```
2. D1 を作る。表示された `database_id` を `server/wrangler.jsonc` の **`env.production` の中の** `d1_databases` の `"REPLACE-WITH-D1-DATABASE-ID"` に入れる（上のほうの手元用のゼロの値は変えない。設定に自動で書き足すか聞かれたら断って手で入れる）
   ```powershell
   npx wrangler d1 create kanji-run-ranking
   ```
3. 表を作る（server/migrations/ の 0001〜を順に当てる。当てたものは D1 の d1_migrations 表に残り、2回目からは飛ばす）
   ```powershell
   npm run server:db:remote
   ```
4. 公開前の確かめ（アップロードしない。設定と束ねた大きさを見るだけ。いまは約116KiB）
   ```powershell
   npm run server:deploy:check
   ```
5. 公開する。表示された URL が、ゲームの `.env.production` の `VITE_RANKING_API`（`https://kanji-run-ranking.haniwa-dogu-sort.workers.dev`）と同じか確かめる
   ```powershell
   npm run server:deploy
   ```
6. 秘密の鍵を入れる（整理券の署名と接続元のハッシュに使う。手元の .dev.vars の値は使わない）。1行目で作った値を、2行目で聞かれたら貼る。鍵が入るまで API は 500 を返す（空の鍵では動かない）
   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```
   ```powershell
   npx wrangler secret put TOKEN_SECRET --env production --config server/wrangler.jsonc
   ```
7. 動いているか確かめる（`entries` が空の表と版が返る。`/api/run` で整理券が返れば鍵も入っている）
   ```powershell
   Invoke-RestMethod https://kanji-run-ranking.haniwa-dogu-sort.workers.dev/api/ranking
   ```
   ```powershell
   Invoke-RestMethod https://kanji-run-ranking.haniwa-dogu-sort.workers.dev/api/run
   ```
8. ログを見る（登録の失敗・cron の「purge: n 件を消した」など。CPU 時間はダッシュボードの Worker の Metrics でも見られる）
   ```powershell
   npx wrangler tail kanji-run-ranking --env production --config server/wrangler.jsonc
   ```

- あとで更新するとき：表を変えた（migrations に足した）ら `npm run server:db:remote` → `npm run server:deploy`。コードだけなら `npm run server:deploy`。
- 前の版に戻す：`npx wrangler rollback --env production --config server/wrangler.jsonc`（表の変更は戻らない）。
- ルール・データ・コース設定の版が上がると、表は新しい版で空から始まる（SPLIT_BY_VERSION。古い記録は消さずに隠れる。上位30件は残り、それ以外は90日で消える）。
- 注意：0001_init.sql は最初に古い表を消して作り直す（`DROP TABLE IF EXISTS scores`）。`npm run server:db:remote` は当て済みのものを飛ばすので安全だが、**0001 を手で `--file` 実行しない**。

## 管理者の削除（Q-42：不正な記録を消す）

ランキングの API の `id`（表の各行に入っている）で消す。`--remote` は本番のデータベースを直接変える。**取り消せない**。

1. 表を見て、消す行の id を確かめる（版は今の 'r3-d3-c4'。src/net/rankingTarget.ts の RANKING_VERSION）
   ```powershell
   npx wrangler d1 execute kanji-run-ranking --remote --env production --config server/wrangler.jsonc --command "SELECT id, animal, score, gates, play_ms, seed, ghost_ok, datetime(created_at / 1000, 'unixepoch') AS at FROM scores WHERE ver = 'r3-d3-c4' ORDER BY score DESC, created_at ASC LIMIT 40"
   ```
2. 念のため書き出しておく（任意。ファイルは手元に残る）
   ```powershell
   npx wrangler d1 export kanji-run-ranking --remote --env production --config server/wrangler.jsonc --output ranking-backup.sql
   ```
3. 消す（123 を消す行の id に。複数なら `WHERE id IN (123, 456)`）
   ```powershell
   npx wrangler d1 execute kanji-run-ranking --remote --env production --config server/wrangler.jsonc --command "DELETE FROM scores WHERE id = 123"
   ```
4. 1. をもう一度打って消えたことを確かめる。サイトの表・ゴーストには、Worker のキャッシュ（10秒）が切れたあとに反映される。

- 同じ人が続けて不正をするときの止め方（接続元の禁止など）は今はない（接続元は1時間で消えるハッシュだけ）。必要になったら相談。

## 無料プラン（CPU 10ms/回）に収まるかの見込み（Q-41）

このPC（Node）で測った値。**Cloudflare 上の値ではない**（公開後に Metrics の CPU 時間で確かめる）。

| 記録 | ゲート | 登録：骨組みの検証 | 登録：傾向の作成 | ゴースト取得時の作り直し（1回1件まで） |
|---|---|---|---|---|
| 中 | 122 | 0.09ms | 0.04ms | 0.09ms |
| 長い | 1,365 | 0.54ms | 0.12ms | 0.65ms |
| 2時間近く（上限） | 11,284 | 3.9ms | 1.1ms | 6.2ms |

- 登録1回の通し（JSON・整理券・検証・傾向・保存）は、ふつうのプレイで 1〜2ms、最も長いプレイ（ゲーム内2時間が再計算の上限）で 約5ms。→ **10ms に収まる見込み**。
- 余裕は2倍ほど。Cloudflare の機械がこのPCより遅い・起動直後で温まっていない、などで最長のプレイだけ超えるおそれは残る。超えると、その登録だけ失敗する（エラー 1102。整理券は使われないので、もう一度送れる）。
- 起動時に問題データを読む（このPCで約48ms）。起動は別の上限（1秒）で、1回の CPU に数えるかは Cloudflare の文書に書かれていない。
- cron の削除は SQL 1回だけで、CPU はほぼ使わない（無料の cron も CPU 10ms）。D1 の読み書きの上限（無料：1日に読み 500万行・書き 10万行。DELETE も書きに数える）にも十分収まる。
