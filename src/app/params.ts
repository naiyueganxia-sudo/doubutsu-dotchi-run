import { PARAM_STATUS, defaultConfig, type GameConfig, type ParamStatus } from '../core/config.ts';

/**
 * 開発者画面で編集する調整値の一覧（config.ts の全項目）。
 * ラベル・範囲はここだけに書き、画面表示と保存値の正規化の両方で使う。
 */

export interface NumParam {
  kind: 'int' | 'num';
  path: string;
  label: string;
  min: number;
  max: number;
  step: number;
  unit?: string;
}
export interface EnumParam {
  kind: 'enum';
  path: string;
  label: string;
  options: readonly { value: string | number; label: string }[];
}
export interface PatternParam {
  kind: 'pattern';
  path: string;
  label: string;
}
export type Param = NumParam | EnumParam | PatternParam;

export interface ParamGroup {
  title: string;
  params: Param[];
}

export const PARAM_GROUPS: readonly ParamGroup[] = [
  {
    title: 'テンポ',
    params: [
      { kind: 'int', path: 'tempo.initialIntervalMs', label: '最初の通過間隔', min: 200, max: 6000, step: 50, unit: 'ms' },
      { kind: 'int', path: 'tempo.minIntervalMs', label: '最短の通過間隔（速度上限）', min: 150, max: 6000, step: 50, unit: 'ms' },
      { kind: 'int', path: 'tempo.levelStepGates', label: 'レベル上昇間隔', min: 1, max: 100, step: 1, unit: '問' },
      { kind: 'num', path: 'leadInGates', label: '開始から最初のゲートまで', min: 0.5, max: 5, step: 0.1, unit: 'ゲート' },
    ],
  },
  {
    title: '速度・レベル上昇',
    params: [
      { kind: 'num', path: 'speedMultStep', label: '速度倍率の増分', min: 0, max: 2, step: 0.01 },
      { kind: 'pattern', path: 'levelUpPattern', label: 'レベル上昇の順番' },
      {
        kind: 'enum',
        path: 'cappedStepPolicy',
        label: '上限に達した種類の番',
        options: [
          { value: 'noop', label: '何も上げない' },
          { value: 'next', label: '次の種類を上げる' },
        ],
      },
      { kind: 'int', path: 'questionLevelStart', label: '問題難易度レベル 開始', min: 1, max: 9, step: 1 },
      { kind: 'int', path: 'questionLevelMax', label: '問題難易度レベル 上限', min: 1, max: 9, step: 1 },
      { kind: 'int', path: 'choiceLevelStart', label: '選択肢難易度レベル 開始', min: 1, max: 9, step: 1 },
      { kind: 'int', path: 'choiceLevelMax', label: '選択肢難易度レベル 上限', min: 1, max: 9, step: 1 },
    ],
  },
  {
    title: '移動と判定',
    params: [
      {
        kind: 'enum',
        path: 'judge.mode',
        label: '判定方式',
        options: [
          { value: 'B', label: 'B：到達時の実位置' },
          { value: 'C', label: 'C：入力先レーンで即時' },
        ],
      },
      { kind: 'num', path: 'judge.thresholdB', label: 'B方式の閾値θ（0.5=中央線, 1=完了）', min: 0, max: 1, step: 0.05 },
      { kind: 'int', path: 'moveMs', label: '左右移動の時間', min: 1, max: 1000, step: 10, unit: 'ms' },
      {
        kind: 'enum',
        path: 'initialLane',
        label: '初期レーン',
        options: [
          { value: 0, label: '左' },
          { value: 1, label: '右' },
        ],
      },
    ],
  },
  {
    title: 'バリア・報酬',
    params: [
      { kind: 'int', path: 'barrier.initial', label: 'バリア 初期', min: 1, max: 20, step: 1, unit: '枚' },
      { kind: 'int', path: 'barrier.max', label: 'バリア 最大', min: 1, max: 20, step: 1, unit: '枚' },
      { kind: 'int', path: 'recovery.pauseMs', label: 'ミス後の停止（0で無効）', min: 0, max: 10000, step: 500, unit: 'ms' },
      { kind: 'int', path: 'reward.initialRequired', label: '報酬 最初の必要正解数', min: 1, max: 200, step: 1 },
      { kind: 'int', path: 'reward.step', label: '報酬 基本増加幅', min: 0, max: 100, step: 1 },
      { kind: 'num', path: 'reward.bonusRate', label: 'ボーナス換算率', min: 0, max: 5, step: 0.05 },
    ],
  },
  {
    title: '得点',
    params: [
      { kind: 'int', path: 'score.base', label: '基礎点', min: 1, max: 10000, step: 10 },
      {
        kind: 'enum',
        path: 'score.speedMultMode',
        label: '速度倍率の定義',
        options: [
          { value: 'effective', label: '実際の速さの比' },
          { value: 'step', label: '1＋増分×速度上昇回数' },
        ],
      },
      { kind: 'num', path: 'score.diffWeightQ', label: '難易度倍率の重み（問題）', min: 0, max: 3, step: 0.05 },
      { kind: 'num', path: 'score.diffWeightC', label: '難易度倍率の重み（選択肢）', min: 0, max: 3, step: 0.05 },
    ],
  },
  {
    title: '表示',
    params: [
      { kind: 'int', path: 'view.gatesAhead', label: '何ゲート先まで表示', min: 1, max: 8, step: 1, unit: 'ゲート' },
      { kind: 'num', path: 'view.focal', label: '遠近の強さ（小さいほど遠くが小さい）', min: 0.3, max: 10, step: 0.1 },
      { kind: 'int', path: 'view.minFontPx', label: '文字の最低サイズ', min: 8, max: 40, step: 1, unit: 'px' },
    ],
  },
];

export const ALL_PARAMS: readonly Param[] = PARAM_GROUPS.flatMap((g) => g.params);

export const LEVEL_UP_KINDS = ['speed', 'choice', 'question'] as const;
export const LEVEL_UP_LABEL: Record<string, string> = { speed: '速度', choice: '選択肢', question: '問題' };

// ---- 値の読み書き（パスは . 区切り） ----

export function getPath(obj: unknown, path: string): unknown {
  let cur = obj as Record<string, unknown> | undefined;
  for (const k of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = cur[k] as Record<string, unknown> | undefined;
  }
  return cur;
}

export function setPath(obj: object, path: string, value: unknown): void {
  const ks = path.split('.');
  let cur = obj as Record<string, unknown>;
  for (let i = 0; i < ks.length - 1; i++) cur = cur[ks[i]] as Record<string, unknown>;
  cur[ks[ks.length - 1]] = value;
}

/** 1項目の値を範囲・選択肢に合わせる。合わなければ fallback */
export function sanitizeParam(p: Param, v: unknown, fallback: unknown): unknown {
  switch (p.kind) {
    case 'int':
    case 'num': {
      const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
      if (!Number.isFinite(n)) return fallback;
      const c = Math.min(p.max, Math.max(p.min, n));
      return p.kind === 'int' ? Math.round(c) : Math.round(c * 1000) / 1000;
    }
    case 'enum': {
      const hit = p.options.find((o) => o.value === v || String(o.value) === String(v));
      return hit ? hit.value : fallback;
    }
    case 'pattern': {
      const arr = Array.isArray(v) ? v : typeof v === 'string' ? parsePattern(v) : null;
      if (!arr) return fallback;
      const ok = arr.filter((k): k is (typeof LEVEL_UP_KINDS)[number] => (LEVEL_UP_KINDS as readonly string[]).includes(k as string));
      return ok.length === arr.length && ok.length <= 16 ? ok : fallback;
    }
  }
}

/** 「速度,選択肢,速度,問題」や「speed choice」を配列に。読めない語があれば null */
export function parsePattern(s: string): string[] | null {
  const rev: Record<string, string> = { 速度: 'speed', 選択肢: 'choice', 問題: 'question', s: 'speed', c: 'choice', q: 'question' };
  const out: string[] = [];
  for (const tok of s.split(/[\s,、→>]+/).filter(Boolean)) {
    const k = (LEVEL_UP_KINDS as readonly string[]).includes(tok) ? tok : rev[tok];
    if (!k) return null;
    out.push(k);
  }
  return out;
}

export function formatPattern(p: readonly string[]): string {
  return p.map((k) => LEVEL_UP_LABEL[k] ?? k).join('→');
}

/** 保存値などから GameConfig を作る。足りない・不正な項目は既定値（base）で補う */
export function normalizeConfig(v: unknown, base: GameConfig = defaultConfig()): GameConfig {
  const out = JSON.parse(JSON.stringify(base)) as GameConfig;
  for (const p of ALL_PARAMS) {
    const cur = getPath(v, p.path);
    if (cur === undefined) continue;
    setPath(out, p.path, sanitizeParam(p, cur, getPath(base, p.path)));
  }
  return out;
}

/** 設定の矛盾（開始できない＝error、遊べるが意図と違うかも＝warn） */
export function checkGameConfig(c: GameConfig): { level: 'error' | 'warn'; msg: string }[] {
  const out: { level: 'error' | 'warn'; msg: string }[] = [];
  if (c.tempo.minIntervalMs > c.tempo.initialIntervalMs) out.push({ level: 'warn', msg: '最短の通過間隔が最初の間隔より長いので、最初から速度上限です' });
  if (c.barrier.initial > c.barrier.max) out.push({ level: 'error', msg: 'バリアの初期値が最大値を超えています' });
  if (c.questionLevelStart > c.questionLevelMax) out.push({ level: 'error', msg: '問題難易度レベルの開始が上限を超えています' });
  if (c.choiceLevelStart > c.choiceLevelMax) out.push({ level: 'error', msg: '選択肢難易度レベルの開始が上限を超えています' });
  if (c.levelUpPattern.length === 0) out.push({ level: 'warn', msg: 'レベル上昇の順番が空なので、レベルが上がっても何も変わりません' });
  if (c.judge.mode === 'B' && c.judge.thresholdB === 0) out.push({ level: 'warn', msg: 'θ=0 のB方式は、判定がC方式と同じになります' });
  if (c.moveMs >= c.tempo.minIntervalMs) out.push({ level: 'warn', msg: '移動時間が最短の通過間隔以上です（B方式では移動が間に合わないことがあります）' });
  return out;
}

// ---- 値の状態（PARAM_STATUS） ----

function statusPatterns(key: string): RegExp[] {
  const alts = key.split('/');
  const firstParent = alts[0].includes('.') ? alts[0].slice(0, alts[0].lastIndexOf('.') + 1) : '';
  return alts.map((a, i) => {
    const full = i > 0 && !a.includes('.') ? firstParent + a : a;
    const re = full.replace(/[.]/g, '\\.').replace(/\*/g, '[^.]*');
    return new RegExp(`^${re}$`);
  });
}

/** 項目のパスに対応する PARAM_STATUS（なければ null） */
export function statusFor(path: string): { key: string; status: ParamStatus; note: string } | null {
  for (const [key, v] of Object.entries(PARAM_STATUS)) {
    if (statusPatterns(key).some((re) => re.test(path))) return { key, ...v };
  }
  return null;
}

export const STATUS_LABEL: Record<ParamStatus, string> = { fixed: '確定', provisional: '仮値', proposal: '提案' };

/** 画面側（src/app）の調整値。描画・入力に関するもので、判定には影響しない（すべて Claude の暫定案） */
export interface AppTuning {
  /** 1フレームで進めるゲーム時刻の上限（ms） */
  maxFrameMs: number;
  /** 一時停止から再開するときのカウントダウン（ms、その間ゲーム時刻は止まったまま） */
  resumeCountdownMs: number;
  /** スワイプとみなす横移動（CSS px） */
  swipeMinPx: number;
  /** 正解率を「集計中」とする標本数（この数未満は％を出さない。仮値 T-35） */
  accuracyMinSamples: number;
}

export const APP_TUNING_PARAMS: readonly NumParam[] = [
  { kind: 'int', path: 'maxFrameMs', label: '1フレームで進む時間の上限', min: 16, max: 1000, step: 1, unit: 'ms' },
  { kind: 'int', path: 'resumeCountdownMs', label: '再開時のカウントダウン', min: 0, max: 5000, step: 100, unit: 'ms' },
  { kind: 'int', path: 'swipeMinPx', label: 'スワイプとみなす距離', min: 8, max: 200, step: 2, unit: 'px' },
  { kind: 'int', path: 'accuracyMinSamples', label: '正解率を出す最低の出題数（未満は「集計中」）', min: 1, max: 100, step: 1, unit: '回' },
];

/** 試遊パターン③④（序盤やさしめ、course.early）の開発者画面の項目。値の意味は src/course/config.ts の EarlyEasy */
export const EARLY_EASY_PARAMS: readonly NumParam[] = [
  { kind: 'int', path: 'levels', label: '序盤のレベル数（levels：この数より前のレベルは難易度1を狙う）', min: 0, max: 50, step: 1, unit: 'レベル' },
  { kind: 'int', path: 'minRecent', label: '序盤に避ける最小範囲（minRecent：難易度1の中で再出題するとき、この範囲より狭めない）', min: 0, max: 20, step: 1, unit: 'ゲート' },
];

export function defaultAppTuning(): AppTuning {
  return { maxFrameMs: 100, resumeCountdownMs: 1000, swipeMinPx: 28, accuracyMinSamples: 5 };
}

export function normalizeAppTuning(v: unknown): AppTuning {
  const d = defaultAppTuning();
  const out = { ...d };
  for (const p of APP_TUNING_PARAMS) {
    const cur = getPath(v, p.path);
    if (cur !== undefined) setPath(out, p.path, sanitizeParam(p, cur, getPath(d, p.path)));
  }
  return out;
}
