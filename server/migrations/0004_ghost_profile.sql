-- ゴーストの傾向（Q-44 の 22、R-49。コアの提案 (a)）：登録のときに1回だけ作って保存する（JSON。コアの GhostProfile）
-- ghost_profile_version は作ったときの GHOST_VERSION。今の GHOST_VERSION と違う（または NULL）行は、/api/ghosts で選ばれたときに
-- 保存した操作記録から作り直して書き戻す（1回の取得で作り直すのは rankingConfig の ghostProfileRebuildMax 件まで）
-- 暫定：この列ができる前の行は NULL。ghost_ok = 0 の行（Q-48 より前の行を含む。T-91）は今までどおりゴーストに出さないので、作らない
ALTER TABLE scores ADD COLUMN ghost_profile TEXT;
ALTER TABLE scores ADD COLUMN ghost_profile_version INTEGER;
