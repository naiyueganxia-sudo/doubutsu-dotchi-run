-- 漢字ラン（仮）ランキングのデータベース（Cloudflare D1。はにわ server/schema.sql と同じ考え方）
-- ランキングは1つ（R-10：一般向けの設定 OFFICIAL のプレイだけ）。版（ver）で分けて表示する
-- 名前は使わず、登録する人が選んだ動物（12種類の ID）を載せる（2026-12-01 ユーザー決定「名前入力なし 動物を選んで登録」）
-- 当て方：npm run server:db:local（wrangler d1 migrations apply。当てた記録は d1_migrations 表に残り、2回目からは飛ばす）

-- 名前の列で作った古い手元の表（以前の server/schema.sql）が残っていれば作り直す。
-- 名前は動物に置き換えられないため移さない（公開前で、手元の確認用の記録だけ。本番の表はまだない）
DROP TABLE IF EXISTS scores;

CREATE TABLE scores (
  id         INTEGER PRIMARY KEY,
  run_id     TEXT    NOT NULL UNIQUE,  -- 整理券のランダムID（使い回し防止）
  ver        TEXT    NOT NULL,         -- 版 'r{ルール}-d{データ}-c{コース設定}'
  animal     TEXT    NOT NULL,         -- 動物の ID（受け付けるのは src/render/animals.ts の12種類だけ。確認はサーバーの処理で行う）
  score      INTEGER NOT NULL,
  gates      INTEGER NOT NULL,         -- 通過ゲート数
  level      INTEGER NOT NULL,         -- 到達レベル
  correct    INTEGER NOT NULL,
  max_combo  INTEGER NOT NULL,
  play_ms    INTEGER NOT NULL,         -- ゲーム内のプレイ時間（ミス後の停止を含む）
  seed       INTEGER NOT NULL,         -- 整理券のシード（あとで再計算・確認するため）
  created_at INTEGER NOT NULL          -- 登録時刻（ミリ秒）
);
CREATE INDEX IF NOT EXISTS scores_rank ON scores (ver, score DESC, created_at ASC);

-- 連続投稿の判定用（接続元はハッシュ。1時間で消す）
CREATE TABLE IF NOT EXISTS rate (
  ip_hash TEXT    NOT NULL,
  at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_ip ON rate (ip_hash, at);
CREATE INDEX IF NOT EXISTS rate_at ON rate (at);
