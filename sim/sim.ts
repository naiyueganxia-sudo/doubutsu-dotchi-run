/**
 * シミュレーション。結果は仮定したプレイヤーモデルでの数値であり、人間にとっての楽しさ・爽快感の証明ではない。
 *
 *   node sim/sim.ts --report=phase5               # Phase 5 の基準の表：公式設定（officialConfig・ミックス）× モデル、目安と基準値の比較
 *                                                  （--write-baseline で今の値を sim/phase5-baseline.json に書く）
 *   node sim/sim.ts --report=playtest --playtest=a.json[,b.json]  # 試遊の記録（開発者画面から書き出したもの）の集計とモデルとの比較
 *   node sim/sim.ts --report=candidates [--playtest=a.json]       # 設定の候補の比較（本人のモデルは記録があれば加える）
 *   npm run sim                                   # テンポ比較：公式/短/標準/長 × B(θ0.5)/B(θ1.0)/C × 全モデル
 *   node sim/sim.ts --report=balance              # 報酬バランス比較：バリア × 報酬 × 判定 × 現実寄りモデル
 *   node sim/sim.ts --report=patterns             # Q-26：既定 / バリア5/5 / 序盤やさしめ / 両方 × コース × テンポ
 *   node sim/sim.ts --report=tempos               # 通過間隔の比較：任意のテンポ × 現実寄りモデル（mix・3/3・停止は既定）
 *   node sim/sim.ts --report=versus               # CPU 対戦：CPU の強さごとの通過ゲート・脱落時間、人数ごとの勝率・順位・同時脱落
 *   node sim/sim.ts --report=ghost                # ゴースト：合成の「人間らしい」記録 → ゴースト（案A）と普通の CPU の比較
 *   node sim/sim.ts --report=all
 *
 * オプション
 *   --course=ikimonoYomi|sakanaUmi|tabemono|emojiKanji|mix|omakase|stub   （既定 mix＝一般向け。stub は比較用の仮コース）
 *   テンポの既定は「公式」（一般向けの設定 officialConfig()：2500→500・10問・増分0.3。U-29）。--tempo / --ptempos / --vtempo に official・short・standard・long
 *   --early=3（序盤やさしめ：レベル3未満。0 = なし。compare / balance に効く）
 *   --n=200 --seed0=1 --limit-min=30
 *   patterns 用：--pcourses=ikimonoYomi,mix --ptempos=standard,short --patterns=3/3:0,5/5:0,3/3:3,5/5:3（バリア初期/最大:序盤やさしめ[:ミス後の停止ms]）
 *     例：ミス後の停止あり/なし --report=patterns --pcourses=mix --ptempos=standard --patterns=3/3:0:0,3/3:0:3000
 *   ミス後の停止（cfg.recovery.pauseMs）は、パターンで指定しなければ設定の既定値（3000ms）
 *   tempos 用：--tempos=2000-500-10,2500-600-10,3000-700-10（最初の間隔ms-最短の間隔ms-何問ごとにレベル上昇[-速度倍率の増分]。プリセット名も可）
 *                 例：--tempos=2000-500-10,2500-600-10,2500-500-10-0.3,2500-500-10-0.25
 *               --tcourse=mix --tpattern=3/3:0（バリア初期/最大:序盤やさしめ[:停止ms]） --fast-ms=1429,1000（「速さを感じる」暫定の通過間隔。複数可）
 *   versus 用：--vcourse=mix --vtempo=standard --vsizes=2,4,8（人数。全員 CPU、強さは既定の混ぜ方） --cpu-style=human|plain（普通の CPU の動き方。既定 human、plain は版4までの比較用）
 *   balance 用：--tempo=standard --judges=B05,C --players=casual,average,skilled
 *               --barrier=3/3,3/5,5/5（初期/最大） --reward=10/5,8/4,15/5（初期必要数/増加幅）
 * どの条件も同じシード列を使う（共通乱数）。既定の設定値（config.ts）は変えない。
 */
import { CPU_LEVELS, CPU_LEVEL_LABEL, RULE_VERSION, TEMPO_ORDER, TEMPO_PRESETS, VERSUS_RULE_VERSION, defaultConfig, defaultVersusConfig, officialConfig, type CpuLevel, type GameConfig, type TempoParams, type TempoPresetId, type VersusConfig } from '../src/core/config.ts';
import { CpuBrain } from '../src/core/cpu.ts';
import { Versus } from '../src/core/versus.ts';
import { GhostBrain, extractProfile, prepareGhost, type GhostProfile } from '../src/core/ghost.ts';
import type { SeatBrain } from '../src/core/cpu.ts';
import type { Game } from '../src/core/game.ts';
import { encodeLog } from '../src/core/replay.ts';
import { HUMANLIKES, playHumanLike } from './humanlike.ts';
import { createGame, type CourseFactory } from '../src/core/replay.ts';
import { Tempo } from '../src/core/tempo.ts';
import { summarizeFallback } from '../src/course/index.ts';
import { DEFAULT_SIM_COURSE, SIM_COURSE_IDS, isSimCourseId, simCourse, simCourseLabel, type SimCourseId } from './course.ts';
import { COURSE_PRESET_ORDER } from '../src/course/index.ts';
import { PLAYERS, playOut, type PlayerModel } from './model.ts';
import { phase5Report } from './phase5.ts';
import { playtestReport } from './playtestReport.ts';
import { candidatesReport } from './candidates.ts';

interface JudgeVariant {
  id: string;
  label: string;
  apply: (c: GameConfig) => void;
}

const JUDGES: readonly JudgeVariant[] = [
  { id: 'B05', label: 'B θ=0.5', apply: (c) => ((c.judge.mode = 'B'), (c.judge.thresholdB = 0.5)) },
  { id: 'B10', label: 'B θ=1.0', apply: (c) => ((c.judge.mode = 'B'), (c.judge.thresholdB = 1)) },
  { id: 'C', label: 'C', apply: (c) => (c.judge.mode = 'C') },
];

// ---- テンポ（公式設定＋指示書の短・標準・長） ----
/** official = 一般向けの設定（core の officialConfig()：標準＋最初広め加速強め 2500→500・10問・増分0.3。U-29 で sim の既定） */
type SimTempoId = TempoPresetId | 'official';
const SIM_TEMPO_IDS: readonly SimTempoId[] = ['official', ...TEMPO_ORDER];
function isSimTempoId(s: string): s is SimTempoId {
  return (SIM_TEMPO_IDS as readonly string[]).includes(s);
}
function baseConfig(id: SimTempoId): GameConfig {
  return id === 'official' ? officialConfig() : defaultConfig(id);
}
function tempoLabel(id: SimTempoId): string {
  const c = baseConfig(id);
  const name = id === 'official' ? '公式' : TEMPO_PRESETS[id].label;
  return `${name}（${c.tempo.initialIntervalMs}→${c.tempo.minIntervalMs}ms/${c.tempo.levelStepGates}問/+${c.speedMultStep}）`;
}
function tempoName(id: SimTempoId): string {
  return id === 'official' ? '公式' : TEMPO_PRESETS[id].label;
}

// ---- 引数 ----
function argStr(name: string): string | undefined {
  const a = process.argv.find((s) => s.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : undefined;
}
function argNum(name: string, def: number): number {
  const s = argStr(name);
  const v = s === undefined ? def : Number(s);
  return Number.isFinite(v) ? v : def;
}
function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}
function pairs(s: string, what: string): [number, number][] {
  return s.split(',').map((p) => {
    const m = /^(\d+)\/(\d+)$/.exec(p.trim());
    if (!m) fail(`--${what} の形式が不正です（例 3/3,3/5）: ${p}`);
    return [Number(m[1]), Number(m[2])];
  });
}

const N = Math.max(1, Math.floor(argNum('n', 200)));
const SEED0 = Math.floor(argNum('seed0', 1));
const LIMIT_MS = Math.max(1, argNum('limit-min', 30)) * 60_000;
const REPORT = argStr('report') ?? 'compare';
if (!['phase5', 'playtest', 'candidates', 'compare', 'balance', 'patterns', 'tempos', 'versus', 'ghost', 'planned', 'all'].includes(REPORT)) fail(`--report は phase5 / playtest / candidates / compare / balance / patterns / tempos / versus / ghost / planned / all: ${REPORT}`);
const WRITE_BASELINE = process.argv.includes('--write-baseline');
const PLAYTEST_FILES = (argStr('playtest') ?? '').split(',').filter((x) => x.length > 0);
if (REPORT === 'playtest' && PLAYTEST_FILES.length === 0) fail('--report=playtest には --playtest=書き出したファイル.json が要ります');
const EARLY = Math.max(0, Math.floor(argNum('early', 0)));
const COURSE_ID: SimCourseId = (() => {
  const s = argStr('course') ?? DEFAULT_SIM_COURSE;
  if (!isSimCourseId(s)) fail(`--course は ${SIM_COURSE_IDS.join(' / ')} のいずれか: ${s}`);
  return s;
})();
const BAL_TEMPO = (argStr('tempo') ?? 'official') as SimTempoId;
if (!isSimTempoId(BAL_TEMPO)) fail(`--tempo は ${SIM_TEMPO_IDS.join(' / ')}: ${BAL_TEMPO}`);
const BAL_JUDGES = (argStr('judges') ?? 'B05,C').split(',').map((id) => JUDGES.find((j) => j.id === id) ?? fail(`--judges に不明な判定: ${id}`));
const BAL_PLAYERS = (argStr('players') ?? 'casual,average,skilled').split(',').map((id) => PLAYERS.find((p) => p.id === id) ?? fail(`--players に不明なモデル: ${id}`));
const BAL_BARRIERS = pairs(argStr('barrier') ?? '3/3,3/5,5/5', 'barrier');
const BAL_REWARDS = pairs(argStr('reward') ?? '10/5,8/4,15/5', 'reward');
const P_COURSES = (argStr('pcourses') ?? 'mix,ikimonoYomi').split(',').map((s) => (isSimCourseId(s) ? s : fail(`--pcourses に不明なコース: ${s}`)));
const P_TEMPOS = (argStr('ptempos') ?? 'official').split(',').map((s) => (isSimTempoId(s) ? s : fail(`--ptempos に不明なテンポ: ${s}`)));
interface PatternSpec {
  bi: number;
  bm: number;
  early: number;
  /** ミス後の停止（ms）。null = 設定の既定値 */
  stop: number | null;
}
function parsePattern(p: string): PatternSpec {
  const m = /^(\d+)\/(\d+):(\d+)(?::(\d+))?$/.exec(p.trim());
  if (!m) fail(`--patterns の形式が不正です（例 3/3:0,5/5:3,3/3:0:0）: ${p}`);
  return { bi: Number(m[1]), bm: Number(m[2]), early: Number(m[3]), stop: m[4] === undefined ? null : Number(m[4]) };
}
const P_PATTERNS: PatternSpec[] = (argStr('patterns') ?? '3/3:0,5/5:0,3/3:3,5/5:3').split(',').map(parsePattern);

/** tempos 用：テンポの指定（プリセット名、または 最初-最短-何問ごと[-速度倍率の増分]） */
interface TempoSpec {
  label: string;
  params: TempoParams;
  /** 速度倍率の増分（speedMultStep）。null = 既定値 */
  multStep: number | null;
}
function parseTempo(s: string): TempoSpec {
  if (s === 'official') {
    const c = officialConfig();
    return { label: `${c.tempo.initialIntervalMs}→${c.tempo.minIntervalMs}ms/${c.tempo.levelStepGates}問/+${c.speedMultStep}（公式）`, params: { ...c.tempo }, multStep: c.speedMultStep };
  }
  if (TEMPO_ORDER.includes(s as TempoPresetId)) {
    const p = TEMPO_PRESETS[s as TempoPresetId];
    const step = defaultConfig(s as TempoPresetId).speedMultStep;
    return { label: `${p.initialIntervalMs}→${p.minIntervalMs}ms/${p.levelStepGates}問/+${step}（${p.label}）`, params: { initialIntervalMs: p.initialIntervalMs, minIntervalMs: p.minIntervalMs, levelStepGates: p.levelStepGates }, multStep: null };
  }
  const m = /^(\d+)-(\d+)-(\d+)(?:-(\d+(?:\.\d+)?))?$/.exec(s.trim());
  if (!m) fail(`--tempos の形式が不正です（例 2500-600-10、2500-500-10-0.3 またはプリセット名）: ${s}`);
  const params = { initialIntervalMs: Number(m[1]), minIntervalMs: Number(m[2]), levelStepGates: Number(m[3]) };
  const multStep = m[4] === undefined ? null : Number(m[4]);
  return { label: `${params.initialIntervalMs}→${params.minIntervalMs}ms/${params.levelStepGates}問/+${multStep ?? defaultConfig().speedMultStep}`, params, multStep };
}
/** テンポ指定を設定に当てる */
function applyTempo(c: GameConfig, tp: TempoSpec): void {
  c.tempo = { ...tp.params };
  if (tp.multStep !== null) c.speedMultStep = tp.multStep;
}
const T_TEMPOS = (argStr('tempos') ?? 'official,2000-500-10,2500-600-10,3000-700-10').split(',').map(parseTempo);
const T_COURSE: SimCourseId = (() => {
  const s = argStr('tcourse') ?? 'mix';
  if (!isSimCourseId(s)) fail(`--tcourse は ${SIM_COURSE_IDS.join(' / ')} のいずれか: ${s}`);
  return s;
})();
const T_PATTERN = parsePattern(argStr('tpattern') ?? '3/3:0');
/**
 * 「速さを感じる」暫定の通過間隔（絶対的な速さの線）。
 * 既定：1429ms＝今の標準テンポで速度上昇2回目の間隔 round(2000×100/140)、1000ms＝今の標準の速度上昇5回目
 */
const FAST_LINES = (argStr('fast-ms') ?? '1429,1000').split(',').map((x) => {
  const v = Math.floor(Number(x));
  return Number.isFinite(v) && v > 0 ? v : fail(`--fast-ms が不正です: ${x}`);
});
/** 「速さを味わう前に終わる」の暫定定義：速度上昇が2回未満（初速の1.4倍に届かない）で終了 */
const SPEED_TASTE_UPS = 2;

// ---- 1プレイ ----
interface RunRow {
  gates: number;
  timeMs: number;
  score: number;
  recover: number;
  bonus: number;
  miss: number;
  moveLate: number;
  tooLate: number;
  level: number;
  /** 終了時点までの速度上昇回数 */
  speedUps: number;
  /** 速度上限のレベルに到達したか */
  capReached: boolean;
  /** 判定したゲートのうち、難易度の調整（adjust）／本当の候補不足（relax・redraw）があった数 */
  fbAdjust: number;
  fbShortage: number;
  /** 判定したゲートの qDiff・cDiff の合計 */
  qSum: number;
  cSum: number;
  /** ミス後の停止の回数と合計時間（timeMs に含まれる） */
  stops: number;
  stoppedMs: number;
  /** 終了したゲートの通過間隔（ms）＝そのプレイで一番速かった間隔 */
  endIntervalMs: number;
  hitLimit: boolean;
  /** コース生成の失敗（CourseGenerationError など）。その時点で打ち切り */
  error: string | null;
}

const makeCourse = simCourse(COURSE_ID, EARLY);

function runOne(cfg: GameConfig, player: PlayerModel, seed: number, mc: CourseFactory = makeCourse): RunRow {
  const g = createGame({ seed, cfg, makeCourse: mc });
  let r = { tooLate: 0, hitLimit: false };
  let error: string | null = null;
  try {
    r = playOut(g, player, seed, LIMIT_MS);
  } catch (e) {
    error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  }
  const s = g.summary();
  let fbAdjust = 0;
  let fbShortage = 0;
  let qSum = 0;
  let cSum = 0;
  for (let i = 0; i < g.nextGate; i++) {
    const m = g.gate(i).meta;
    qSum += m.qDiff;
    cSum += m.cDiff;
    const f = summarizeFallback(m.fallback);
    if (f.adjust) fbAdjust += 1;
    if (f.shortage) fbShortage += 1;
  }
  const cap = g.tempo.speedCapLevel();
  return {
    gates: s.gates,
    timeMs: s.timeMs,
    score: s.score,
    recover: s.rewards.recover,
    bonus: s.rewards.bonus,
    miss: s.miss,
    moveLate: s.moveLateMisses,
    tooLate: r.tooLate,
    level: s.level,
    speedUps: g.tempo.state(s.level).speedUps,
    capReached: cap !== null && s.level >= cap,
    fbAdjust,
    fbShortage,
    qSum,
    cSum,
    stops: s.stops,
    stoppedMs: s.stoppedMs,
    endIntervalMs: g.tempo.state(s.level).intervalMs,
    hitLimit: r.hitLimit,
    error,
  };
}

function cfgFor(preset: SimTempoId, judge: JudgeVariant, mod?: (c: GameConfig) => void): GameConfig {
  const cfg = baseConfig(preset);
  judge.apply(cfg);
  mod?.(cfg);
  return cfg;
}

// ---- 表示 ----
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
function quantile(xs: number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b);
  if (s.length === 0) return NaN;
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}
const f0 = (x: number) => x.toFixed(0);
const f1 = (x: number) => x.toFixed(1);
const f2 = (x: number) => x.toFixed(2);
const mmss = (ms: number) => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const q3 = (xs: number[], fmt: (x: number) => string = String) => `${fmt(quantile(xs, 0.1))}/${fmt(quantile(xs, 0.5))}/${fmt(quantile(xs, 0.9))}`;

/** 全角文字を2桁として幅をそろえる */
function width(s: string): number {
  let w = 0;
  for (const ch of s) w += /[\u0000-ÿ]/.test(ch) ? 1 : 2;
  return w;
}
function table(head: string[], rows: string[][]): string {
  const ws = head.map((h, i) => Math.max(width(h), ...rows.map((r) => width(r[i]))));
  const line = (cells: string[]) => '| ' + cells.map((c, i) => c + ' '.repeat(ws[i] - width(c))).join(' | ') + ' |';
  return [line(head), '|' + ws.map((w) => '-'.repeat(w + 2)).join('|') + '|', ...rows.map(line)].join('\n');
}

const errorsSeen: string[] = [];
function noteErrors(rs: RunRow[], where: string): number {
  const es = rs.filter((r) => r.error);
  if (es.length && errorsSeen.length < 5) errorsSeen.push(`${where}: ${es[0].error}`);
  return es.length;
}

// ---- 共通の前書き ----
function header(seeds: number[]): string[] {
  const out: string[] = [];
  out.push(`# 漢字ラン シミュレーション（RULE_VERSION ${RULE_VERSION}）`);
  out.push('');
  out.push('**注意：これは仮定したプレイヤーモデルによる数値で、人間にとっての楽しさ・爽快感・難しさの証明ではない。**');
  out.push('条件どうしの「相対的な差」を見る目安として使い、評価は人間の試遊で行う。');
  out.push('');
  out.push('## 条件');
  out.push(`- シード ${seeds[0]}〜${seeds[seeds.length - 1]}（${seeds.length}本）を全条件で同じ列として使う（共通乱数：同じシード・同じゲート番号での正誤・読む時間・反応は条件をまたいで同じ）`);
  if (REPORT === 'patterns') out.push('- コース：表の「コース」列（CourseGenerator）');
  else if (REPORT !== 'tempos' && REPORT !== 'versus' && REPORT !== 'ghost' && REPORT !== 'planned' && REPORT !== 'phase5' && REPORT !== 'playtest' && REPORT !== 'candidates') out.push(`- コース：${simCourseLabel(COURSE_ID, EARLY)}`);
  out.push(`- 1プレイの上限 ${LIMIT_MS / 60000} 分（上限に達した本数は「上限」列）`);
  out.push('- 表で変えている項目以外は既定値（移動150ms、視界3ゲート、バリア3/3、ミス後の停止 3000ms、報酬 10/5・換算50%、速度倍率 effective、上限後 noop、判定 B θ0.5）');
  out.push('- テンポ：' + SIM_TEMPO_IDS.map(tempoLabel).join('、') + '。既定は公式（一般向けの設定、core の officialConfig()。U-29）');
  out.push('');
  out.push('## プレイヤーモデルの仮定');
  out.push('- 問題は1問ずつ順に読む。読み始め＝max(視界に入った時刻, 前の問題を読み終えた時刻)');
  out.push('- 読む時間：対数正規（中央値＋難易度加算×((qDiff−1)+(cDiff−1))、ばらつき σ）。qDiff/cDiff は実際に出たゲートの値');
  out.push('- 正答率：基本 − 低下Q×(qDiff−1) − 低下C×(cDiff−1)。外れたら反対レーンへ');
  out.push('- 入力＝max(読み終え, 前ゲート通過＋反応時間)。前のゲートを通るまでは動かない。ゲート通過に間に合わなければ諦める');
  out.push(
    table(
      ['モデル', '基本正答率', '低下Q', '低下C', '読む中央値', '難易度加算', 'σ', '反応 平均±SD'],
      PLAYERS.map((p) => [p.label, pct(p.baseAcc), pct(p.accDropQ), pct(p.accDropC), `${p.readMedianMs}ms`, `${p.readPerDiffMs}ms`, String(p.readSigma), `${p.motorMeanMs}±${p.motorSdMs}ms`]),
    ),
  );
  out.push('');
  return out;
}

// ---- テンポ × 判定方式の比較 ----
function compareReport(seeds: number[]): string[] {
  const out: string[] = [];
  const head = [
    'テンポ', '判定', 'モデル',
    '通過 平均', '通過 p10/50/90', '時間 平均', '時間 中央',
    'スコア 平均', '回復', 'ボーナス', '移動遅延ミス率', '間に合わず/本', '終了Lv p10/50/90', '上限', '生成失敗',
  ];
  const rows: string[][] = [];
  const paired: Record<string, RunRow[]> = {};

  for (const preset of SIM_TEMPO_IDS) {
    for (const player of PLAYERS) {
      for (const judge of JUDGES) {
        const cfg = cfgFor(preset, judge);
        const rs = seeds.map((seed) => runOne(cfg, player, seed));
        paired[`${preset}|${player.id}|${judge.id}`] = rs;
        const misses = rs.reduce((a, r) => a + r.miss, 0);
        const late = rs.reduce((a, r) => a + r.moveLate, 0);
        rows.push([
          tempoName(preset),
          judge.label,
          player.label,
          f1(mean(rs.map((r) => r.gates))),
          q3(rs.map((r) => r.gates)),
          mmss(mean(rs.map((r) => r.timeMs))),
          mmss(quantile(rs.map((r) => r.timeMs), 0.5)),
          f0(mean(rs.map((r) => r.score))),
          f2(mean(rs.map((r) => r.recover))),
          f2(mean(rs.map((r) => r.bonus))),
          misses ? pct(late / misses) : '-',
          f2(mean(rs.map((r) => r.tooLate))),
          q3(rs.map((r) => r.level)),
          String(rs.filter((r) => r.hitLimit).length),
          String(noteErrors(rs, `${preset}/${judge.id}/${player.id}`)),
        ]);
      }
    }
  }

  out.push('## テンポ × 判定方式（条件ごとの平均と分布）');
  out.push('- 移動遅延ミス率＝全ミスのうち「目標レーンは正解だったが判定時に届いていなかった」割合（B方式のみ。Cは定義上0）');
  out.push('- 間に合わず/本＝読み終えが通過に間に合わず、入力をあきらめた問題の数（1プレイあたり）');
  out.push('- 終了Lv＝終了したゲートのレベル（0始まり）');
  out.push('');
  out.push(table(head, rows));
  out.push('');

  out.push('## 判定方式の対比較（同じシード・同じモデル。C との差の平均）');
  const prow: string[][] = [];
  for (const preset of SIM_TEMPO_IDS) {
    for (const player of PLAYERS) {
      const c = paired[`${preset}|${player.id}|C`];
      for (const jid of ['B05', 'B10']) {
        const b = paired[`${preset}|${player.id}|${jid}`];
        const dg = b.map((r, k) => r.gates - c[k].gates);
        const worse = dg.filter((x) => x < 0).length;
        const same = dg.filter((x) => x === 0).length;
        prow.push([
          tempoName(preset),
          player.label,
          JUDGES.find((j) => j.id === jid)!.label,
          f1(mean(dg)),
          pct(mean(b.map((r, k) => (c[k].gates ? r.gates / c[k].gates : 1))) - 1),
          `${worse}/${same}/${seeds.length - worse - same}`,
          f0(mean(b.map((r, k) => r.score - c[k].score))),
        ]);
      }
    }
  }
  out.push(table(['テンポ', 'モデル', '判定', '通過ゲート差', '通過比', 'Cより 短/同/長', 'スコア差'], prow));
  out.push('');
  return out;
}

// ---- 報酬バランス（バリア × 報酬） ----
function balanceReport(seeds: number[]): string[] {
  const out: string[] = [];
  out.push(`## 報酬バランス（テンポ ${tempoLabel(BAL_TEMPO)}、判定 ${BAL_JUDGES.map((j) => j.label).join('/')}）`);
  out.push('- バリア＝初期/最大、報酬＝初期必要数/増加幅（必要数 = 初期 + 増加幅 × n(n+1)/2）。換算率は既定 50%');
  out.push('- 回復・ボーナスは1プレイあたりの平均回数。報酬p10/50/90 は回復＋ボーナスの合計回数の分布');
  out.push('');
  const head = ['バリア', '報酬', '判定', 'モデル', '通過 平均', '時間 平均', '時間 p10/50/90', '回復', 'ボーナス', '報酬 p10/50/90', 'スコア 平均', '終了Lv p10/50/90', '上限', '生成失敗'];
  const rows: string[][] = [];
  for (const [bi, bm] of BAL_BARRIERS) {
    for (const [ri, rs_] of BAL_REWARDS) {
      for (const judge of BAL_JUDGES) {
        for (const player of BAL_PLAYERS) {
          const cfg = cfgFor(BAL_TEMPO, judge, (c) => {
            c.barrier = { initial: bi, max: bm };
            c.reward = { ...c.reward, initialRequired: ri, step: rs_ };
          });
          const rs = seeds.map((seed) => runOne(cfg, player, seed));
          rows.push([
            `${bi}/${bm}`,
            `${ri}/${rs_}`,
            judge.label,
            player.label,
            f1(mean(rs.map((r) => r.gates))),
            mmss(mean(rs.map((r) => r.timeMs))),
            q3(rs.map((r) => r.timeMs), mmss),
            f2(mean(rs.map((r) => r.recover))),
            f2(mean(rs.map((r) => r.bonus))),
            q3(rs.map((r) => r.recover + r.bonus)),
            f0(mean(rs.map((r) => r.score))),
            q3(rs.map((r) => r.level)),
            String(rs.filter((r) => r.hitLimit).length),
            String(noteErrors(rs, `${bi}/${bm} ${ri}/${rs_} ${judge.id}/${player.id}`)),
          ]);
        }
      }
    }
  }
  out.push(table(head, rows));
  out.push('');
  return out;
}

// ---- Q-26：バリア × 序盤やさしめ の4パターン ----
function patternsReport(seeds: number[]): string[] {
  const out: string[] = [];
  const pl = (p: PatternSpec) => `${p.bi}/${p.bm}${p.early > 0 ? `＋序盤${p.early}` : ''}${p.stop === null ? '' : p.stop > 0 ? `＋停止${p.stop / 1000}秒` : '＋停止なし'}`;
  out.push('## Q-26 バランス案の比較（判定は既定の B θ=0.5）');
  out.push(`- パターン：${P_PATTERNS.map(pl).join(' / ')}（バリア初期/最大、＋序盤N＝withEarlyEasy levels=N minRecent=3、＋停止＝ミス後の停止。書いていなければ既定 ${defaultConfig().recovery.pauseMs}ms）`);
  out.push(`- テンポ：${P_TEMPOS.map(tempoLabel).join('、')}`);
  out.push('- 時間＝ミス後の停止を含むプレイ時間。走行＝停止を除いた時間。停止＝1プレイあたりの停止回数');
  out.push(`- 早期終了＝速度上昇${SPEED_TASTE_UPS}回未満（初速の1.4倍に届く前）で終了した割合（「速さを味わう前に終わる」の暫定定義）`);
  out.push('- 速度上限到達＝速度が最短間隔になるレベルに届いた割合');
  out.push('- 調整/不足＝判定したゲートのうち meta.fallback に adjust（難易度の調整）／relax・redraw（本当の候補不足）があった割合');
  out.push('- 平均難易度＝判定したゲートの qDiff・cDiff の平均（序盤やさしめの効き具合の確認）');
  out.push('');
  const head = ['コース', 'テンポ', 'パターン', 'モデル', '時間 平均', '時間 p10', '走行 平均', '走行 p10', '停止', '終了Lv 中央', '早期終了', '上限到達', '回復', 'ボーナス', '通過 平均', '平均難易度 q/c', '調整/不足', '生成失敗'];
  const rows: string[][] = [];
  /** 改善の要約用：key = コース|テンポ|モデル → パターンごとの早期終了率と p10 */
  const sumUp: Record<string, { early: number; p10: number; mean: number }[]> = {};
  for (const cid of P_COURSES) {
    for (const tp of P_TEMPOS) {
      for (const pat of P_PATTERNS) {
        const mc = simCourse(cid, pat.early);
        for (const player of PLAYERS.filter((p) => p.id !== 'reflex')) {
          const cfg = cfgFor(tp, JUDGES[0], (c) => {
            c.barrier = { initial: pat.bi, max: pat.bm };
            if (pat.stop !== null) c.recovery = { pauseMs: pat.stop };
          });
          const rs = seeds.map((seed) => runOne(cfg, player, seed, mc));
          const gatesTotal = rs.reduce((a, r) => a + r.gates, 0);
          const earlyRate = rs.filter((r) => r.speedUps < SPEED_TASTE_UPS).length / rs.length;
          const times = rs.map((r) => r.timeMs);
          const runs = rs.map((r) => r.timeMs - r.stoppedMs);
          const key = `${cid}|${tp}|${player.id}`;
          (sumUp[key] ??= []).push({ early: earlyRate, p10: quantile(times, 0.1), mean: mean(times) });
          rows.push([
            cid,
            tempoName(tp),
            pl(pat),
            player.label,
            mmss(mean(times)),
            mmss(quantile(times, 0.1)),
            mmss(mean(runs)),
            mmss(quantile(runs, 0.1)),
            f2(mean(rs.map((r) => r.stops))),
            String(quantile(rs.map((r) => r.level), 0.5)),
            pct(earlyRate),
            pct(rs.filter((r) => r.capReached).length / rs.length),
            f2(mean(rs.map((r) => r.recover))),
            f2(mean(rs.map((r) => r.bonus))),
            f1(mean(rs.map((r) => r.gates))),
            `${f2(rs.reduce((a, r) => a + r.qSum, 0) / Math.max(1, gatesTotal))}/${f2(rs.reduce((a, r) => a + r.cSum, 0) / Math.max(1, gatesTotal))}`,
            `${pct(rs.reduce((a, r) => a + r.fbAdjust, 0) / Math.max(1, gatesTotal))}/${pct(rs.reduce((a, r) => a + r.fbShortage, 0) / Math.max(1, gatesTotal))}`,
            String(noteErrors(rs, `${cid}/${tp}/${pl(pat)}/${player.id}`)),
          ]);
        }
      }
    }
  }
  out.push(table(head, rows));
  out.push('');
  out.push('### 早期終了率の変化（最初のパターンとの差、ポイント）');
  const shead = ['コース', 'テンポ', 'モデル', ...P_PATTERNS.map(pl)];
  const srows: string[][] = [];
  for (const [key, v] of Object.entries(sumUp)) {
    const [cid, tp, pid] = key.split('|');
    srows.push([
      cid,
      tempoName(tp as SimTempoId),
      PLAYERS.find((p) => p.id === pid)!.label,
      ...v.map((x, k) => (k === 0 ? `${pct(x.early)}（p10 ${mmss(x.p10)}）` : `${((x.early - v[0].early) * 100).toFixed(1)}（p10 ${mmss(x.p10)}）`)),
    ]);
  }
  out.push(table(shead, srows));
  out.push('');
  return out;
}

// ---- CPU 対戦 ----
const V_COURSE: SimCourseId = (() => {
  const s = argStr('vcourse') ?? 'mix';
  if (!isSimCourseId(s)) fail(`--vcourse は ${SIM_COURSE_IDS.join(' / ')} のいずれか: ${s}`);
  return s;
})();
const V_TEMPO = (argStr('vtempo') ?? 'official') as SimTempoId;
if (!isSimTempoId(V_TEMPO)) fail(`--vtempo は ${SIM_TEMPO_IDS.join(' / ')}: ${V_TEMPO}`);
const V_SIZES = (argStr('vsizes') ?? '2,4,8').split(',').map((x) => {
  const n = Number(x);
  return Number.isInteger(n) && n >= 2 && n <= 8 ? n : fail(`--vsizes は 2〜8: ${x}`);
});
/** 普通の CPU の動き方（Q-44 の 24）。human＝決める時間の分布と迷い（既定）／plain＝版4までの動き（比較用） */
const V_STYLE = (argStr('cpu-style') ?? defaultVersusConfig().cpuStyle) as VersusConfig['cpuStyle'];
if (V_STYLE !== 'human' && V_STYLE !== 'plain') fail(`--cpu-style は human / plain: ${String(V_STYLE)}`);
/** 対戦の設定（既定値に --cpu-style を当てたもの） */
function simVcfg(): VersusConfig {
  const v = defaultVersusConfig();
  v.cpuStyle = V_STYLE;
  return v;
}

/** CPU 1人でソロを最後まで（対戦と同じ CpuBrain を使う） */
function cpuSolo(cfg: GameConfig, level: CpuLevel, seed: number, mc: CourseFactory) {
  const g = createGame({ seed, cfg, makeCourse: mc });
  const b = new CpuBrain(level, defaultVersusConfig().cpu[level], seed, 1, V_STYLE);
  while (!g.isOver() && g.now < LIMIT_MS) {
    for (const p of b.planGate(g)) g.input(p.lane, p.t);
    g.advanceTo(Math.min(LIMIT_MS, g.gateTime(g.nextGate)));
  }
  const s = g.summary();
  return { gates: s.gates, timeMs: s.timeMs, runMs: s.timeMs - s.stoppedMs, stops: s.stops, score: s.score, moveLate: s.moveLateMisses, miss: s.miss };
}

function versusReport(seeds: number[]): string[] {
  const out: string[] = [];
  const cfg = baseConfig(V_TEMPO);
  const mc = simCourse(V_COURSE);
  const q = (xs: number[], f: (x: number) => string) => `${f(quantile(xs, 0.1))} / ${f(quantile(xs, 0.5))} / ${f(quantile(xs, 0.9))}`;
  out.push(`## CPU 対戦（VERSUS_RULE_VERSION ${VERSUS_RULE_VERSION}、${tempoLabel(V_TEMPO)}テンポ、${simCourseLabel(V_COURSE)}、普通の CPU の動き方 ${V_STYLE}）`);
  out.push(`- 設定は既定値（バリア ${cfg.barrier.initial}/${cfg.barrier.max}、ミス後の停止 ${cfg.recovery.pauseMs}ms、B θ${cfg.judge.thresholdB}）。CPU の振る舞いは config の defaultVersusConfig().cpu（sim のゆっくり/ふつう/上級と同じ値）`);
  out.push('- p10 / 中央 / p90 の順');
  out.push('');
  out.push('### CPU 1人でのソロ（強さごとの通過ゲート・脱落時間）');
  const shead = ['強さ', '通過ゲート', '脱落時間（停止を含む）', '走行時間', '停止回数 平均', 'ミスのうち移動遅延', '得点 中央'];
  const srows: string[][] = [];
  for (const lv of CPU_LEVELS) {
    const rs = seeds.map((seed) => cpuSolo(cfg, lv, seed, mc));
    const misses = rs.reduce((a, r) => a + r.miss, 0);
    srows.push([
      CPU_LEVEL_LABEL[lv],
      q(
        rs.map((r) => r.gates),
        String,
      ),
      q(
        rs.map((r) => r.timeMs),
        mmss,
      ),
      q(
        rs.map((r) => r.runMs),
        mmss,
      ),
      f2(mean(rs.map((r) => r.stops))),
      pct(rs.reduce((a, r) => a + r.moveLate, 0) / Math.max(1, misses)),
      String(quantile(
        rs.map((r) => r.score),
        0.5,
      )),
    ]);
  }
  out.push(table(shead, srows));
  out.push('');
  out.push('### 対戦（全員 CPU、強さは既定の混ぜ方）');
  const vhead = ['人数', '対戦時間', '勝率 よわい', '勝率 ふつう', '勝率 つよい', '平均順位 よわい', '平均順位 ふつう', '平均順位 つよい', '同時脱落がある対戦', '同時優勝', '1位の通過ゲート'];
  const vrows: string[][] = [];
  for (const n of V_SIZES) {
    const win: Record<CpuLevel, number> = { weak: 0, normal: 0, strong: 0 };
    const cnt: Record<CpuLevel, number> = { weak: 0, normal: 0, strong: 0 };
    const rankSum: Record<CpuLevel, number> = { weak: 0, normal: 0, strong: 0 };
    const durs: number[] = [];
    const topGates: number[] = [];
    let simul = 0;
    let coWin = 0;
    for (const seed of seeds) {
      const v = new Versus({ seed, cfg, makeCourse: mc, vcfg: simVcfg(), players: Array.from({ length: n }, () => ({ kind: 'cpu' as const })) });
      v.advanceTo(LIMIT_MS);
      const st = v.standings();
      durs.push(v.endedAt ?? LIMIT_MS);
      const winners = v.winners();
      if (winners.length > 1) coWin += 1;
      const outTimes = st.filter((x) => x.state === 'out').map((x) => x.t);
      if (new Set(outTimes).size < outTimes.length) simul += 1;
      topGates.push(Math.max(...st.filter((x) => x.rank === 1).map((x) => x.gates)));
      for (const x of st) {
        const lv = v.players[x.id].level!;
        cnt[lv] += 1;
        rankSum[lv] += x.rank;
        if (x.rank === 1) win[lv] += 1 / winners.length;
      }
    }
    vrows.push([
      `${n}人`,
      q(durs, mmss),
      ...CPU_LEVELS.map((lv) => (cnt[lv] > 0 ? `${pct(win[lv] / seeds.length)}（参加 ${f1(cnt[lv] / seeds.length)}人）` : '-')),
      ...CPU_LEVELS.map((lv) => (cnt[lv] > 0 ? f2(rankSum[lv] / cnt[lv]) : '-')),
      pct(simul / seeds.length),
      pct(coWin / seeds.length),
      q(topGates, String),
    ]);
  }
  out.push(table(vhead, vrows));
  out.push('- 勝率＝その強さの CPU が1位になった対戦の割合（同時優勝は人数で割る）。2人対戦は強さが2種類だけ入るので、参加人数も添える');
  out.push('- 同時脱落がある対戦＝同じ ms に2人以上が脱落した対戦の割合');
  out.push('');
  out.push(...survivorReport(seeds, cfg, mc));
  return out;
}

/** 最後の1人の扱い（survivor lead＝既定・ユーザー決定 と wins＝比較用）を同じシードで比べる */
function survivorReport(seeds: number[], cfg: GameConfig, mc: CourseFactory): string[] {
  const out: string[] = [];
  const q = (xs: number[], f: (x: number) => string) => (xs.length === 0 ? '-' : `${f(quantile(xs, 0.1))} / ${f(quantile(xs, 0.5))} / ${f(quantile(xs, 0.9))}`);
  const sec = (ms: number) => `${(ms / 1000).toFixed(1)}秒`;
  out.push('### 最後の1人の扱い（lead＝前の人を越えるまで走る・既定 ／ wins＝残った時点で勝ち・比較用）');
  const head = ['人数', '最後の1人が前の人以下（wins で1位より先まで進んだ人がいる）', 'lead で1人で走る時間（その対戦のみ）', 'lead で越えて勝つ', 'lead で越える前に脱落', '勝者が変わる'];
  const rows: string[][] = [];
  for (const n of V_SIZES) {
    let behind = 0;
    let caught = 0;
    let lost = 0;
    let changed = 0;
    const extra: number[] = [];
    for (const seed of seeds) {
      const run = (survivor: 'lead' | 'wins') => {
        const vcfg = simVcfg();
        vcfg.survivor = survivor;
        const v = new Versus({ seed, cfg, makeCourse: mc, vcfg, players: Array.from({ length: n }, () => ({ kind: 'cpu' as const })) });
        v.advanceTo(LIMIT_MS);
        return v;
      };
      const w = run('wins');
      const l = run('lead');
      const ws = w.standings();
      const won = ws.filter((x) => x.state === 'won');
      const isBehind = won.length === 1 && ws.some((x) => x.state === 'out' && (x.gates > won[0].gates || (x.gates === won[0].gates && x.score >= won[0].score)));
      if (!isBehind) continue;
      behind += 1;
      extra.push((l.endedAt ?? LIMIT_MS) - (w.endedAt ?? LIMIT_MS));
      if (l.standings().some((x) => x.state === 'won')) caught += 1;
      else lost += 1;
      if (JSON.stringify(l.winners()) !== JSON.stringify(w.winners())) changed += 1;
    }
    const N = seeds.length;
    rows.push([`${n}人`, pct(behind / N), q(extra, sec), pct(caught / N), pct(lost / N), pct(changed / N)]);
  }
  out.push(table(head, rows));
  out.push('- 割合はすべて対戦全体に対して。1人で走る時間は p10 / 中央 / p90（最後の1人が前の人以下だった対戦だけ）');
  out.push('- 越える前に脱落＝最後の1人が前の人に追いつけずに脱落し、先に脱落していた人が1位になった対戦');
  out.push('');
  return out;
}

// ---- ゴースト ----
/** 振る舞い（SeatBrain）でソロを最後まで */
function brainSolo(g: Game, b: SeatBrain): void {
  while (!g.isOver() && g.now < LIMIT_MS) {
    for (const p of b.planGate(g)) if (p.t >= g.now) g.input(p.lane, p.t);
    g.advanceTo(Math.min(LIMIT_MS, g.gateTime(g.nextGate)));
  }
}

/** 何本ぶんかの傾向をまとめた指標 */
function profileStats(ps: GhostProfile[], gates: number[]) {
  const lat = ps.flatMap((p) => p.latency.flatMap((b) => b.ms));
  const m = mean(lat);
  const sd = Math.sqrt(mean(lat.map((x) => (x - m) ** 2)));
  const sum = (f: (p: GhostProfile) => number) => ps.reduce((a, p) => a + f(p), 0);
  const accOf = (pred: (d: number) => boolean) => {
    let c = 0;
    let n = 0;
    for (const p of ps)
      for (const [k, v] of Object.entries(p.acc.byDiff))
        if (pred(Number(k))) {
          c += v[0];
          n += v[1];
        }
    return n > 0 ? c / n : NaN;
  };
  const genre: Record<string, [number, number]> = {};
  for (const p of ps)
    for (const [k, v] of Object.entries(p.acc.byGenre)) {
      const x = (genre[k] ??= [0, 0]);
      x[0] += v[0];
      x[1] += v[1];
    }
  return {
    latQ: [quantile(lat, 0.1), quantile(lat, 0.5), quantile(lat, 0.9)],
    latCv: m > 0 ? sd / m : NaN,
    waver: sum((p) => p.waver[0]) / Math.max(1, sum((p) => p.waver[1])),
    stay: sum((p) => p.stay[0]) / Math.max(1, sum((p) => p.stay[1])),
    acc: sum((p) => p.acc.all[0]) / Math.max(1, sum((p) => p.acc.all[1])),
    accEasy: accOf((d) => d <= 2),
    accHard: accOf((d) => d >= 4),
    moveLate: sum((p) => p.moveLate[0]) / Math.max(1, sum((p) => p.moveLate[1])),
    gatesMed: quantile(gates, 0.5),
    genre,
  };
}

/** ジャンルごとの正解率の「全体からのずれ」の相関（得意・不得意が似ているか） */
function genreCorr(a: Record<string, [number, number]>, b: Record<string, [number, number]>): number {
  const all = (x: Record<string, [number, number]>) => Object.values(x).reduce((s, v) => [s[0] + v[0], s[1] + v[1]], [0, 0]);
  const [ac, an] = all(a);
  const [bc, bn] = all(b);
  const keys = Object.keys(a).filter((k) => b[k] && a[k][1] >= 30 && b[k][1] >= 30);
  if (keys.length < 3) return NaN;
  const xs = keys.map((k) => a[k][0] / a[k][1] - ac / an);
  const ys = keys.map((k) => b[k][0] / b[k][1] - bc / bn);
  const mx = mean(xs);
  const my = mean(ys);
  const cov = mean(xs.map((x, i) => (x - mx) * (ys[i] - my)));
  const sx = Math.sqrt(mean(xs.map((x) => (x - mx) ** 2)));
  const sy = Math.sqrt(mean(ys.map((y) => (y - my) ** 2)));
  return cov / (sx * sy);
}

function ghostReport(seeds: number[]): string[] {
  const out: string[] = [];
  const cfg = baseConfig(V_TEMPO);
  const mc = simCourse(V_COURSE);
  const vc = defaultVersusConfig();
  const ver = { rule: RULE_VERSION, data: 0, course: 0 };
  out.push(`## ゴースト（案A）と普通の CPU の比較（${tempoLabel(V_TEMPO)}テンポ、${simCourseLabel(V_COURSE)}）`);
  out.push('- お手本＝sim/humanlike.ts の合成プレイヤー（迷い・反応のばらつき・ジャンルの得意不得意を持つ仮定のモデル。実際の人間の記録ではない）');
  out.push('- 各シードでお手本がソロを遊んだ記録を作り、ゴーストはその記録の傾向で **別のシードのコース** を走る（案A）。CPU も同じ別のコース');
  out.push('- 決める時間＝前のゲートを通ってから最後の入力まで（ミス後の停止の直後のゲートを除く）。ばらつき＝標準偏差÷平均');
  out.push('- 迷い＝1ゲートの間に2回以上入力したゲートの割合。入力なし＝同じレーンのまま通ったゲートの割合');
  out.push('- 得意不得意の相関＝ジャンルごとの正解率の「全体からのずれ」がお手本とどれだけ似ているか（30件以上のジャンルだけ）');
  out.push('');
  const head = ['お手本', 'だれ', '決める時間 p10/中央/p90', 'ばらつき', '迷い', '入力なし', '正解率', '正解率 易/難', 'ミスのうち移動遅延', '通過ゲート 中央', '得意不得意の相関'];
  const rows: string[][] = [];
  let verified = 0;
  let total = 0;
  for (const h of HUMANLIKES) {
    const src: GhostProfile[] = [];
    const gh: GhostProfile[] = [];
    const cpu: Record<CpuLevel, GhostProfile[]> = { weak: [], normal: [], strong: [] };
    const gSrc: number[] = [];
    const gGh: number[] = [];
    const gCpu: Record<CpuLevel, number[]> = { weak: [], normal: [], strong: [] };
    for (const seed of seeds) {
      const g = createGame({ seed, cfg, makeCourse: mc });
      playHumanLike(g, h, seed, LIMIT_MS);
      const sum = g.summary();
      const rec = { id: seed, rank: 1, animal: 'cat', score: sum.score, gates: sum.gates, seed, log: encodeLog(g.inputs) ?? '', ver };
      const p = prepareGhost(rec, { cfg, makeCourse: mc, ver });
      total += 1;
      if (!p.profile) continue;
      verified += 1;
      src.push(p.profile);
      gSrc.push(sum.gates);
      const other = seed + 100_000;
      const gg = createGame({ seed: other, cfg, makeCourse: mc });
      brainSolo(gg, new GhostBrain(p.profile, vc.ghost, other, 1));
      gh.push(extractProfile(gg, gg.nextGate));
      gGh.push(gg.nextGate);
      for (const lv of CPU_LEVELS) {
        const cg = createGame({ seed: other, cfg, makeCourse: mc });
        brainSolo(cg, new CpuBrain(lv, vc.cpu[lv], other, 1));
        cpu[lv].push(extractProfile(cg, cg.nextGate));
        gCpu[lv].push(cg.nextGate);
      }
    }
    const S = profileStats(src, gSrc);
    const row = (who: string, x: ReturnType<typeof profileStats>) => [
      h.id,
      who,
      x.latQ.map((v) => `${Math.round(v)}`).join(' / ') + 'ms',
      f2(x.latCv),
      pct(x.waver),
      pct(x.stay),
      pct(x.acc),
      `${pct(x.accEasy)} / ${pct(x.accHard)}`,
      pct(x.moveLate),
      String(x.gatesMed),
      who === 'お手本' ? '-' : f2(genreCorr(S.genre, x.genre)),
    ];
    rows.push(row('お手本', S));
    rows.push(row('ゴースト（案A）', profileStats(gh, gGh)));
    for (const lv of CPU_LEVELS) rows.push(row(`CPU ${CPU_LEVEL_LABEL[lv]}`, profileStats(cpu[lv], gCpu[lv])));
  }
  out.push(table(head, rows));
  out.push(`- 記録の再生が一致して傾向を抜き出せた本数：${verified} / ${total}`);
  out.push('');
  return out;
}

// ---- 通過間隔の比較 ----
function temposReport(seeds: number[]): string[] {
  const out: string[] = [];
  const pat = T_PATTERN;
  const stopMs = pat.stop ?? defaultConfig().recovery.pauseMs;
  const cfgOf = (tp: TempoSpec) =>
    cfgFor('standard', JUDGES[0], (c) => {
      applyTempo(c, tp);
      c.barrier = { initial: pat.bi, max: pat.bm };
      if (pat.stop !== null) c.recovery = { pauseMs: pat.stop };
    });
  const lineLabel = (ms: number) => `${ms}ms以下`;
  out.push('## 通過間隔の比較（判定は既定の B θ=0.5）');
  out.push(`- コース ${simCourseLabel(T_COURSE, pat.early)}`);
  out.push(`- テンポの表記：最初の間隔→最短の間隔/何問ごとにレベル上昇/速度倍率の増分（speedMultStep）`);
  out.push(`- バリア ${pat.bi}/${pat.bm}、ミス後の停止 ${stopMs}ms。テンポ以外は既定値（レベル上昇 速度→選択肢→速度→問題、得点の速度倍率 ${defaultConfig().score.speedMultMode}）`);
  out.push('- 時間＝停止を含むプレイ時間、走行＝停止を除いた時間');
  out.push(`- 早期終了＝速度上昇${SPEED_TASTE_UPS}回未満で終了（テンポごとの相対的な速さ）`);
  out.push(`- ${FAST_LINES.map(lineLabel).join('・')}＝通過間隔がその値以下（絶対的な速さ）に届いた割合。1429ms＝今の標準の速度上昇2回目、1000ms＝同5回目`);
  out.push('- 終了時の速さ＝終了したゲートの通過間隔と、初速に対する倍率（最初の間隔 ÷ 終了時の間隔）');
  out.push('- 得点の速度倍率（effective）＝最初の間隔 ÷ 今の間隔。最初の間隔が長いテンポほど、同じ絶対的な速さでの倍率が大きい');
  out.push('');
  // テンポごとの速度表（レベル1〜は画面表示の番号）
  const LV_SHOW = [0, 1, 3, 5, 7, 9, 11, 13];
  const thead = ['テンポ', ...LV_SHOW.map((lv) => `Lv${lv + 1}`), '速度上限', ...FAST_LINES.map((ms) => `${lineLabel(ms)}になる`), '上限での得点倍率'];
  out.push(
    table(
      thead,
      T_TEMPOS.map((tp) => {
        const c = cfgOf(tp);
        const t = new Tempo(c);
        const cap = t.speedCapLevel();
        const at = (lv: number | null) => (lv === null ? '届かない' : `Lv${lv + 1}（ゲート${lv * tp.params.levelStepGates + 1}〜）`);
        const lineAt = (ms: number) => {
          for (let lv = 0; lv <= 400; lv++) if (t.state(lv).intervalMs <= ms) return lv;
          return null;
        };
        const capMult = cap === null ? '-' : `×${(t.speedMult100(t.state(cap)) / 100).toFixed(2)}`;
        return [tp.label, ...LV_SHOW.map((lv) => `${t.state(lv).intervalMs}`), at(cap), ...FAST_LINES.map((ms) => at(lineAt(ms))), capMult];
      }),
    ),
  );
  out.push('（Lv の列は通過間隔 ms。速度は Lv2・4・6… で上がる）');
  out.push('');
  const head = [
    'テンポ',
    'モデル',
    '時間 平均',
    '時間 p10',
    '走行 平均',
    '走行 p10',
    '通過 平均',
    '通過 p10',
    '終了Lv 中央（画面表示）',
    '早期終了',
    ...FAST_LINES.map(lineLabel),
    '終了時の速さ 中央',
    '終了間隔 中央',
    '上限到達',
    '得点 平均',
    '得点 中央',
    '停止',
    '生成失敗',
  ];
  const rows: string[][] = [];
  const mc = simCourse(T_COURSE, pat.early);
  for (const player of PLAYERS.filter((p) => p.id !== 'reflex')) {
    for (const tp of T_TEMPOS) {
      const cfg = cfgOf(tp);
      const rs = seeds.map((seed) => runOne(cfg, player, seed, mc));
      const times = rs.map((r) => r.timeMs);
      const runs = rs.map((r) => r.timeMs - r.stoppedMs);
      const ratio = rs.map((r) => tp.params.initialIntervalMs / r.endIntervalMs);
      const scores = rs.map((r) => r.score);
      rows.push([
        tp.label,
        player.label,
        mmss(mean(times)),
        mmss(quantile(times, 0.1)),
        mmss(mean(runs)),
        mmss(quantile(runs, 0.1)),
        f1(mean(rs.map((r) => r.gates))),
        String(quantile(rs.map((r) => r.gates), 0.1)),
        String(quantile(rs.map((r) => r.level), 0.5) + 1),
        pct(rs.filter((r) => r.speedUps < SPEED_TASTE_UPS).length / rs.length),
        ...FAST_LINES.map((ms) => pct(rs.filter((r) => r.endIntervalMs <= ms).length / rs.length)),
        `×${f2(quantile(ratio, 0.5))}`,
        `${quantile(rs.map((r) => r.endIntervalMs), 0.5)}ms`,
        pct(rs.filter((r) => r.capReached).length / rs.length),
        f0(mean(scores)),
        String(quantile(scores, 0.5)),
        f2(mean(rs.map((r) => r.stops))),
        String(noteErrors(rs, `tempos/${tp.label}/${player.id}`)),
      ]);
    }
  }
  out.push(table(head, rows));
  out.push('');
  return out;
}

// ---- Q-41：得点を予定の難易度で数える ----
/**
 * 同じプレイ（プレイヤーモデルは実際に出た難易度で正誤・読む時間が決まる）を、
 * 得点の難易度倍率を「実際の難易度」で数えた場合（RULE_VERSION 2 まで）と「予定の難易度」（3 から）で比べる。
 * 比べるのは正解点（normalScore）。ボーナスは正解点から決まるので、ほぼ同じ割合で変わる。
 */
function plannedReport(seeds: number[]): string[] {
  const out: string[] = [];
  const cfg = baseConfig(V_TEMPO);
  out.push(`## 得点を予定の難易度で数える（Q-41、RULE_VERSION ${RULE_VERSION}、${tempoLabel(V_TEMPO)}テンポ）`);
  out.push('- 同じプレイの正解点を、実際の難易度（旧）と予定の難易度（新）で数えて比べる。プレイヤーモデルの正誤・読む時間は実際の難易度のまま');
  out.push('- 食い違い＝判定したゲートのうち予定と実際の難易度が違う割合（↑＝予定のほうが高い＝新のほうが点が高い）');
  out.push('');
  const head = ['コース', 'プレイヤー', '食い違い 問題 ↑/↓', '食い違い 選択肢 ↑/↓', '正解1問の点 旧→新（平均）', '正解点 新÷旧 p10/中央/p90', '正解点 新−旧（中央）'];
  const rows: string[][] = [];
  for (const id of COURSE_PRESET_ORDER) {
    const mc = simCourse(id);
    for (const pl of PLAYERS.filter((x) => x.id !== 'reflex')) {
      let n = 0;
      let qUp = 0;
      let qDown = 0;
      let cUp = 0;
      let cDown = 0;
      let corr = 0;
      let ptsOld = 0;
      let ptsNew = 0;
      const ratio: number[] = [];
      const diff: number[] = [];
      for (const seed of seeds) {
        const g = createGame({ seed, cfg, makeCourse: mc });
        playOut(g, pl, seed, LIMIT_MS);
        let o = 0;
        let nw = 0;
        for (const st of g.stats) {
          n += 1;
          if (st.plannedQDiff > st.qDiff) qUp += 1;
          if (st.plannedQDiff < st.qDiff) qDown += 1;
          if (st.plannedCDiff > st.cDiff) cUp += 1;
          if (st.plannedCDiff < st.cDiff) cDown += 1;
          if (!st.correct) continue;
          const sm = g.tempo.speedMult100(g.tempo.state(st.level));
          o += Math.floor((cfg.score.base * sm * g.diffMult100(st.qDiff, st.cDiff)) / 10000);
          nw += st.points;
          corr += 1;
        }
        ptsOld += o;
        ptsNew += nw;
        if (o > 0) ratio.push(nw / o);
        diff.push(nw - o);
      }
      rows.push([
        id,
        pl.label,
        `${pct(qUp / Math.max(1, n))} / ${pct(qDown / Math.max(1, n))}`,
        `${pct(cUp / Math.max(1, n))} / ${pct(cDown / Math.max(1, n))}`,
        `${f1(ptsOld / Math.max(1, corr))} → ${f1(ptsNew / Math.max(1, corr))}`,
        q3(ratio, (x) => x.toFixed(3)),
        String(quantile(diff, 0.5)),
      ]);
    }
  }
  out.push(table(head, rows));
  out.push('');
  return out;
}

function main(): void {
  const seeds = Array.from({ length: N }, (_, k) => SEED0 + k);
  const started = Date.now();
  const out = header(seeds);
  if (REPORT === 'phase5' || REPORT === 'all') out.push(...phase5Report(seeds, { limitMs: LIMIT_MS, writeBaseline: WRITE_BASELINE }));
  if (REPORT === 'playtest') out.push(...playtestReport(PLAYTEST_FILES, LIMIT_MS, seeds));
  if (REPORT === 'candidates') out.push(...candidatesReport(seeds, LIMIT_MS, PLAYTEST_FILES));
  if (REPORT === 'compare' || REPORT === 'all') out.push(...compareReport(seeds));
  if (REPORT === 'balance' || REPORT === 'all') out.push(...balanceReport(seeds));
  if (REPORT === 'patterns' || REPORT === 'all') out.push(...patternsReport(seeds));
  if (REPORT === 'tempos' || REPORT === 'all') out.push(...temposReport(seeds));
  if (REPORT === 'versus' || REPORT === 'all') out.push(...versusReport(seeds));
  if (REPORT === 'ghost' || REPORT === 'all') out.push(...ghostReport(seeds));
  if (REPORT === 'planned' || REPORT === 'all') out.push(...plannedReport(seeds));
  if (errorsSeen.length) {
    out.push('## コース生成の失敗（先頭の例）');
    for (const e of errorsSeen) out.push(`- ${e}`);
    out.push('');
  }
  out.push(`（計算時間 ${((Date.now() - started) / 1000).toFixed(1)} 秒）`);
  console.log(out.join('\n'));
}

main();
