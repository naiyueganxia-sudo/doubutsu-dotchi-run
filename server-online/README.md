# 対戦（ランクマッチ／プライベートルーム）のサーバー（手元の模擬サーバー）

Cloudflare Workers ＋ Durable Objects ＋ WebSocket。設計は [docs/online-design.md](../docs/online-design.md)。**本番の設定（wrangler.jsonc の env.production）と手順は docs/online-design.md 20章**（`npm run online:deploy:check`＝アップロードしない試し、`npm run online:deploy`＝本番へ。deploy・secret の登録はユーザーが行う）。

初めて手元で動かすときは、`server-online/.dev.vars.example` を `server-online/.dev.vars` にコピーする（手元の仮の秘密の値。.dev.vars は git に載らない）。

```
npm run server:dev      # http://127.0.0.1:8789 ランキングのサーバー（ランクマッチのゴーストの記録の取り先。止まっていても CPU で埋めて動く）
npm run online:dev      # http://127.0.0.1:8795 で起動（wrangler dev。Durable Object も手元で動く）
npm run dev             # 別のターミナルで
# 確認用ページ：http://localhost:5173/src/online/demo.html（タブを2つ以上）
#               http://localhost:5173/src/online/demo-split.html（1画面に2人。背景のタブは描画が止まるため）
#               「ランクマッチ」ボタンで待ち行列へ（?auto=1&missFrom=N で自動で走る。&base=URL で通信先）
```

- ランクマッチ：受付 `GET /api/online/ranked/ws`（Durable Object `Ranked`、1つ。`src/ranked.ts` の `RankedLobby`）が Turnstile・端末の鍵を確かめて、部屋に入る券を渡す（goto）。待ち行列と対戦は試合ごとの部屋 `GET /api/online/ranked/rooms/:部屋/ws`（Durable Object `Room` の `ranked:<部屋>`）。設計は docs/online-design.md 12章・16.8。
- 回数制限：Durable Object `Guard`（IP ごと。`src/guard.ts`）。署名：`src/sign.ts`（端末の鍵・券）。
- 手元の仮の秘密の値は `server-online/.dev.vars`（wrangler dev だけが読む。deploy には載らない）：`SIGN_SECRET`（署名の秘密の値）、`TURNSTILE_SECRET`（Cloudflare 公開のテスト用シークレット。いつも通る）。本番は `wrangler secret put … --env production` で入れる（入るまでランクマッチは開かない：REQUIRE_SECRETS）。ブラウザ側のサイトキーはビルド時の `VITE_TURNSTILE_SITE_KEY`（なければテスト用キー）。
- ゴーストの記録の取り先：wrangler.jsonc の `RANKING_API`（手元 `http://127.0.0.1:8789`）。止まっている場合を試すときは `--var RANKING_API:http://127.0.0.1:8799` のように何も動いていない場所を指す。

- 通信先を変えるとき：`VITE_ONLINE_API=http://127.0.0.1:8795`（確認用ページは未設定ならこの値を使う）。
- ファイル：`src/index.ts`（Worker の入口と Durable Object `Room`・`Ranked`、ゴーストの取り先）、`src/room.ts`（部屋の状態。ランクマッチの待ち行列もここ。実行環境に依存しない）、`src/ranked.ts`（ランクマッチの振り分け）、`src/match.ts`（対戦の進行。core の Versus を動かす判定の正本）。
- Worker の入口（src/index.ts）は関数・クラス以外を export できない（workerd が起動しない）。
- 共用のもの（ブラウザと同じ）：`src/online/config.ts`（設定・暫定値）、`src/online/protocol.ts`（通信の形）、`src/online/setup.ts`（対戦の組み立て）。
- テスト：`tests/online-room.test.ts`（仮想の時計で本物のクライアントと部屋をつなぐ）、`tests/online-ranked.test.ts`（ランクマッチ）、`tests/online-parts.test.ts`、模擬環境 `tests/online-harness.ts`。
- 部屋の状態はメモリだけ（Durable Object が止まると消える。試作）。
- 公開（docs/online-design.md 20章）：本番の値は env.production に書いた（ALLOWED_ORIGINS・RANKING_API・ALLOW_DEV_PREFS 空）。残り：ユーザーが deploy・secret の登録・Turnstile のウィジェット作成。無料プランの見込みは 20.3（時間の枠＝約280部屋／日がいちばん先に当たる。CPU 10ms は1回ぶんは収まるが、タイマーの数え方が公式に書かれていない）。
