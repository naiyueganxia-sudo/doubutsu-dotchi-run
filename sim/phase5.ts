import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { DATA_VERSION } from '../src/data/index.ts';
import { COURSE_CONFIG_VERSION, COURSE_PRESET_ORDER } from '../src/course/index.ts';
import { OFFICIAL_COURSE_PRESET, OFFICIAL_INTERVAL, RULE_VERSION, TEMPO_PRESETS, VERSUS_RULE_VERSION, defaultConfig, officialConfig, type GameConfig, type TempoPresetId } from '../src/core/config.ts';
import type { Game } from '../src/core/game.ts';
import { MISS_TYPES, analyzeGame, summarizePlays, type MissType, type PlayAnalysis, type PlaySummary } from '../src/core/playtest.ts';
import { createGame, type CourseFactory } from '../src/core/replay.ts';
import { Versus } from '../src/core/versus.ts';
import { simCourse, type SimCourseId } from './course.ts';
import { HUMANLIKES, playHumanLike, type HumanLike } from './humanlike.ts';
import { PLAYERS, playOut, type PlayerModel } from './model.ts';
import { GUIDES, MIN_LINES, MODEL_METRICS, OTHER_METRICS, type MetricDef } from './phase5-targets.ts';

/**
 * Phase 5 の基準の表（`node sim/sim.ts --report=phase5`）。
 * 一般向けの設定（公式設定 officialConfig()・コース ミックス・B θ0.5）を中心に、複数のプレイヤーモデルで
 * プレイ時間・速さの体験・報酬・停止・ミスの種類・得点・対戦を測り、目安（sim/phase5-targets.ts）と基準値（sim/phase5-baseline.json）と比べる。
 * 短・長と B/C は参考に1回だけ（ユーザー決定 2026-12-10）。判定方式は B θ0.5 に決定（人の試遊で比べない。ユーザー決定 2026-12-10）。
 * 集計は試遊の記録と同じ src/core/playtest.ts（analyzeGame / summarizePlays）。
 */

export const BASELINE_PATH = new URL('./phase5-baseline.json', import.meta.url);

/** プレイの仕方（モデル・合成のお手本） */
interface Runner {
  id: string;
  label: string;
  play: (g: Game, seed: number, limitMs: number) => void;
}

const model = (p: PlayerModel, id = p.id, label = p.label): Runner => ({ id, label, play: (g, seed, lim) => void playOut(g, p, seed, lim) });
const human = (h: HumanLike, label: string): Runner => ({ id: h.id, label, play: (g, seed, lim) => playHumanLike(g, h, seed, lim) });
const P = (id: string) => PLAYERS.find((p) => p.id === id)!;

/** 基準の表のプレイの仕方 */
function runners(): Runner[] {
  return [
    model(P('casual')),
    model(P('average')),
    model(P('skilled')),
    // ふつう・1問ずつ（乱数の列は ふつう と同じ。前のゲートを通ってから次を読み、間に合わなくても押す＝移動遅延が出る）
    model({ ...P('average'), lookAhead: 1, pressLate: true }, 'average-late', 'ふつう・1問ずつ'),
    human(HUMANLIKES[0], 'じっくり型（迷い12%）'),
    human(HUMANLIKES[1], 'せっかち型（迷い20%）'),
  ];
}

/** 指示書の短・標準・長に、公式の時間の間隔（最初 ×1.25・増分0.3）を当てたもの（参考） */
function officialLike(id: TempoPresetId): GameConfig {
  if (id === 'standard') return officialConfig();
  const c = defaultConfig(id);
  const r50 = (v: number) => Math.round(v / 50) * 50;
  c.tempo = { ...c.tempo, initialIntervalMs: r50(c.tempo.initialIntervalMs * OFFICIAL_INTERVAL.initialScale), minIntervalMs: r50(c.tempo.minIntervalMs * OFFICIAL_INTERVAL.minScale) };
  c.speedMultStep = OFFICIAL_INTERVAL.speedMultStep;
  return c;
}

function runMany(cfg: GameConfig, mc: CourseFactory, r: Runner, seeds: readonly number[], limitMs: number): PlaySummary {
  const plays: PlayAnalysis[] = [];
  for (const seed of seeds) {
    const g = createGame({ seed, cfg, makeCourse: mc });
    r.play(g, seed, limitMs);
    plays.push(analyzeGame(g));
  }
  return summarizePlays(plays);
}

// ---- 表示 ----
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const sec = (ms: number) => {
  if (!Number.isFinite(ms)) return '-';
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const fmt = (f: MetricDef['fmt'], v: number) => (f === 'sec' ? sec(v) : f === 'pct' ? pct(v) : Number.isInteger(v) ? String(v) : v.toFixed(2));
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
const q3 = (q: { p10: number; p50: number; p90: number }, f: (x: number) => string) => `${f(q.p10)} / ${f(q.p50)} / ${f(q.p90)}`;
const missText = (m: Record<MissType, number>) => MISS_TYPES.map((t) => pct(m[t])).join(' / ');

export interface Phase5Options {
  limitMs: number;
  writeBaseline: boolean;
}

interface Baseline {
  meta: { n: number; seed0: number; rule: number; versus: number; data: number; course: number; limitMs: number };
  metrics: Record<string, number>;
}

export function phase5Report(seeds: readonly number[], opts: Phase5Options): string[] {
  const out: string[] = [];
  const cfg = officialConfig();
  const course = OFFICIAL_COURSE_PRESET as SimCourseId;
  const mc = simCourse(course);
  const metrics: Record<string, number> = {};
  const rs = runners();

  out.push(`## Phase 5 基準の表（公式設定：${cfg.tempo.initialIntervalMs}→${cfg.tempo.minIntervalMs}ms/${cfg.tempo.levelStepGates}問/+${cfg.speedMultStep}、コース ${course}、B θ${cfg.judge.thresholdB}、バリア ${cfg.barrier.initial}/${cfg.barrier.max}、停止 ${cfg.recovery.pauseMs}ms）`);
  out.push('- **仮定のモデルでの数値。楽しさ・読みやすさ・爽快感は人の試遊で見る（指示書10章）。** 条件の差と、基準値からの変化を見るのに使う');
  out.push('- モデル：ゆっくり・ふつう・上級（正答率・読む時間・反応を仮定。見えたらすぐ読み、間に合わなければ押さない）、ふつう・1問ずつ（前のゲートを通ってから次を読み、間に合わなくても押す）、合成のお手本2種（迷い・停止中の入力・ジャンルの得意不得意あり）');
  out.push('- ミスの種類（推定、src/core/playtest.ts）：知識＝反対を選んでそのまま／遅れ＝移動が間に合わない（B の判定で届かない、または通過直後250ms以内にこのゲートの正解へ入力）／入力なし＝入力せず前のレーンのまま（今のレーンが正解と思った・間に合わなかったを区別できない）／迷い＝正解へ向かってから戻した');
  out.push('- 早期終了＝速度上昇2回未満で終了（「速さを味わう前に終わる」の暫定定義）。p10 / 中央 / p90');
  out.push(`- 上限到達＝最短の通過間隔（${cfg.tempo.minIntervalMs}ms）に届いた割合。参考に出すだけで、目安・基準値には入れない（ユーザー決定 2026-12-10）`);
  out.push('');

  // ---- 1. 基準 ----
  out.push('### 1. 公式設定 × モデル');
  const head = ['モデル', '時間（停止込み）', '走行 中央', '通過 中央', '早期終了', '上限到達（参考）', '報酬 中央', '報酬1回以上', '停止の割合', '得点 中央', 'ミス 知識/遅れ/入力なし/迷い', '脱落のミス 知識/遅れ/入力なし/迷い', '迷い・入力なしのゲート'];
  const rows: string[][] = [];
  const sums = new Map<string, PlaySummary>();
  for (const r of rs) {
    const s = runMany(cfg, mc, r, seeds, opts.limitMs);
    sums.set(r.id, s);
    metrics[`${r.id}.timeP10`] = s.timeMs.p10;
    metrics[`${r.id}.timeP50`] = s.timeMs.p50;
    metrics[`${r.id}.earlyEnd`] = s.earlyEnd;
    metrics[`${r.id}.rewardsP50`] = s.rewardsMedian;
    metrics[`${r.id}.anyReward`] = s.anyReward;
    metrics[`${r.id}.stopShare`] = s.stopShare;
    metrics[`${r.id}.lateShare`] = s.missShare.late;
    metrics[`${r.id}.scoreP50`] = s.score.p50;
    rows.push([
      r.label,
      q3(s.timeMs, sec),
      sec(s.runMs.p50),
      String(s.gates.p50),
      pct(s.earlyEnd),
      pct(s.capReached),
      String(s.rewardsMedian),
      pct(s.anyReward),
      pct(s.stopShare),
      String(s.score.p50),
      missText(s.missShare),
      missText(s.endMissShare),
      `${pct(s.waverRate)} / ${pct(s.stayRate)}`,
    ]);
  }
  out.push(table(head, rows));
  out.push('');

  // ---- 2. 速さごとの決める時間 ----
  out.push('### 2. 速さごとの決める時間と正解率（停止の直後のゲートを除く）');
  out.push('- 決める＝前のゲートの通過から最後の入力まで（中央）。見えてから＝そのゲートが見え始めてから最後の入力まで（中央）。人の試遊でも同じ表を出す');
  const sp: string[][] = [];
  for (const id of ['average', 'average-late', 'h-careful']) {
    const s = sums.get(id)!;
    const label = rs.find((r) => r.id === id)!.label;
    for (const b of s.bySpeed) {
      if (b.gates < 30) continue;
      sp.push([label, `${b.intervalMs}ms`, String(b.gates), b.decideMedianMs === null ? '-' : `${b.decideMedianMs}ms`, b.lastFromVisibleMedianMs === null ? '-' : `${b.lastFromVisibleMedianMs}ms`, pct(b.accuracy)]);
    }
  }
  out.push(table(['モデル', '通過間隔', 'ゲート数', '決める 中央', '見えてから 中央', '正解率'], sp));
  out.push('');

  // ---- 3. コース別の得点 ----
  out.push('### 3. コース別（ふつう、公式のテンポ）');
  const cr: string[][] = [];
  const avg = rs.find((r) => r.id === 'average')!;
  const byCourse = new Map<string, PlaySummary>();
  for (const id of COURSE_PRESET_ORDER) byCourse.set(id, id === course ? sums.get('average')! : runMany(cfg, simCourse(id), avg, seeds, opts.limitMs));
  const base = byCourse.get(course)!.score.p50;
  let spread = 0;
  for (const [id, s] of byCourse) {
    const d = base > 0 ? s.score.p50 / base - 1 : 0;
    if (id !== course) spread = Math.max(spread, Math.abs(d));
    cr.push([id, q3(s.timeMs, sec), String(s.gates.p50), String(s.score.p50), id === course ? '（基準）' : `${d >= 0 ? '+' : ''}${pct(d)}`, pct(s.earlyEnd)]);
  }
  metrics.courseSpread = spread;
  out.push(table(['コース', '時間', '通過 中央', '得点 中央', 'ミックスとの差', '早期終了'], cr));
  out.push('');

  // ---- 4. 参考：短・長、B/C ----
  out.push('### 4. 参考（1回だけ）：テンポ（短・長に公式の間隔を当てたもの）と判定方式');
  out.push('- 見えたらすぐ読むモデルは移動の遅れを出さず、1問ずつのモデルでも遅れのミスは数%なので、B/C の差は小さく出る。判定方式は人の試遊で比べず B θ0.5 に決定（ユーザー決定 2026-12-10）。この表は参考');
  const variants: { label: string; cfg: GameConfig }[] = [
    { label: `公式 B θ0.5`, cfg },
    { label: '公式 B θ1.0', cfg: { ...officialConfig(), judge: { ...cfg.judge, mode: 'B', thresholdB: 1 } } },
    { label: '公式 C', cfg: { ...officialConfig(), judge: { ...cfg.judge, mode: 'C' } } },
    ...(['short', 'long'] as const).map((id) => {
      const c = officialLike(id);
      return { label: `${TEMPO_PRESETS[id].label} ${c.tempo.initialIntervalMs}→${c.tempo.minIntervalMs}/${c.tempo.levelStepGates}問`, cfg: c };
    }),
  ];
  const ref: string[][] = [];
  for (const v of variants) {
    for (const id of ['average', 'average-late', 'skilled', 'h-quick']) {
      const r = rs.find((x) => x.id === id)!;
      const s = v.cfg === cfg ? sums.get(id)! : runMany(v.cfg, mc, r, seeds, opts.limitMs);
      ref.push([v.label, r.label, sec(s.timeMs.p50), String(s.gates.p50), pct(s.earlyEnd), pct(s.capReached), pct(s.missShare.late), String(s.score.p50)]);
    }
  }
  out.push(table(['条件', 'モデル', '時間 中央', '通過 中央', '早期終了', '上限到達', '遅れのミス', '得点 中央'], ref));
  out.push('');

  // ---- 5. 感度 ----
  out.push('### 5. 感度（ふつうの仮定を変えたら、どれだけ動くか）');
  const a = P('average');
  const sens: { label: string; p: PlayerModel }[] = [
    { label: 'ふつう（そのまま）', p: a },
    { label: '正答率 −3pt', p: { ...a, baseAcc: a.baseAcc - 0.03 } },
    { label: '正答率 +3pt', p: { ...a, baseAcc: a.baseAcc + 0.03 } },
    { label: '読む時間 ×0.8', p: { ...a, readMedianMs: a.readMedianMs * 0.8 } },
    { label: '読む時間 ×1.25', p: { ...a, readMedianMs: a.readMedianMs * 1.25 } },
    { label: '反応 +60ms', p: { ...a, motorMeanMs: a.motorMeanMs + 60 } },
    { label: '1問ずつ・押し遅れ', p: { ...a, lookAhead: 1, pressLate: true } },
    { label: '1問ずつ・読む時間 ×1.25', p: { ...a, lookAhead: 1, pressLate: true, readMedianMs: a.readMedianMs * 1.25 } },
  ];
  const se: string[][] = [];
  for (const x of sens) {
    const s = x.p === a ? sums.get('average')! : runMany(cfg, mc, model(x.p, 'average', x.label), seeds, opts.limitMs);
    se.push([x.label, q3(s.timeMs, sec), pct(s.earlyEnd), pct(s.capReached), String(s.rewardsMedian), String(s.score.p50), pct(s.missShare.late)]);
  }
  out.push(table(['仮定', '時間', '早期終了', '上限到達', '報酬 中央', '得点 中央', '遅れのミス'], se));
  out.push('- 見えたらすぐ読むモデルでは、読む時間・反応を変えても結果が変わらない（3ゲート先から読むので時間が余る。脱落はほぼ知識のミスだけで決まる）。');
  out.push('  正答率の数ポイントで時間・早期終了が大きく動くので、結論はモデルの仮定に強く依存する（人の試遊で合わせ直す：順4）');
  out.push('');

  // ---- 6. 対戦 ----
  out.push(`### 6. 対戦（全員 CPU、公式設定、${course}、VERSUS_RULE_VERSION ${VERSUS_RULE_VERSION}・最後の1人は前の人を越えるまで）`);
  const vr: string[][] = [];
  for (const n of [4, 8]) {
    const times: number[] = [];
    const alone: number[] = [];
    let strong = 0;
    let strongSeats = 0;
    for (const seed of seeds) {
      const v = new Versus({ seed, cfg, makeCourse: mc, players: Array.from({ length: n }, () => ({ kind: 'cpu' as const })) });
      let aloneFrom: number | null = null;
      let t = 0;
      while (!v.isOver() && t < opts.limitMs) {
        t = Math.min(opts.limitMs, t + 1000);
        v.advanceTo(t);
        for (const e of v.drainEvents()) if (e.type === 'out' && e.alive === 1) aloneFrom = e.t;
      }
      const end = v.endedAt ?? opts.limitMs;
      times.push(end);
      alone.push(aloneFrom === null ? 0 : end - aloneFrom);
      strongSeats += v.players.filter((p) => p.level === 'strong').length / n;
      const w = v.winners();
      for (const id of w) if (v.players[id].level === 'strong') strong += 1 / w.length;
    }
    const tq = { p10: q(times, 0.1), p50: q(times, 0.5), p90: q(times, 0.9) };
    metrics[`v${n}.timeP50`] = tq.p50;
    if (n === 8) {
      metrics['v8.aloneP90'] = q(alone, 0.9);
      metrics['v8.strongWin'] = strong / seeds.length;
    }
    vr.push([`${n}人`, q3(tq, sec), `${sec(q(alone, 0.5))} / ${sec(q(alone, 0.9))}`, pct(strong / seeds.length), pct(strongSeats / seeds.length)]);
  }
  out.push(table(['人数', '対戦時間', '最後の1人が走る時間 中央 / p90', 'つよい CPU が勝った割合', 'つよいの席の割合'], vr));
  out.push('- CPU の強さの割り当ては既定（vcfg.cpuMix）。つよい CPU が勝った割合は、つよいの席が多いほど上がる');
  out.push('');

  // ---- 7. 最低ライン・目安 ----
  out.push('### 7. 最低ライン（合否）と目安（仮値。sim/phase5-targets.ts）');
  const ml: string[][] = [];
  let failN = 0;
  for (const m of MIN_LINES) {
    const v = metrics[m.key];
    const ok = v !== undefined && (m.op === '>=' ? v >= m.value : v <= m.value);
    if (!ok) failN += 1;
    ml.push(['最低ライン', m.label, v === undefined ? '-' : fmtKey(m.key, v), ok ? '合格' : '**不合格**']);
  }
  for (const g of GUIDES) {
    const v = metrics[g.key];
    const ok = v !== undefined && (g.min === undefined || v >= g.min) && (g.max === undefined || v <= g.max);
    ml.push(['目安', g.label, v === undefined ? '-' : fmtKey(g.key, v), ok ? '○' : '△']);
  }
  out.push(table(['種類', '内容', '値', '判定'], ml));
  out.push(failN === 0 ? '- 最低ラインはすべて合格' : `- **最低ラインの不合格が ${failN} 件**`);
  out.push('');

  // ---- 8. 基準値との比較 ----
  const meta: Baseline['meta'] = { n: seeds.length, seed0: seeds[0], rule: RULE_VERSION, versus: VERSUS_RULE_VERSION, data: Number(DATA_VERSION), course: COURSE_CONFIG_VERSION, limitMs: opts.limitMs };
  out.push('### 8. 基準値（sim/phase5-baseline.json）との比較');
  let baseline: Baseline | null = null;
  if (existsSync(BASELINE_PATH)) {
    try {
      baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as Baseline;
    } catch {
      out.push('- 基準値のファイルが読めない');
    }
  }
  if (!baseline) out.push('- 基準値がまだない（`--write-baseline` で今の値を基準値にする）');
  else {
    if (JSON.stringify(baseline.meta) !== JSON.stringify(meta)) out.push(`- **条件が基準値と違う**（基準 ${JSON.stringify(baseline.meta)} ／ 今 ${JSON.stringify(meta)}）。版が上がった・シード数が違うときは、確かめたうえで基準値を作り直す`);
    const warn: string[][] = [];
    const changed: string[][] = [];
    for (const [key, v] of Object.entries(metrics)) {
      const b = baseline.metrics[key];
      const def = defOf(key);
      if (b === undefined || !def) continue;
      const d = v - b;
      const tol = Math.max(def.tol.abs ?? 0, (def.tol.rel ?? 0) * Math.abs(b));
      if (Math.abs(d) <= tol) continue;
      const row = [key, def.label, fmt(def.fmt, b), fmt(def.fmt, v)];
      const worse = (def.better === 'higher' && d < 0) || (def.better === 'lower' && d > 0);
      if (worse) warn.push(row);
      else changed.push(row);
    }
    out.push(warn.length === 0 ? '- 基準値より悪くなった指標はない' : `- **警告：基準値より悪くなった指標が ${warn.length} 件**`);
    if (warn.length) out.push(table(['キー', '指標', '基準値', '今'], warn));
    if (changed.length) {
      out.push(`- 許す幅を超えて変わった指標（良くなった、または良し悪しのないもの）：${changed.length} 件`);
      out.push(table(['キー', '指標', '基準値', '今'], changed));
    }
  }
  if (opts.writeBaseline) {
    writeFileSync(BASELINE_PATH, JSON.stringify({ meta, metrics } satisfies Baseline, null, 2) + '\n');
    out.push('- 今の値を基準値として書き込んだ（sim/phase5-baseline.json）');
  }
  out.push('');
  return out;
}

function q(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? NaN : s[Math.min(s.length - 1, Math.floor(p * s.length))];
}

function defOf(key: string): MetricDef | undefined {
  if (OTHER_METRICS[key]) return OTHER_METRICS[key];
  const m = /\.([A-Za-z0-9]+)$/.exec(key);
  return m ? MODEL_METRICS[m[1]] : undefined;
}

function fmtKey(key: string, v: number): string {
  const d = defOf(key);
  return d ? fmt(d.fmt, v) : String(v);
}
