/**
 * ゲームの調整値。
 *
 * 指示書で「仮値」「仮案」とされた値はすべてここに置き、開発者画面から変えられるようにする。
 * 値ごとの確定／仮の区別は PARAM_STATUS と docs/DECISIONS.md を参照。
 * ここの既定値やコアの計算を変えたら RULE_VERSION を上げる（同じシード・同じ操作でも結果が変わるため）。
 */
/**
 * 2：ミス後の停止（recovery.pauseMs）を追加。ミスのあとのゲート時刻が変わる
 * 3：得点の難易度倍率を予定の難易度（meta.plannedQDiff / plannedCDiff）で数える（Q-41「軽い検証」）
 */
export const RULE_VERSION = 3;

export type Lane = 0 | 1; // 0 = 左, 1 = 右
export const LEFT: Lane = 0;
export const RIGHT: Lane = 1;

/** B = 到達時の実位置で判定 / C = 入力先レーンで即時判定（描画のみ補間） */
export type JudgeMode = 'B' | 'C';

/** レベル上昇で上がるもの */
export type LevelUpKind = 'speed' | 'choice' | 'question';

export type TempoPresetId = 'short' | 'standard' | 'long';

export interface TempoParams {
  /** 最初のゲート通過間隔（ミリ秒） */
  initialIntervalMs: number;
  /** 最短のゲート通過間隔（ミリ秒）＝速度の上限 */
  minIntervalMs: number;
  /** 何ゲート通過ごとにレベルが1上がるか */
  levelStepGates: number;
}

/** 指示書 第3章の試験プリセット（すべて仮値） */
export const TEMPO_PRESETS: Record<TempoPresetId, TempoParams & { label: string }> = {
  short: { label: '短時間', initialIntervalMs: 1500, minIntervalMs: 400, levelStepGates: 5 },
  standard: { label: '標準', initialIntervalMs: 2000, minIntervalMs: 500, levelStepGates: 10 },
  long: { label: '長時間', initialIntervalMs: 2500, minIntervalMs: 600, levelStepGates: 15 },
};
export const TEMPO_ORDER: readonly TempoPresetId[] = ['short', 'standard', 'long'];

/**
 * 上限に達した種類のレベル上昇が来たときの扱い（未確定・設定化）
 * - noop：その回は何も上がらない（レベル数だけ進む）
 * - next：パターン上の次の、まだ上限でない種類を上げる
 */
export type CappedStepPolicy = 'noop' | 'next';

/** 得点に使う速度倍率（未確定・設定化） */
export type SpeedMultMode =
  /** 実際の速さの比（最初の通過間隔 ÷ 今の通過間隔）。上限で頭打ち */
  | 'effective'
  /** 1 + 増分 × 速度上昇回数（上限後は増えない） */
  | 'step';

export interface GameConfig {
  tempo: TempoParams;
  /** 速度上昇1回あたりの速度倍率の増分（仮値 0.2） */
  speedMultStep: number;
  /** レベル上昇の順番。例：速度→選択肢→速度→問題（仮案） */
  levelUpPattern: readonly LevelUpKind[];
  cappedStepPolicy: CappedStepPolicy;
  /** 問題自体の難易度レベル（開始・上限） */
  questionLevelStart: number;
  questionLevelMax: number;
  /** 選択肢（不正解候補）の難易度レベル（開始・上限） */
  choiceLevelStart: number;
  choiceLevelMax: number;

  judge: {
    mode: JudgeMode;
    /**
     * B方式でレーンが切り替わったとみなす移動量（0〜1）。
     * 0.5 = 中央線を越えたら、1.0 = 移動完了で。0 にすると判定上はC方式と同じになる。
     */
    thresholdB: number;
  };
  /** 左右移動にかかる時間（ミリ秒、仮値 150） */
  moveMs: number;
  /** 初期レーン（暫定：左） */
  initialLane: Lane;
  /** 開始から最初のゲートまでの距離（ゲート間隔の何倍か） */
  leadInGates: number;

  barrier: { initial: number; max: number };
  /**
   * ミス後の停止（ユーザーの試遊要望。仮値）。
   * バリアが残るミスのゲート通過時刻から pauseMs のあいだ前進を止め、以降のゲート時刻をすべて pauseMs 後ろにずらす。
   * 0 で無効。止まっている間もレーン移動の入力は受け付ける。ソロ用（対戦での扱いは未定）
   */
  recovery: { pauseMs: number };
  reward: {
    /** 最初の必要正解数（例 10） */
    initialRequired: number;
    /** 基本増加幅（例 5）。n回獲得後の必要数 = 初期 + 増加幅 × n(n+1)/2 */
    step: number;
    /** 満タン時のボーナス換算率（仮値 0.5） */
    bonusRate: number;
  };
  score: {
    /** 基礎点（100） */
    base: number;
    speedMultMode: SpeedMultMode;
    /** 問題難易度倍率 = 1 + wQ×(問題難易度−1) + wC×(選択肢難易度−1)（仮案） */
    diffWeightQ: number;
    diffWeightC: number;
  };
  view: {
    /** 何ゲート先まで表示するか */
    gatesAhead: number;
    /** 遠近の強さ（小さいほど遠くが小さくなる） */
    focal: number;
    /** 文字の最低サイズ（CSS px） */
    minFontPx: number;
  };
}

export function presetTempo(id: TempoPresetId): TempoParams {
  const p = TEMPO_PRESETS[id];
  return { initialIntervalMs: p.initialIntervalMs, minIntervalMs: p.minIntervalMs, levelStepGates: p.levelStepGates };
}

export function defaultConfig(tempo: TempoPresetId = 'standard'): GameConfig {
  return {
    tempo: presetTempo(tempo),
    speedMultStep: 0.2,
    levelUpPattern: ['speed', 'choice', 'speed', 'question'],
    cappedStepPolicy: 'noop',
    questionLevelStart: 1,
    questionLevelMax: 3,
    choiceLevelStart: 1,
    choiceLevelMax: 3,
    judge: { mode: 'B', thresholdB: 0.5 },
    moveMs: 150,
    initialLane: LEFT,
    leadInGates: 1.5,
    barrier: { initial: 3, max: 3 },
    recovery: { pauseMs: 3000 },
    reward: { initialRequired: 10, step: 5, bonusRate: 0.5 },
    score: { base: 100, speedMultMode: 'effective', diffWeightQ: 0.25, diffWeightC: 0.25 },
    view: { gatesAhead: 3, focal: 1.6, minFontPx: 14 },
  };
}

export function cloneConfig(c: GameConfig): GameConfig {
  return JSON.parse(JSON.stringify(c)) as GameConfig;
}

// ---- 一般向けの設定（公式設定）。画面・sim・テストはここを使う（U-29、ユーザー決定 2026-12-10） ----

/** 一般向けのテンポの元（R-10：標準だけ） */
export const OFFICIAL_TEMPO_PRESET: TempoPresetId = 'standard';
/** 一般向けのコース（R-10：ミックス）。コースのプリセット ID（src/course の COURSE_PRESETS） */
export const OFFICIAL_COURSE_PRESET = 'mix';
/**
 * 一般向けの時間の間隔（R-04「最初広め・加速強め」：最初の間隔 ×1.25・最短はそのまま・速度倍率の増分 0.3。50ms 単位に丸める）。
 * TEMPO_PRESETS（指示書の短・標準・長）の値は変えずに、ここで上書きする
 */
export const OFFICIAL_INTERVAL = { initialScale: 1.25, minScale: 1, speedMultStep: 0.3 } as const;

/**
 * 一般向けの設定（R-10：標準テンポ＋最初広め加速強め 2500→500ms・10問ごと・増分0.3、バリア3/3、判定 B θ0.5、ミス後の停止3000ms。値はすべて仮値）。
 * 画面の通常プレイ（applyInterval('ramp', defaultConfig('standard'))）と同じ値・同じ項目の順（設定のハッシュが同じになる）。
 * 呼ぶたびに新しいオブジェクトを返す
 */
export function officialConfig(): GameConfig {
  const c = defaultConfig(OFFICIAL_TEMPO_PRESET);
  const r50 = (v: number) => Math.round(v / 50) * 50;
  c.tempo = {
    ...c.tempo,
    initialIntervalMs: r50(c.tempo.initialIntervalMs * OFFICIAL_INTERVAL.initialScale),
    minIntervalMs: r50(c.tempo.minIntervalMs * OFFICIAL_INTERVAL.minScale),
  };
  c.speedMultStep = OFFICIAL_INTERVAL.speedMultStep;
  return c;
}

/** 値の状態。fixed = 指示書で確定 / provisional = 指示書の仮値・仮案 / proposal = Claude の暫定案 */
export type ParamStatus = 'fixed' | 'provisional' | 'proposal';

export const PARAM_STATUS: Record<string, { status: ParamStatus; note: string }> = {
  'tempo.*': { status: 'provisional', note: '試験プリセット3種はすべて仮値（指示書3章）' },
  speedMultStep: { status: 'provisional', note: '速度倍率の増分0.2は仮値' },
  levelUpPattern: { status: 'provisional', note: '速度→選択肢→速度→問題は「案」' },
  cappedStepPolicy: { status: 'proposal', note: '上限到達後のレベル上昇の扱いは未定義' },
  'questionLevel*/choiceLevel*': { status: 'proposal', note: '難易度段階数3はサンプルデータに合わせた暫定' },
  'judge.mode': { status: 'fixed', note: 'B/Cの2方式を用意することは確定。どちらを採用するかは未定' },
  'judge.thresholdB': { status: 'provisional', note: '中央線/完了の閾値は調整可能とされている' },
  moveMs: { status: 'provisional', note: '左右移動150msは仮値' },
  initialLane: { status: 'provisional', note: '初期レーンは暫定左' },
  leadInGates: { status: 'proposal', note: '開始から最初のゲートまでの距離' },
  'barrier.*': { status: 'provisional', note: '初期・最大3枚は仮値' },
  'recovery.pauseMs': { status: 'provisional', note: 'ミス後の停止はユーザーの試遊要望で追加。3000msは仮値、0で無効。対戦での扱いは未定' },
  'reward.initialRequired/step': { status: 'fixed', note: '式は確定。10/5は例示' },
  'reward.bonusRate': { status: 'provisional', note: '換算率50%は仮値' },
  'score.base': { status: 'fixed', note: '基礎点100' },
  'score.speedMultMode': { status: 'proposal', note: '速度倍率の定義（実速度比/段階）は未定義' },
  'score.diffWeight*': { status: 'proposal', note: '問題難易度倍率の設計はClaudeの提案事項' },
  'view.*': { status: 'proposal', note: '表示距離・遠近・最低文字サイズは検証用の暫定値' },
};

// ---- 対戦（CPU 対戦）。ソロの GameConfig とは別に持つ ----

/**
 * 対戦の進行・順位付け・CPU・動物割り当てのルール版。ソロの RULE_VERSION とは別に数える。
 * 対戦の再現には RULE_VERSION（各プレイヤーのゲーム）と VERSUS_RULE_VERSION の両方が要る。
 * 1：脱落時刻で順位／2：通過ゲート数 → スコアで順位（Q-39）／3：最後の1人は前の人を越えるまで走る（survivor 'lead' が既定）
 * 4：CPU の正誤・読む時間を予定の難易度で決める（Q-41。骨組みのコースでも同じ対戦になる）
 * 5：普通の CPU にも決める時間の分布と迷いを入れる（Q-44 の 24、R-49 ユーザー決定 2026-12-11。cpuStyle 'human' が既定）
 */
export const VERSUS_RULE_VERSION = 5;

/** CPU の強さ（強さを選ぶのではなく、混ぜて割り当てる） */
export type CpuLevel = 'weak' | 'normal' | 'strong';
export const CPU_LEVELS: readonly CpuLevel[] = ['weak', 'normal', 'strong'];
export const CPU_LEVEL_LABEL: Record<CpuLevel, string> = { weak: 'よわい', normal: 'ふつう', strong: 'つよい' };

/**
 * CPU の振る舞い（すべて仮値。sim/model.ts のゆっくり・ふつう・上級と同じ値から始める）。
 * - 正答率 = baseAcc − accDropQ×(qDiff−1) − accDropC×(cDiff−1)。外れたら反対レーンを選ぶ
 * - 読む時間：対数正規（中央値 readMedianMs + readPerDiffMs×((qDiff−1)+(cDiff−1))、ばらつき readSigma）
 * - qDiff・cDiff は予定の難易度（meta.plannedQDiff / plannedCDiff。Q-41。骨組みのコースでも同じ振る舞いにするため）
 * - 反応（前のゲートを通ってから動けるまで）：正規（motorMeanMs ± motorSdMs、最低30ms）
 * - 決める時間（Q-44 の 24。cpuStyle 'human' のとき）：前のゲートの通過（停止のあとは再開）から動くまで。
 *   対数正規（中央 decideMedianMs、ばらつき decideSigma）× (通過間隔 ÷ 2000)^decideSpeedExp。読み終えより前には動かない
 * - 迷い（cpuStyle 'human'）：waver の割合で、一度動いてから入れ直す（最後に決めたレーンへ。入れ直しの間隔 150〜350ms）
 */
export interface CpuProfile {
  baseAcc: number;
  accDropQ: number;
  accDropC: number;
  readMedianMs: number;
  readPerDiffMs: number;
  readSigma: number;
  motorMeanMs: number;
  motorSdMs: number;
  decideMedianMs: number;
  decideSigma: number;
  decideSpeedExp: number;
  waver: number;
}

export interface VersusConfig {
  /** 人数（自分＋CPU）の下限・上限（指示書：最低2人・最大8人） */
  minPlayers: number;
  maxPlayers: number;
  /** CPU の強さの混ぜ方（重み）。人数に比例して配分し、端数と並び順はシードで抽選 */
  cpuMix: Record<CpuLevel, number>;
  cpu: Record<CpuLevel, CpuProfile>;
  /**
   * 普通の CPU の動き方（Q-44 の 24、R-49）。human = 決める時間の分布と迷いを入れる（既定）／
   * plain = 前のゲートを通ったら反応時間ですぐ動く（版4までの動き。比較用）
   */
  cpuStyle: 'human' | 'plain';
  /** ゴースト（ランキングの記録から作る CPU。src/core/ghost.ts）。すべて仮値 */
  ghost: GhostParams;
  /**
   * 順位で、通過ゲート数・スコアがどちらも同じ人の扱い（暫定。OPEN_QUESTIONS）。
   * same = 同順位（指示書 C-55「同点は同順位」）／ time = あとまで残った方が上（同じ時刻なら同順位）
   */
  rankTie: 'same' | 'time';
  /**
   * 最後の1人の扱い（既定 lead はユーザー決定 2026-12-08「前の人を越えるまで走る」。wins は比較用）。
   * lead = 脱落した全員より上（通過ゲート数 → スコア）になった時点で勝利。それまでは1人で走り続け、
   *        途中で脱落したら全員をゲート数・スコアで並べる（1位が勝者）
   * wins = 残った時点で勝利・1位（脱落した人より通過ゲートが少なくても1位。比較用）
   */
  survivor: 'wins' | 'lead';
}

export interface GhostParams {
  /** 記録をまねられないとき、通過ゲート数で普通の CPU の強さを選ぶ境目 [ふつう以上, つよい以上] */
  fallbackGates: [number, number];
  /** 正解率を全体の正解率へ寄せる強さ（擬似的な件数）。少ない件数の区分を信じすぎないため */
  smoothK: number;
  /** 記録にない速さ（その人が経験していない速度）での正解率の低下（速度1段ごと） */
  unseenAccDrop: number;
  /** 記録にない速さでの「決めるまでの時間」の縮め方：時間 × (今の間隔 ÷ 記録の間隔)^この値 */
  latencyScaleExp: number;
  /** この件数未満の速さの区分は、近い速さの区分とまとめて使う */
  minSamples: number;
  /** 決めるまでの時間に掛けるゆらぎ（対数正規の σ。同じ値のくり返しを避ける） */
  jitterSigma: number;
  /** 迷う（入れ直す）割合を寄せる事前値 */
  waverPrior: number;
}

export function defaultVersusConfig(): VersusConfig {
  return {
    minPlayers: 2,
    maxPlayers: 8,
    cpuMix: { weak: 1, normal: 1, strong: 1 },
    cpu: {
      weak: { baseAcc: 0.88, accDropQ: 0.06, accDropC: 0.05, readMedianMs: 950, readPerDiffMs: 120, readSigma: 0.35, motorMeanMs: 230, motorSdMs: 50, decideMedianMs: 650, decideSigma: 0.45, decideSpeedExp: 0.5, waver: 0.12 },
      normal: { baseAcc: 0.93, accDropQ: 0.05, accDropC: 0.04, readMedianMs: 700, readPerDiffMs: 90, readSigma: 0.3, motorMeanMs: 180, motorSdMs: 40, decideMedianMs: 520, decideSigma: 0.4, decideSpeedExp: 0.5, waver: 0.1 },
      strong: { baseAcc: 0.97, accDropQ: 0.03, accDropC: 0.03, readMedianMs: 480, readPerDiffMs: 60, readSigma: 0.25, motorMeanMs: 140, motorSdMs: 30, decideMedianMs: 420, decideSigma: 0.35, decideSpeedExp: 0.4, waver: 0.07 },
    },
    cpuStyle: 'human',
    ghost: { fallbackGates: [30, 60], smoothK: 5, unseenAccDrop: 0.04, latencyScaleExp: 0.5, minSamples: 4, jitterSigma: 0.08, waverPrior: 0.05 },
    rankTie: 'same',
    survivor: 'lead',
  };
}

export const VERSUS_PARAM_STATUS: Record<string, { status: ParamStatus; note: string }> = {
  'minPlayers/maxPlayers': { status: 'provisional', note: '指示書の最低2人・最大8人（公開対戦の仮値）。CPU 対戦は自分＋CPU 1〜7人' },
  cpuMix: { status: 'proposal', note: 'CPU の強さは混ぜる（ユーザー決定）。混ぜ方（同じ割合）は暫定' },
  'cpu.*': { status: 'proposal', note: 'sim の仮定モデル（ゆっくり・ふつう・上級）と同じ値。人間の試遊で調整する' },
  'cpu.*.decide*/waver': { status: 'provisional', note: '決める時間の分布と迷い（Q-44 の 24、R-49）。値は仮（試遊の本人 決める時間の中央 約400ms・合成の人の型を参考）' },
  cpuStyle: { status: 'fixed', note: '普通の CPU にも決める時間の分布と迷いを入れる（R-49 ユーザー決定 2026-12-11）。plain は比較用' },
  'ghost.*': { status: 'proposal', note: 'ゴースト（記録の傾向をまねる CPU）の試作の仮値' },
  rankTie: { status: 'provisional', note: '順位は通過ゲート数→スコア（ユーザー決定 Q-39）。両方同じときの扱いは未確定（暫定：同順位）' },
  survivor: { status: 'fixed', note: '最後の1人は前の人を越えるまで走る（ユーザー決定 2026-12-08）。wins は比較用' },
};
