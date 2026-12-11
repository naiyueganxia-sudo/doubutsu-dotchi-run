-- ゴースト CPU の試作用：登録した記録の操作記録（log）と版（ルール・データ・コース設定）も残す（2026-12-01）
-- log は検証のために受け取った送信の log をそのまま（src/core/replay.ts の encodeLog 形式）。
-- これより前の行は log・版が NULL（ゴーストには使わない。ランキングにはそのまま出る）
ALTER TABLE scores ADD COLUMN log TEXT;
ALTER TABLE scores ADD COLUMN rule_version INTEGER;
ALTER TABLE scores ADD COLUMN data_version INTEGER;
ALTER TABLE scores ADD COLUMN course_version INTEGER;
