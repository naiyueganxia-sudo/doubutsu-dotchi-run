# とりまとめ計画（Phase 1〜3）

作成：とりまとめセッション（2026-11-28）。子セッションはこの文書を前提に作業し、変えたい点はとりまとめに報告する。

## 1. 既存環境の調査結果

- **はにわと土偶**（../haniwadoguu）：Vite 8 ＋ TypeScript 7 ＋ Vitest 4、Canvas。`src/core` は DOM に依存しない決定的なゲーム本体で、シード＋操作記録からサーバーで再計算できる（`RULE_VERSION`、時刻はミリ秒単位に量子化、mulberry32）。ランキングは Cloudflare Workers ＋ D1。**この構成と考え方を踏襲する。**
- **七福ゲームサーバー**（../shichifukuserver）：**まだ設計段階**（未承認・未実装）。ゲームは iframe 内で動き、本体と postMessage で通信（`sf.play.start` / `sf.score.submit` / `sf.pause` など、design/sdk-v1.md）。新作は L1「参考記録」で公開し、公式（L2）には操作ログと検証モジュールが必要。
  - **対戦（リアルタイム・マッチング）は七福の要件にも設計にもない**。自由設定ごとのランキング区分もない。プレイ時間上限 play_ttl は最大2時間。
  - → 今は統合しない。ただし「シード・操作記録・ルール版・データ版」で再現できる構造にしておく。

## 2. 構成

```
src/core/    ゲーム本体（DOM非依存・決定的）：config, rng, tempo, lane, reward, types, game, replay
src/course/  コース生成：タグ条件, 切替ポリシー, 履歴抽選, 正解方向, 妥当性検証, 生成器, ルール(match)
src/data/    問題データ（概念ID中心）と DATA_VERSION
src/app/     画面遷移・ループ・時計・保存
src/input/   入力 → 共通命令 {lane, t}
src/render/  2.5D 疑似遠近の Canvas 描画・演出
src/ui/      HUD・各画面・開発者画面
src/audio/   効果音
sim/         プレイヤーモデルによるシミュレーション（プリセット×B/C を同一シードで比較）
tests/       Vitest
```

## 3. ファイルの担当（同時編集の禁止）

| 担当 | ファイル |
|---|---|
| 設計ドキュメント | docs/01_design.md, docs/DECISIONS.md, docs/OPEN_QUESTIONS.md, docs/PROGRESS.md |
| コア | src/core/**（types.ts を除く）, tests/core-*.test.ts, sim/** |
| コース生成 | src/course/**, src/data/**, tests/course-*.test.ts, tests/data-*.test.ts |
| 画面・描画・入力 | index.html, src/main.ts, src/app/**, src/input/**, src/render/**, src/ui/**, src/audio/**（bgm を除く） |
| BGM（2026-11-30 追加） | src/audio/bgm*.ts, tests/audio-*.test.ts（画面への組み込みは画面担当） |
| ランキング（2026-12-01 追加） | server/**, src/net/**, src/ui/ranking*.ts, tests/server-*.test.ts, tests/net-*.test.ts, tests/ranking-*.test.ts、package.json の devDependencies・server 用 scripts の追加（画面への組み込みは画面担当） |
| オンライン対戦・プライベートルーム（2026-12-01 追加） | server-online/**, src/online/**, tests/online-*.test.ts, docs/online-design.md、package.json の online 用 scripts の追加（画面への組み込みは画面担当。対戦のルール本体は src/core/versus.ts を使い、変更が要ればコア担当へ） |
| とりまとめ | CLAUDE.md, docs/00_hub_plan.md, src/core/types.ts（接続仕様）, package.json 等の設定 |

## 4. 接続仕様（src/core/types.ts）

- `CourseSource.get(i)` がゲート i の `GateContent`（問題・左右の選択肢・正解レーン・meta）を返す。生成は番号順・決定的で、一度作ったら変えない。
- コース生成は `LevelOfGate`（ゲート番号 → {q, c}）を受け取り、ゲートの難易度を**ゲート番号で**決める（いつ生成されたかに依存しない）。
- 構築例：`const tempo = new Tempo(cfg); const course = new CourseGenerator({ seed, course: courseCfg, levelOf: i => tempo.stateForGate(i) }); const game = new Game(cfg, course, tempo);`

## 5. 決めてある細部（とりまとめの暫定案。DECISIONS では「提案」扱い）

### 5.1 時間と位置
- ゲーム時刻は**整数ミリ秒**。入力時刻も整数に切り捨て、現在時刻より前なら現在時刻に寄せる。
- ゲート通過時刻：`T[0] = round(leadInGates × 通過間隔(レベル0))`、`T[i] = T[i-1] + 通過間隔(ゲート i のレベル)`。ゲート i のレベル = floor(i / levelStepGates)。**速度はレベルの境目のゲートを通過した直後から変わる**。
- 前進位置 D（ゲート単位）：T[i-1]〜T[i] の間で i-1 → i を線形補間。ゲート i は D = i にある。描画は d = i − D で遠近をつける。

### 5.2 移動と判定（実装済み：src/core/lane.ts）
- 横位置は整数 0..M（M = 移動ms）。B方式はヒステリシスつきの閾値（θ=0.5 中央線、θ=1 完了）。**θ=0 ならC方式と判定が一致する**（OPEN_QUESTIONS に記載すること）。
- **同時刻の順序：時刻 T のゲート判定は、時刻 T 未満の入力だけを反映する。T ちょうどの入力は判定の後に適用（次のゲート扱い）。** B方式で閾値ちょうどに達した場合は切替済みとみなす（以上）。
  - 理由：フレーム処理（advanceTo(now) は T ≤ now を判定）と再生（input(t) は先に advanceTo(t)）で順序が一致し、記録から完全に再現できるため。
- ゲート通過時の処理順：①判定 ②得点 ③バリア／報酬ゲージ ④終了判定（バリア0なら終了、以降は行わない）⑤レベル上昇の通知。1ゲートにつき判定・報酬は1回だけ。

### 5.3 得点（すべて整数計算）
- 速度倍率（100倍の整数）：`effective` = round(100 × 最初の間隔 ÷ 今の間隔)／`step` = round(100 × (1 + 増分 × 速度上昇回数))。既定は effective（未確定）。
- 難易度倍率（100倍）= 100 + round(100wQ)×(qDiff−1) + round(100wC)×(cDiff−1)。~~qDiff・cDiff は実際に出たゲートの難易度（meta）~~ → **2026-12-08 ユーザー決定（Q-41「軽い検証」）：meta.plannedQDiff・plannedCDiff（乱数列 course.plan で決まる予定の難易度）で数える**。問題を作らない骨組みのコース（src/course/plan.ts）で再計算できるようにするため。qDiff・cDiff は実際に出た難易度として統計・結果画面に残る。
- 正解点 = floor(基礎点 × 速度倍率100 × 難易度倍率100 ÷ 10000)。ボーナス = floor(区間合計 × round(100×換算率) ÷ 100)（実装済み：reward.ts）。

### 5.4 バリア
- バリアが0になったゲートで終了（初期3なら3回目のミスで終了）。「0枚でもう1回ミスで終了」とも読めるため OPEN_QUESTIONS に記載。

### 5.5 統計（1ゲートごとの記録）
ゲート番号、問題ID・不正解候補ID・ルール・表現、左右配置、正解レーン・判定レーン、正誤、得点、速度（通過間隔）、判定方式、ゲート時刻、直前の入力時刻、データ版、**移動遅延ミスの推定**（B方式で目標レーンは正解だったが判定時に届いていなかった）。

### 5.6 コース生成の方針
- 乱数は用途ごとに別の列（`stream(seed, 'question')`, `'direction'`, `'genre'`, `'cosmetic'` など。rng.ts の stream）。正解方向の設定を変えても問題の並びは変わらない。
- 初期ルールは「一致」のみ（問題の表現 → 回答の表現。例：漢字→ひらがな、絵文字→漢字）。ラベル例「よみは？」「漢字は？」。
- 妥当性検証：同一表示・同義・同音同表記（例：柿／牡蠣はどちらも「かき」）・曖昧な絵文字を除外。タグ未登録を「属性なし」とはみなさない。候補不足は「難易度を下げる → 不正解候補のタグ条件を緩める → 別の問題を抽選 → 利用不可（例外）」の有限回フォールバック。
- 再出題は履歴による重み付き抽選（直近ほど重みを下げるが0にしない）。左右が入れ替わっても組み合わせは同じ扱い。
- 正解方向：既定は独立50:50。開発者設定で左寄り・右寄り・切替多め/少なめ・シードで個性を抽選。
- ジャンル・表現の切替ポリシー：固定／区間（N問ごと、順番 or ランダム）／毎問。

### 5.7 テンポの注意
最短0.4秒・移動150msだと、B方式（θ=0.5）では前のゲート通過後 約325ms 以内に入力が必要。視界3ゲートなら1問を読める時間は約1.2秒。シミュレーションと試遊で確認する。

## 6. 進め方

1. 並行：設計ドキュメント／コア（game・replay・テスト・sim）／コース生成（データ・生成・検証・テスト）
2. 1 が終わったら：画面・描画・入力・開発者画面・結果画面（ソロ試遊版）
3. 統合確認：ブラウザで試遊、`npm test`、`npm run sim` の比較表
4. 確認事項を OPEN_QUESTIONS にまとめ、ユーザーへ報告
