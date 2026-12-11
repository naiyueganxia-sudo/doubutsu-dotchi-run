# どうぶつどっち？どっち？ラン（旧仮称：漢字ラン）

「はにわと土偶」（../haniwadoguu）の第二弾。かわいい動物が自動前進し、二択の扉を突破するエンドレスアクション。
**学習ゲームではなく、楽しさ・爽快感・繰り返し遊びたくなることを最優先**にする。

## 作業開始時に読むもの

1. [docs/00_hub_plan.md](docs/00_hub_plan.md) — とりまとめの計画：構成、ファイルの担当、接続仕様、決めてある細部
2. [docs/spec/00_original_instruction.md](docs/spec/00_original_instruction.md) — 開発指示書の原文（**編集しない**）
3. docs/DECISIONS.md・docs/OPEN_QUESTIONS.md・docs/PROGRESS.md（設計担当セッションが作成）

## 作業ルール（ユーザー指示）

- **確定仕様と仮設定を区別する。未確定事項を独断で確定しない。** 仮値はすべて設定（src/core/config.ts など）に置き、開発者画面から変えられるようにする。
- 移動判定方式（B/C）・ゲームテンポ・報酬バランスは、**同じシードで後から比較検証できる構造**にする。
- 仕様の矛盾や検討事項は docs/OPEN_QUESTIONS.md に「暫定案と影響」をつけて追記する。
- 返答とドキュメントは日本語。
- このフォルダには複数のセッションが同時に入る（git なし）。**自分の担当ファイルだけを編集する**（担当は 00_hub_plan.md 3章）。担当外の変更が必要なら、とりまとめに報告する。
- 既存サービス（はにわ・七福サーバー）の改変、本番公開、git の commit/push はしない。

## 技術構成

Vite ＋ TypeScript ＋ Vitest、フレームワークなし、Canvas 描画（第一弾と同じ）。
- `npm run dev` / `npm test` / `npm run typecheck` / `npm run sim`
- import は `.ts` 拡張子つきで書く（`node sim/sim.ts` でそのまま動かすため）。enum・コンストラクタ引数プロパティは使わない（Node の型除去で動かない）。
