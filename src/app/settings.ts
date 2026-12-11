import { CPU_LEVELS, TEMPO_ORDER, defaultConfig, type CpuLevel, type CpuProfile, type GameConfig, type TempoPresetId, type VersusConfig } from '../core/config.ts';
import { COURSE_PRESET_ORDER, DIRECTION_PROFILES, EARLY_EASY_DEFAULT, type CoursePresetId, type DirectionProfileId, type EarlyEasy } from '../course/index.ts';
import { ANIMAL_CHOICES, type AnimalChoice } from '../render/animals.ts';
import { BGM_DEFAULTS } from '../audio/bgm.ts';
import { parseDevPrefs, type DevPrefs } from '../online/config.ts';
import { DEFAULT_CHOICE_POS, DEFAULT_GATE_TALL_TOP, normalizeChoicePos, normalizeGateTallTop, type ChoicePos, DEFAULT_GATE_DOOR_ALPHA, DEFAULT_GATE_POST, DEFAULT_GATE_WALL_ALPHA, normalizeGateDoorAlpha, normalizeGatePost, normalizeGateWallAlpha, DEFAULT_GATE_FRAME, DEFAULT_GATE_WINDOW, normalizeGateFrame, normalizeGateWindow, type GateFrame, DEFAULT_CHOICE_SIZE, DEFAULT_GATE_WIDTH, normalizeChoiceSize, normalizeGateWidth, DEFAULT_GATE_TALL, normalizeGateTall, DEFAULT_GATE_HEIGHT, DEFAULT_GATE_SPACING, DEFAULT_INTERVAL, INTERVAL_IDS, normalizeGateHeight, normalizeGateSpacing, type IntervalId } from './spacing.ts';
import { PLAYTEST_IDS, playtestPattern, playtestReady, type PlaytestId } from './playtest.ts';
import { EARLY_EASY_PARAMS, defaultAppTuning, getPath, normalizeAppTuning, normalizeConfig, sanitizeParam, setPath, type AppTuning } from './params.ts';

/**
 * 設定と自己ベストの保存（localStorage）。進行中のゲームは保存しない。
 * 保存できない環境（プライベートブラウズ・テスト）でも動く。
 */

export type InputMode = 'tap' | 'buttons' | 'swipe';
export const INPUT_MODES: readonly { id: InputMode; label: string; note: string }[] = [
  { id: 'tap', label: '左右タップ', note: '画面の左半分／右半分をタップ' },
  { id: 'buttons', label: 'ボタン', note: '下の ◀ ▶ ボタン' },
  { id: 'swipe', label: 'スワイプ', note: '左右にさっとなぞる' },
];

/** 正解方向：preset = コースプリセットのまま／プロファイル固定／personality = シードで個性を抽選 */
export type DirectionChoice = 'preset' | 'personality' | DirectionProfileId;

export interface DevSettings {
  /** 開発者設定で遊ぶ（記録は通常の自己ベストと別） */
  enabled: boolean;
  cfg: GameConfig;
  coursePreset: CoursePresetId;
  direction: DirectionChoice;
  seedFixed: boolean;
  seed: number;
  app: AppTuning;
  /** 試遊パターン③④（序盤やさしめ）の値。開発者設定で遊ぶときだけ使う（通常プレイは EARLY_EASY_DEFAULT） */
  early: EarlyEasy;
}

/** 正解率（自分の記録・組み合わせ単位）の表示。場所ごとに ON/OFF、既定はすべて OFF（C-50・T-35） */
export interface AccuracyDisplay {
  /** 出題時（ゲートの看板） */
  question: boolean;
  /** 通過後（通過した直後に浮かぶ文字） */
  after: boolean;
  /** 結果画面（ミスした問題の一覧） */
  result: boolean;
}

export const ACCURACY_PLACES: readonly { id: keyof AccuracyDisplay; label: string }[] = [
  { id: 'question', label: '出題時' },
  { id: 'after', label: '通過後' },
  { id: 'result', label: '結果画面' },
];

/**
 * CPU 対戦の人数（自分を入れて。ユーザー決定 2〜8 人）と初期値（仮値）。
 * CPU 対戦は通常の画面（タイトル）からは外した（ユーザー決定 2026-12-01「CPUモードはなくていい・人数合わせの bot の役割」）。
 * 開発者画面からだけ起動する（将来のオンライン対戦の bot 補充の確認用）
 */
export const VERSUS_MIN = 2;
export const VERSUS_MAX = 8;
export const DEFAULT_VERSUS_PLAYERS = 4;

/**
 * 開発者画面の CPU 対戦に混ぜるゴースト（ランキングの記録から作る bot。src/core/ghost.ts。試作・すべて仮値）。
 * on：混ぜるか／count：何人をゴーストにするか（相手の人数を超えた分は普通の CPU）／
 * adoptSeed：案B＝1人目のゴーストの記録のシードで対戦する（その1人は記録をそのまま再生する）
 */
export interface VersusGhostSettings {
  on: boolean;
  count: number;
  adoptSeed: boolean;
}
export const GHOST_COUNT_MAX = VERSUS_MAX - 1;
export function defaultVersusGhost(): VersusGhostSettings {
  return { on: true, count: 2, adoptSeed: false };
}

/**
 * 開発者画面の CPU 対戦での、対戦中のゴースト・CPU の見せ方（未確定 O-14。暫定の既定は plain）。
 * plain：対戦中は人間と同じ見た目（動物だけ）、結果画面で「ゴースト」「CPU」と明示する／marked：対戦中から印（透けた顔・点線の枠・元の順位の札）をつける。
 * ランクマッチ・プライベートルームはサーバーの rankedBotDisplay が明かした分だけを出す（とりまとめ決定 2026-12-01「サーバー側を正」）。
 * 通信がつながらないときの端末だけのランクマッチも、同じ値（src/online/config.ts の既定）に従う
 */
export type GhostLook = 'plain' | 'marked';
export const GHOST_LOOKS: readonly { id: GhostLook; label: string; note: string }[] = [
  { id: 'plain', label: '人と同じ', note: '対戦中は動物だけ。結果画面でゴースト・CPU と明示' },
  { id: 'marked', label: '印をつける', note: '対戦中からゴーストに印（点線の枠・元の順位の札）' },
];
export const DEFAULT_GHOST_LOOK: GhostLook = 'plain';

/**
 * 開発者画面の CPU 対戦の順位のルール（コアの VersusConfig の rankTie・survivor。比較用）。null = コアの既定（defaultVersusConfig）。
 * ランクマッチ・プライベートルームはサーバーの設定に従う（ここは効かない）
 */
export interface VersusRuleSettings {
  rankTie: VersusConfig['rankTie'] | null;
  survivor: VersusConfig['survivor'] | null;
  /** CPU の動き方（Q-44 の 24、VERSUS_RULE_VERSION 5）。null = コアの既定（human）。plain は版4までの動き（比べる用） */
  cpuStyle?: VersusConfig['cpuStyle'] | null;
  /** 強さごとの CPU の値（決める時間・迷い・正答率）。書いた項目だけコアの既定を置きかえる。今は開発者画面の CPU 対戦だけに効く */
  cpu?: CpuOverrides;
}

/** 開発者画面から変えられる CPU の値と、受け付ける範囲（どれも仮値。範囲は入力の点検用） */
export const CPU_TUNABLES: readonly { key: CpuTunable; label: string; lo: number; hi: number; step: number; int: boolean }[] = [
  { key: 'decideMedianMs', label: '決める時間の中央（ms）', lo: 0, hi: 5000, step: 10, int: true },
  { key: 'decideSigma', label: '決める時間のばらつき（対数正規の σ）', lo: 0, hi: 2, step: 0.05, int: false },
  { key: 'decideSpeedExp', label: '速くなるほど短くする強さ（(間隔÷2000)^この値）', lo: 0, hi: 2, step: 0.05, int: false },
  { key: 'waver', label: '迷う割合（一度動いてから入れ直す）', lo: 0, hi: 1, step: 0.01, int: false },
  { key: 'baseAcc', label: '正答率のもと', lo: 0, hi: 1, step: 0.01, int: false },
  { key: 'accDropQ', label: '問題の難易度1つごとに下げる正答率', lo: 0, hi: 0.5, step: 0.01, int: false },
  { key: 'accDropC', label: '選択肢の難易度1つごとに下げる正答率', lo: 0, hi: 0.5, step: 0.01, int: false },
];
export type CpuTunable = 'decideMedianMs' | 'decideSigma' | 'decideSpeedExp' | 'waver' | 'baseAcc' | 'accDropQ' | 'accDropC';
export type CpuOverrides = Partial<Record<CpuLevel, Partial<Pick<CpuProfile, CpuTunable>>>>;

/** 保存した CPU の値を点検する（範囲外・形違いは捨てる） */
export function normalizeCpuOverrides(v: unknown): CpuOverrides {
  const out: CpuOverrides = {};
  if (!v || typeof v !== 'object') return out;
  for (const lv of CPU_LEVELS) {
    const src = (v as Record<string, unknown>)[lv];
    if (!src || typeof src !== 'object') continue;
    const o: Partial<Pick<CpuProfile, CpuTunable>> = {};
    for (const t of CPU_TUNABLES) {
      const x = (src as Record<string, unknown>)[t.key];
      if (typeof x === 'number' && Number.isFinite(x) && x >= t.lo && x <= t.hi) o[t.key] = t.int ? Math.round(x) : x;
    }
    if (Object.keys(o).length > 0) out[lv] = o;
  }
  return out;
}
export const RANK_TIES: readonly { id: VersusConfig['rankTie']; label: string; note: string }[] = [
  { id: 'same', label: '同順位', note: '通過ゲート数・スコアが同じなら同じ順位（指示書 C-55）' },
  { id: 'time', label: 'あとまで残った方が上', note: '同じ時刻なら同順位' },
];
export const SURVIVORS: readonly { id: VersusConfig['survivor']; label: string; note: string }[] = [
  { id: 'lead', label: '前の人を越えるまで走る', note: '脱落した全員より上になったら1位（ユーザー決定 2026-12-08）' },
  { id: 'wins', label: '残った時点で1位', note: '最後の1人になったらすぐ勝ち（比較用）' },
];

/**
 * ランクマッチ（見知らぬ人と対戦。ユーザー決定 2026-12-01：人数は8人・足りない席はゴーストで埋める・段位やポイントは今は付けない）。
 * 待ち時間はサーバーの rankedWaitMs（src/online/config.ts）に従う。画面側には持たない
 */
export const RANK_MATCH_PLAYERS = 8;

/**
 * 待ち画面で、ほかの参加者（人・ゴースト・CPU とも）の動物を見せるか（ユーザー要望 2026-12-09「始まるまでは動物がわからない方がいいかも」。仮）。
 * hide：始まるまで「？」の影にする（始まったら本当の動物）／show：今までどおり見せる。自分の動物はいつも見せる。
 * ranked：ランクマッチの待ち画面（通信がつながらないときの端末だけのランクマッチも同じ）／room：プライベートルームの待合室。
 * 画面で隠すだけ（通信で動物の情報が届いていても使わないだけ。不正対策ではない）。判定・記録・条件のキーには入らない
 */
export type WaitAnimalReveal = 'hide' | 'show';
export interface WaitAnimalSettings {
  ranked: WaitAnimalReveal;
  room: WaitAnimalReveal;
}
export const WAIT_ANIMAL_REVEALS: readonly { id: WaitAnimalReveal; label: string; note: string }[] = [
  { id: 'hide', label: '始まるまで隠す', note: 'ほかの人の動物は「？」の影。始まったら見せる' },
  { id: 'show', label: '見せる', note: '入ってきたときから動物を見せる' },
];
/**
 * Phase 4（見た目・音・操作。ユーザー決定 2026-12-10「ui-phase4-plan.md のおすすめをすべて」）。値はすべて仮値で、開発者画面から変えられる。
 * どれも描画・音・入力の補助だけで、判定・記録・条件のキーには入らない
 */
/** 操作ボタン（◀ ▶）の大きさ（ボタン操作のとき） */
export type ButtonSize = 'normal' | 'large';
export const BUTTON_SIZES: readonly { id: ButtonSize; label: string }[] = [
  { id: 'normal', label: 'ふつう' },
  { id: 'large', label: '大きい' },
];
/** 画質：auto＝重いときに自動で下げる／high・mid・low＝固定（比べる用） */
export type QualityChoice = 'auto' | 'high' | 'mid' | 'low';
export const QUALITY_CHOICES: readonly { id: QualityChoice; label: string; note: string }[] = [
  { id: 'auto', label: '自動', note: '重いときに下げる（上げ直さない）' },
  { id: 'high', label: '高', note: '画素の倍率2まで・景色すべて' },
  { id: 'mid', label: '中', note: '画素の倍率1.5まで・飾りを減らす' },
  { id: 'low', label: '低', note: '画素の倍率1・雲と遠くの飾りなし' },
];
/** 性能の表示と自動で軽くする仕組み（性能の目標：60fps、古い端末で 30fps 以上。ユーザー決定 2026-12-10） */
export interface PerfSettings {
  /** 画面の隅に FPS・フレーム時間を出す（開発者向け） */
  hud: boolean;
  quality: QualityChoice;
  /** 自動：この長さ（ms）ごとに平均のフレーム時間を見る */
  windowMs: number;
  /** 自動：平均のフレーム時間がこれ（ms）を超えたら1段下げる（22ms ≒ 45fps） */
  downMs: number;
  /** 自動：ただし1フレームの処理（tick＋描画）の平均がこれ（ms）未満なら下げない（省電力モードの 30fps など、画質を下げても速くならないとき） */
  workMs: number;
}
export function defaultPerf(): PerfSettings {
  return { hud: false, quality: 'auto', windowMs: 3000, downMs: 22, workMs: 8 };
}
/**
 * ジャンルがすぐ切り替わるコースの背景（ユーザー決定 2026-12-10「毎問切り替えのときは空・地面の色はそのまま、小物だけ変える」）。
 * keep：ジャンルの切り替えが every 問ごと以下（毎問など）なら、空・地面・道の色と遠景は最初のジャンルのまま。道ばたの小物はゲートのジャンルに合わせる／follow：いつも色も変える（前の作り）
 */
export interface BgSwitchSettings {
  mode: 'keep' | 'follow';
  every: number;
}
export function defaultBgSwitch(): BgSwitchSettings {
  return { mode: 'keep', every: 2 };
}
/**
 * 試遊の記録（Phase 5。ユーザー決定 2026-12-10「端末に保存し、手で書き出す。サーバーへは送らない」）の保存の上限（仮値）。
 * どちらかを超えたら古い記録から消す。maxChars は保存する JSON の文字数（localStorage はおよそ500万文字まで。ほかの保存のぶんを残す）
 */
export interface PlaytestLogSettings {
  maxRecords: number;
  maxChars: number;
  /** 結果画面で試遊の感想（1〜5）を聞く（ユーザー決定 2026-12-10「開発者画面で ON にしたときだけ」。初期 OFF は仮値。一般の人には出さない） */
  survey: boolean;
}
export function defaultPlaytestLog(): PlaytestLogSettings {
  return { maxRecords: 200, maxChars: 2_000_000, survey: false };
}

/** OS の「視差効果を減らす」（prefers-reduced-motion）。読めない環境では false */
export function osReducedMotion(): boolean {
  try {
    return typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export function defaultWaitAnimals(): WaitAnimalSettings {
  return { ranked: 'hide', room: 'show' };
}

/**
 * 開発者画面から通信の対戦に渡す値（オンライン担当の DevPrefs：観戦・走っている間の相手の見え方・観戦の遅れ・待ち時間・席の見せ方。docs/online-design.md 14.3）。
 * on のときだけ OnlineClient に渡す（開発時・?dev=1 のときだけ）。サーバーは ALLOW_DEV_PREFS=1（手元だけ）のときだけ使う。
 * prefs に入っていない項目はサーバーの既定。通信がつながらないときの端末だけのランクマッチも、待ち時間・席の見せ方はこの値を使う
 */
export interface OnlineDevSettings {
  on: boolean;
  prefs: DevPrefs;
}

export function clampPlayers(n: unknown): number {
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : DEFAULT_VERSUS_PLAYERS;
  return Math.min(VERSUS_MAX, Math.max(VERSUS_MIN, v));
}

export interface Settings {
  inputMode: InputMode;
  /** 開発者画面の CPU 対戦の人数（自分を入れて 2〜8、初期 4・仮値） */
  versusPlayers: number;
  /** 開発者画面の CPU 対戦に混ぜるゴースト（試作・仮値） */
  versusGhost: VersusGhostSettings;
  /** 開発者画面の CPU 対戦での、対戦中のゴースト・CPU の見せ方（未確定・暫定の既定 plain。ランクマッチ・ルームはサーバーに従う） */
  ghostLook: GhostLook;
  /** 開発者画面の CPU 対戦の順位のルール（rankTie・survivor。null はコアの既定） */
  versusRule: VersusRuleSettings;
  /** 開発者画面から通信の対戦に渡す値（試遊で比べる。既定は使わない） */
  onlineDev: OnlineDevSettings;
  /** 待ち画面で、ほかの参加者の動物を見せるか（仮。ランクマッチは隠す・プライベートルームは見せる） */
  waitAnimals: WaitAnimalSettings;
  sound: boolean;
  /** 演出軽減（揺れ・フラッシュ・紙吹雪・背景の動き）。初期値は OS の「視差効果を減らす」（ユーザー決定 2026-12-10） */
  reducedFx: boolean;
  /** 効果音の音量（0〜1、初期 1＝今までの大きさ）。BGM は bgmVolume（別のつまみ。ユーザー決定 2026-12-10） */
  sfxVolume: number;
  /** ◀ ▶ ボタンの大きさ（仮値。初期 ふつう） */
  buttonSize: ButtonSize;
  /** 振動（不正解・バリアが割れたとき。Android の Chrome など、対応する端末だけ。仮値 初期 ON） */
  vibrate: boolean;
  /** 性能の表示・画質（開発者画面） */
  perf: PerfSettings;
  /** ジャンルがすぐ切り替わるコースの背景（開発者画面） */
  bgSwitch: BgSwitchSettings;
  /** 試遊の記録の保存の上限（開発者画面） */
  playtestLog: PlaytestLogSettings;
  tempo: TempoPresetId;
  coursePreset: CoursePresetId;
  accuracy: AccuracyDisplay;
  /** 試遊パターン（Q-26 のバランス比較。既定は default） */
  playtest: PlaytestId;
  /** 動物の希望（1種類 or おまかせ）。見た目だけで、出題・設定ハッシュ・自己ベストの区分には入らない */
  animal: AnimalChoice;
  /** 扉の見た目の距離（初期 1.6＝もっと広め）。描画だけで、出題・設定ハッシュ・自己ベストの区分には入らない */
  gateSpacing: number;
  /** 選択肢の板（扉の下の部分）の高さの倍率（初期 1.4・仮値）。描画だけ */
  gateHeight: number;
  /** ゲート全体の高さ（縦の範囲に対する割合、初期 0.74・仮値。0 は以前の低い扉）。描画だけ */
  gateTall: number;
  /** 扉の幅（レーン幅に対する割合、初期 0.84・仮値）。描画だけ */
  gateWidth: number;
  /** 選択肢の文字の倍率（初期 1.4・仮値）。描画だけ */
  choiceSize: number;
  /** ゲートの形（初期 frame＝細い枠＋扉2枚）。描画だけ */
  gateFrame: GateFrame;
  /** 枠の中の壁の不透明さ（0〜1、初期 0＝壁なし）。描画だけ */
  gateWallAlpha: number;
  /** 枠の柱の太さ（道の半幅に対する割合、初期 0.035）。描画だけ */
  gatePost: number;
  /** 扉の不透明さ（0.3〜1、初期 1）。描画だけ */
  gateDoorAlpha: number;
  /** 選択肢（回答）の位置（初期 top＝扉の上部・問題のすぐ下）。描画だけ */
  choicePos: ChoicePos;
  /** 選択肢が上のときのゲートの高さ（初期 0.40）。描画だけ */
  gateTallTop: number;
  /** 窓の大きさ（0〜1、初期 1）。描画だけ */
  gateWindow: number;
  /** BGM を鳴らすか（「音：OFF」のときは常に鳴らない）。開発者画面で切り替え（試聴用） */
  bgmOn: boolean;
  /** BGM の音量（0〜1、初期 0.5＝BGM 担当の既定）。開発者画面で変える（試聴用） */
  bgmVolume: number;
  /** 時間の間隔（初期 ramp＝最初広め・加速強め）。now 以外は cfg.tempo を上書きし、自己ベストは別 */
  interval: IntervalId;
  dev: DevSettings;
}

export interface Records {
  /** 通常プレイの自己ベスト（キー = ルール版・データ版・テンポ・コース） */
  best: Record<string, number>;
  /** 開発者設定の自己ベスト（キー = 設定のハッシュ） */
  devBest: Record<string, number>;
}

const SETTINGS_KEY = 'kanji-run/settings/v1';
const RECORDS_KEY = 'kanji-run/records/v1';

export function defaultDevSettings(): DevSettings {
  return {
    enabled: false,
    cfg: defaultConfig('standard'),
    coursePreset: 'ikimonoYomi',
    direction: 'preset',
    seedFixed: false,
    seed: 12345,
    app: defaultAppTuning(),
    early: { ...EARLY_EASY_DEFAULT },
  };
}

function normalizeEarly(v: unknown): EarlyEasy {
  const out: EarlyEasy = { ...EARLY_EASY_DEFAULT };
  for (const p of EARLY_EASY_PARAMS) {
    const cur = getPath(v, p.path);
    if (cur !== undefined) setPath(out, p.path, sanitizeParam(p, cur, getPath(EARLY_EASY_DEFAULT, p.path)));
  }
  return out;
}

export function defaultSettings(): Settings {
  return {
    inputMode: 'tap',
    sound: true,
    reducedFx: osReducedMotion(),
    sfxVolume: 1,
    buttonSize: 'normal',
    vibrate: true,
    perf: defaultPerf(),
    bgSwitch: defaultBgSwitch(),
    playtestLog: defaultPlaytestLog(),
    tempo: 'standard',
    // 初期コースはミックス（ユーザー決定 2026-11-29）。保存済みの選択があればそちらを使う
    coursePreset: 'mix',
    accuracy: { question: false, after: false, result: false },
    playtest: 'default',
    animal: 'omakase',
    versusPlayers: DEFAULT_VERSUS_PLAYERS,
    versusGhost: defaultVersusGhost(),
    ghostLook: DEFAULT_GHOST_LOOK,
    versusRule: { rankTie: null, survivor: null, cpuStyle: null, cpu: {} },
    onlineDev: { on: false, prefs: {} },
    waitAnimals: defaultWaitAnimals(),
    // 扉の距離・時間の間隔の初期値（ユーザー決定 2026-11-30）。保存済みの選択があればそちらを使う
    bgmOn: true,
    bgmVolume: BGM_DEFAULTS.volume,
    gateSpacing: DEFAULT_GATE_SPACING,
    gateHeight: DEFAULT_GATE_HEIGHT,
    gateTall: DEFAULT_GATE_TALL,
    gateWidth: DEFAULT_GATE_WIDTH,
    choiceSize: DEFAULT_CHOICE_SIZE,
    gateFrame: DEFAULT_GATE_FRAME,
    gateWallAlpha: DEFAULT_GATE_WALL_ALPHA,
    gatePost: DEFAULT_GATE_POST,
    gateDoorAlpha: DEFAULT_GATE_DOOR_ALPHA,
    choicePos: DEFAULT_CHOICE_POS,
    gateTallTop: DEFAULT_GATE_TALL_TOP,
    gateWindow: DEFAULT_GATE_WINDOW,
    interval: DEFAULT_INTERVAL,
    dev: defaultDevSettings(),
  };
}

const oneOf = <T>(list: readonly T[], v: unknown, d: T): T => (list.includes(v as T) ? (v as T) : d);
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
const numIn = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const num01 = (v: unknown, d: number) => Math.round(numIn(v, 0, 1, d) * 100) / 100;

export function normalizeSettings(v: unknown): Settings {
  const d = defaultSettings();
  if (!v || typeof v !== 'object') return d;
  const o = v as Record<string, unknown>;
  const acc = (o.accuracy && typeof o.accuracy === 'object' ? o.accuracy : {}) as Record<string, unknown>;
  const dv = (o.dev && typeof o.dev === 'object' ? o.dev : {}) as Record<string, unknown>;
  const dirs: DirectionChoice[] = ['preset', 'personality', ...(Object.keys(DIRECTION_PROFILES) as DirectionProfileId[])];
  const seed = typeof dv.seed === 'number' && Number.isFinite(dv.seed) ? dv.seed >>> 0 : d.dev.seed;
  return {
    inputMode: oneOf<InputMode>(['tap', 'buttons', 'swipe'], o.inputMode, d.inputMode),
    sound: bool(o.sound, d.sound),
    reducedFx: bool(o.reducedFx, d.reducedFx),
    sfxVolume: num01(o.sfxVolume, d.sfxVolume),
    buttonSize: oneOf<ButtonSize>(['normal', 'large'], o.buttonSize, d.buttonSize),
    vibrate: bool(o.vibrate, d.vibrate),
    perf: ((p: Record<string, unknown>) => ({
      hud: bool(p.hud, d.perf.hud),
      quality: oneOf<QualityChoice>(['auto', 'high', 'mid', 'low'], p.quality, d.perf.quality),
      windowMs: numIn(p.windowMs, 500, 20_000, d.perf.windowMs),
      downMs: numIn(p.downMs, 12, 100, d.perf.downMs),
      workMs: numIn(p.workMs, 0, 100, d.perf.workMs),
    }))((o.perf && typeof o.perf === 'object' ? o.perf : {}) as Record<string, unknown>),
    bgSwitch: ((b: Record<string, unknown>) => ({
      mode: oneOf<BgSwitchSettings['mode']>(['keep', 'follow'], b.mode, d.bgSwitch.mode),
      every: Math.round(numIn(b.every, 1, 20, d.bgSwitch.every)),
    }))((o.bgSwitch && typeof o.bgSwitch === 'object' ? o.bgSwitch : {}) as Record<string, unknown>),
    playtestLog: ((b: Record<string, unknown>) => ({
      maxRecords: Math.round(numIn(b.maxRecords, 1, 2000, d.playtestLog.maxRecords)),
      maxChars: Math.round(numIn(b.maxChars, 50_000, 4_500_000, d.playtestLog.maxChars)),
      survey: typeof b.survey === 'boolean' ? b.survey : d.playtestLog.survey,
    }))((o.playtestLog && typeof o.playtestLog === 'object' ? o.playtestLog : {}) as Record<string, unknown>),
    tempo: oneOf(TEMPO_ORDER, o.tempo, d.tempo),
    coursePreset: oneOf(COURSE_PRESET_ORDER, o.coursePreset, d.coursePreset),
    accuracy: {
      question: bool(acc.question, false),
      after: bool(acc.after, false),
      result: bool(acc.result, false),
    },
    playtest: ((id: PlaytestId) => (playtestReady(playtestPattern(id)) ? id : 'default'))(oneOf(PLAYTEST_IDS, o.playtest, 'default')),
    animal: oneOf(ANIMAL_CHOICES, o.animal, d.animal),
    versusPlayers: clampPlayers(o.versusPlayers),
    versusGhost: ((g: Record<string, unknown>) => ({
      on: bool(g.on, d.versusGhost.on),
      count: typeof g.count === 'number' && Number.isFinite(g.count) ? Math.min(GHOST_COUNT_MAX, Math.max(0, Math.round(g.count))) : d.versusGhost.count,
      adoptSeed: bool(g.adoptSeed, d.versusGhost.adoptSeed),
    }))((o.versusGhost && typeof o.versusGhost === 'object' ? o.versusGhost : {}) as Record<string, unknown>),
    ghostLook: oneOf<GhostLook>(['plain', 'marked'], o.ghostLook, d.ghostLook),
    versusRule: ((r: Record<string, unknown>) => ({
      rankTie: oneOf<VersusConfig['rankTie'] | null>(['same', 'time'], r.rankTie, null),
      survivor: oneOf<VersusConfig['survivor'] | null>(['lead', 'wins'], r.survivor, null),
      cpuStyle: oneOf<VersusConfig['cpuStyle'] | null>(['human', 'plain'], r.cpuStyle, null),
      cpu: normalizeCpuOverrides(r.cpu),
    }))((o.versusRule && typeof o.versusRule === 'object' ? o.versusRule : {}) as Record<string, unknown>),
    onlineDev: ((v: Record<string, unknown>) => ({ on: bool(v.on, false), prefs: parseDevPrefs(v.prefs) ?? {} }))(
      (o.onlineDev && typeof o.onlineDev === 'object' ? o.onlineDev : {}) as Record<string, unknown>,
    ),
    waitAnimals: ((w: Record<string, unknown>) => ({
      ranked: oneOf<WaitAnimalReveal>(['hide', 'show'], w.ranked, d.waitAnimals.ranked),
      room: oneOf<WaitAnimalReveal>(['hide', 'show'], w.room, d.waitAnimals.room),
    }))((o.waitAnimals && typeof o.waitAnimals === 'object' ? o.waitAnimals : {}) as Record<string, unknown>),
    bgmOn: bool(o.bgmOn, true),
    bgmVolume: typeof o.bgmVolume === 'number' && Number.isFinite(o.bgmVolume) ? Math.round(Math.min(1, Math.max(0, o.bgmVolume)) * 100) / 100 : BGM_DEFAULTS.volume,
    gateSpacing: normalizeGateSpacing(o.gateSpacing),
    gateHeight: normalizeGateHeight(o.gateHeight),
    gateTall: normalizeGateTall(o.gateTall),
    gateWidth: normalizeGateWidth(o.gateWidth),
    choiceSize: normalizeChoiceSize(o.choiceSize),
    gateFrame: normalizeGateFrame(o.gateFrame),
    gateWallAlpha: normalizeGateWallAlpha(o.gateWallAlpha),
    gatePost: normalizeGatePost(o.gatePost),
    gateDoorAlpha: normalizeGateDoorAlpha(o.gateDoorAlpha),
    choicePos: normalizeChoicePos(o.choicePos),
    gateTallTop: normalizeGateTallTop(o.gateTallTop),
    gateWindow: normalizeGateWindow(o.gateWindow),
    interval: oneOf(INTERVAL_IDS, o.interval, d.interval),
    dev: {
      enabled: bool(dv.enabled, false),
      cfg: normalizeConfig(dv.cfg, d.dev.cfg),
      coursePreset: oneOf(COURSE_PRESET_ORDER, dv.coursePreset, d.dev.coursePreset),
      direction: oneOf(dirs, dv.direction, 'preset'),
      seedFixed: bool(dv.seedFixed, false),
      seed,
      app: normalizeAppTuning(dv.app),
      early: normalizeEarly(dv.early),
    },
  };
}

function numMap(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (v && typeof v === 'object') {
    for (const [k, n] of Object.entries(v as Record<string, unknown>)) if (typeof n === 'number' && Number.isFinite(n) && n >= 0) out[k] = n;
  }
  return out;
}

export function normalizeRecords(v: unknown): Records {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  return { best: numMap(o.best), devBest: numMap(o.devBest) };
}

function read(key: string): unknown {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function write(key: string, v: unknown): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(v));
  } catch {
    /* 保存できない環境では何もしない */
  }
}

export const loadSettings = (): Settings => normalizeSettings(read(SETTINGS_KEY));
export const saveSettings = (s: Settings): void => write(SETTINGS_KEY, s);
export const loadRecords = (): Records => normalizeRecords(read(RECORDS_KEY));
export const saveRecords = (r: Records): void => write(RECORDS_KEY, r);
/** 自己ベスト（通常・開発者設定）を消す。設定は残す */
export function clearRecords(): void {
  try {
    globalThis.localStorage?.removeItem(RECORDS_KEY);
  } catch {
    /* 何もしない */
  }
}
