import { readFileSync } from 'node:fs';
import { COURSE_CONFIG_VERSION, CourseGenerator, checkCourseConfig, type CourseConfig } from '../src/course/index.ts';
import { DATA_VERSION } from '../src/data/index.ts';
import { RULE_VERSION, cloneConfig, officialConfig, type GameConfig } from '../src/core/config.ts';
import { MISS_TYPES, analyzeGame, parsePlaytestExport, summarizePlays, type PlayAnalysis, type PlaySummary, type PlaytestRecord } from '../src/core/playtest.ts';
import { createGame, decodeLog, replay, type CourseFactory } from '../src/core/replay.ts';
import { simCourse } from './course.ts';
import { calibrateAcc, fitPlayer, weightedAccuracy } from './fit.ts';
import { PLAYERS, playOut, type PlayerModel } from './model.ts';

/**
 * 試遊の記録の集計（`node sim/sim.ts --report=playtest --playtest=書き出したファイル.json[,別のファイル]`）。
 * 記録を1つずつ再生して結果を照合し（版が違う・結果が合わない記録は除く）、phase5 と同じ指標で集計する。
 * 一般向けの設定（category normal）の記録は、同じ設定・同じシードでのモデルと並べる（順4 の合わせ直しの材料）。
 */

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const sec = (ms: number) => {
  if (!Number.isFinite(ms)) return '-';
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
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

const AVG = PLAYERS.find((p) => p.id === 'average')!;

function courseOf(courseCfg: CourseConfig): CourseFactory {
  return (seed, tempo) => new CourseGenerator({ seed, course: JSON.parse(JSON.stringify(courseCfg)) as CourseConfig, levelOf: (i) => tempo.stateForGate(i) });
}

export interface Loaded {
  rec: PlaytestRecord;
  play: PlayAnalysis;
}

/** 記録を再生して照合する。使えない記録は理由ごとに数える */
export function loadPlaytests(paths: readonly string[]): { ok: Loaded[]; dropped: Record<string, number>; notes: string[] } {
  const ok: Loaded[] = [];
  const dropped: Record<string, number> = {};
  const notes: string[] = [];
  const drop = (why: string) => (dropped[why] = (dropped[why] ?? 0) + 1);
  for (const path of paths) {
    const p = parsePlaytestExport(readFileSync(path, 'utf8'));
    if (p.error) {
      notes.push(`${path}：${p.error}`);
      continue;
    }
    for (let k = 0; k < p.skipped; k++) drop('形が崩れている');
    for (const rec of p.records) {
      if (rec.ver.rule !== RULE_VERSION || rec.ver.data !== Number(DATA_VERSION) || rec.ver.course !== COURSE_CONFIG_VERSION) {
        drop('版が違う');
        continue;
      }
      const cfg = rec.cfg;
      const courseCfg = rec.courseCfg as CourseConfig;
      if (checkCourseConfig(courseCfg).some((m) => m.level === 'error')) {
        drop('設定が不正');
        continue;
      }
      const log = decodeLog(rec.log);
      if (!log) {
        drop('操作記録が読めない');
        continue;
      }
      let out;
      try {
        out = replay({ seed: rec.seed, cfg: cloneConfig(cfg), makeCourse: courseOf(courseCfg) }, log);
      } catch {
        drop('再生で失敗');
        continue;
      }
      // やめた（quit）記録は終わっていないので、時間は記録の値まで
      const g = out.game;
      if (out.score !== rec.result.score || out.gates !== rec.result.gates || (rec.result.end === 'over' && out.timeMs !== rec.result.timeMs)) {
        drop('結果が合わない');
        continue;
      }
      ok.push({ rec, play: analyzeGame(g) });
    }
  }
  return { ok, dropped, notes };
}

function rowOf(label: string, s: PlaySummary): string[] {
  return [
    label,
    String(s.plays),
    q3(s.timeMs, sec),
    sec(s.runMs.p50),
    String(s.gates.p50),
    pct(s.earlyEnd),
    pct(s.capReached),
    String(s.rewardsMedian),
    pct(s.stopShare),
    String(s.score.p50),
    MISS_TYPES.map((t) => pct(s.missShare[t])).join(' / '),
    `${pct(s.waverRate)} / ${pct(s.stayRate)}`,
  ];
}
const HEAD = ['群', 'プレイ数', '時間 p10/中央/p90', '走行 中央', '通過 中央', '早期終了', '上限到達', '報酬 中央', '停止の割合', '得点 中央', 'ミス 知識/遅れ/入力なし/迷い', '迷い・入力なしのゲート'];

/** 順4：一般向けの記録から本人のモデルを合わせ、同じシードと公式設定の多数シードで確かめる */
/** 公式設定（または一般向け）の記録から、本人のモデルを当てはめて正答率を合わせ込む */
export function calibratedFit(normal: readonly Loaded[], limitMs: number) {
  const ahead = normal[0].rec.cfg.view.gatesAhead;
  const f = fitPlayer(normal.map((x) => x.play), ahead);
  // 正答率をシミュレーションで合わせ込む（記録の設定で 100 シード。人の難易度の割合で重みをつけた正解率を人に合わせる）
  const humanAcc = f.accuracy;
  const base = normal[0].rec;
  const calSeeds = Array.from({ length: 100 }, (_, i) => 900_000 + i);
  const accuracyOf = (p: PlayerModel) => {
    const byX = new Map<number, { n: number; correct: number }>();
    for (const seed of calSeeds) {
      const g = createGame({ seed, cfg: cloneConfig(base.cfg), makeCourse: courseOf(base.courseCfg as CourseConfig) });
      playOut(g, p, seed, limitMs);
      for (const x of analyzeGame(g).perGate) {
        const b = byX.get(x.actualDiff - 2) ?? byX.set(x.actualDiff - 2, { n: 0, correct: 0 }).get(x.actualDiff - 2)!;
        b.n += 1;
        if (x.correct) b.correct += 1;
      }
    }
    return weightedAccuracy(byX, f.byX);
  };
  const cal = calibrateAcc(f.model, humanAcc, accuracyOf);
  return { f, cal, humanAcc };
}

/** 一般向けの設定の記録（category normal、または cfg が公式設定と同じもの） */
export function officialRecords(ok: readonly Loaded[]): Loaded[] {
  const official = JSON.stringify(officialConfig());
  return ok.filter((x) => x.rec.category === 'normal' || JSON.stringify(x.rec.cfg) === official);
}

function fitSection(normal: Loaded[], limitMs: number, seeds: readonly number[]): string[] {
  const out: string[] = [];
  out.push('### 合わせ直し（順4）：試遊に合わせたモデル');
  const { f, cal, humanAcc } = calibratedFit(normal, limitMs);
  const m = cal.model;
  const sh = m.accShift ?? 0;
  out.push(`- 正答率の合わせ込み：人のゲート正解率 ${pct(humanAcc)} に、人と同じ難易度の割合で数えたモデルの正解率が合うよう、表の正答率に ${sh >= 0 ? '+' : ''}${(sh * 100).toFixed(1)}pt（モデル ${pct(cal.accuracy)}。時間切れのミスを二重に数えないため）`);
  if (normal.length < 8) out.push(`- **記録が ${normal.length} 回しかない。値はとても不確か**`);
  out.push(`- 使った記録 ${f.plays} 回・${f.gates} ゲート。読み方：${f.readsAhead ? `先読み（決める時間の中央 ${f.decideMedianMs}ms が ${350}ms 未満）` : `1問ずつ（決める時間の中央 ${f.decideMedianMs}ms）`}`);
  const r2 = (x: number) => x.toFixed(3);
  out.push(
    table(
      ['項目', '合わせた値', '95%の幅（同じ人の記録の引き直し）', 'ふつう（今の仮定）'],
      [
        ['全体の正解率（人）', pct(f.accuracy), `${pct(f.ci.accuracy[0])}〜${pct(f.ci.accuracy[1])}（二項の区間と広い方）`, '-'],
        ['基本正答率（直線の切片）', r2(m.baseAcc), `${r2(f.ci.baseAcc[0])}〜${r2(Math.min(1, f.ci.baseAcc[1]))}`, r2(AVG.baseAcc)],
        ['難易度1段ごとの低下', r2(m.accDropQ), `${r2(f.ci.drop[0])}〜${r2(f.ci.drop[1])}`, `${AVG.accDropQ}/${AVG.accDropC}`],
        ['決める時間の中央', `${f.decideMedianMs}ms`, `${f.ci.decideMedianMs[0]}〜${f.ci.decideMedianMs[1]}ms`, '-'],
        ['読む時間 中央・加算・σ', `${m.readMedianMs}ms・${m.readPerDiffMs}ms・${m.readSigma}`, '-', `${AVG.readMedianMs}ms・${AVG.readPerDiffMs}ms・${AVG.readSigma}`],
        ['反応', `${m.motorMeanMs}±${m.motorSdMs}ms`, '-', `${AVG.motorMeanMs}±${AVG.motorSdMs}ms`],
        ['先読み・押し遅れ', `${m.lookAhead}・${m.pressLate ? 'あり' : 'なし'}`, '-', '視界・なし'],
      ],
    ),
  );
  out.push('');
  out.push(`#### 難易度ごとの正答率（x＝(問題−1)+(選択肢−1)、実際の難易度。表＝人の値を ${10} 件ぶん直線に寄せ、難しいほど下がるよう揃えた値＋合わせ込み）`);
  const avgAcc = (x: number) => Math.max(0, Math.min(1, AVG.baseAcc - ((AVG.accDropQ + AVG.accDropC) / 2) * x));
  out.push(
    table(
      ['x', 'ゲート数', '人', 'モデルの表', 'ふつう（今の仮定・目安）'],
      f.byX.map((b) => [String(b.x), String(b.n), pct(b.correct / b.n), pct(Math.max(0, Math.min(1, (m.accByDiff?.[b.x] ?? NaN) + sh))), pct(avgAcc(b.x))]),
    ),
  );
  // 同じシードで比べる
  const replayModel = (p: PlayerModel) =>
    summarizePlays(
      normal.map((x) => {
        const g = createGame({ seed: x.rec.seed, cfg: cloneConfig(x.rec.cfg), makeCourse: courseOf(x.rec.courseCfg as CourseConfig) });
        playOut(g, p, x.rec.seed, limitMs);
        return analyzeGame(g);
      }),
    );
  out.push('');
  out.push('#### 同じシードで、人と合わせたモデル（当てはめの確かめ。合わせた記録そのものなので甘く出る）');
  out.push(table(HEAD, [rowOf('人（試遊）', summarizePlays(normal.map((x) => x.play))), rowOf('合わせたモデル', replayModel(m))]));
  // 公式設定・多数シード
  const cfg = officialConfig();
  const mc = simCourse('mix');
  const many = (p: PlayerModel) =>
    summarizePlays(
      seeds.map((seed) => {
        const g = createGame({ seed, cfg: cloneConfig(cfg), makeCourse: mc });
        playOut(g, p, seed, limitMs);
        return analyzeGame(g);
      }),
    );
  const lo = { ...m, accShift: sh + (f.ci.accuracy[0] - f.accuracy) };
  const hi = { ...m, accShift: sh + (f.ci.accuracy[1] - f.accuracy) };
  out.push('');
  out.push(`#### 公式設定・mix・${seeds.length} シードでの、合わせたモデル（正答率は95%の幅の両端も）`);
  out.push(table(HEAD, [rowOf('合わせたモデル', many(m)), rowOf(`正解率 ${pct(f.ci.accuracy[0])} 相当`, many(lo)), rowOf(`正解率 ${pct(f.ci.accuracy[1])} 相当`, many(hi)), rowOf('ふつう（今の仮定）', many(AVG))]));
  out.push('- 1人分の記録なので、合わせたモデルは「この人」のモデル。ゆっくり・上級などの人のちがいは今の仮定のまま（試遊からは出ない）');
  out.push('');
  return out;
}

export function playtestReport(paths: readonly string[], limitMs: number, fitSeeds: readonly number[] = Array.from({ length: 200 }, (_, i) => i + 1)): string[] {
  const out: string[] = [];
  out.push(`## 試遊の記録の集計（${paths.join(', ')}）`);
  const { ok, dropped, notes } = loadPlaytests(paths);
  for (const n of notes) out.push(`- 読めないファイル：${n}`);
  const dn = Object.entries(dropped);
  out.push(`- 使った記録 ${ok.length} 件${dn.length ? `、除いた記録 ${dn.map(([k, v]) => `${k} ${v}`).join('、')}` : ''}（今の版：RULE ${RULE_VERSION}、DATA ${DATA_VERSION}、COURSE ${COURSE_CONFIG_VERSION}）`);
  out.push('- 個人は記録にない。端末ごとの通し番号（n）は、同じ端末の何回目かを見るためだけに使う');
  out.push('');
  if (ok.length === 0) return out;

  // 群：一般向け、開発者設定は variant と判定方式ごと（B/C の遊び比べは category 'dev'・variant 'default' で、cfg.judge.mode で見分ける）
  const judgeKey = (c: GameConfig) => (c.judge.mode === 'B' ? `B θ${c.judge.thresholdB}` : c.judge.mode);
  const groups = new Map<string, Loaded[]>();
  for (const x of ok) {
    const key = x.rec.category === 'normal' ? '一般向け' : `開発者 ${x.rec.variant ?? '(なし)'}（${judgeKey(x.rec.cfg)}）`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(x);
  }
  out.push('### 群ごと');
  out.push(table(HEAD, [...groups].map(([k, v]) => rowOf(k, summarizePlays(v.map((x) => x.play))))));
  out.push('');

  // 判定方式ごと（判定方式は B θ0.5 に決定し、人の試遊では比べない：ユーザー決定 2026-12-10。判定方式の違う記録が来たときのために残す）
  const byJudge = new Map<string, Loaded[]>();
  for (const x of ok) (byJudge.get(judgeKey(x.rec.cfg)) ?? byJudge.set(judgeKey(x.rec.cfg), []).get(judgeKey(x.rec.cfg))!).push(x);
  if (byJudge.size > 1) {
    out.push('### 判定方式ごと（全部の群。少ない回数では差を決められない。「ずれた感じ」と遅れのミスを主に見る）');
    const avgOf = (xs: Loaded[], f: (v: NonNullable<PlaytestRecord['survey']>) => number | null) => {
      const v = xs.map((x) => x.rec.survey).filter((s) => s !== null).map(f).filter((n): n is number => n !== null);
      return v.length ? `${(v.reduce((a, b) => a + b, 0) / v.length).toFixed(1)}（${v.length}）` : '-';
    };
    const rows = [...byJudge].map(([k, xs]) => {
      const s = summarizePlays(xs.map((x) => x.play));
      const late = xs.reduce((a, x) => a + x.play.misses.late, 0);
      const miss = xs.reduce((a, x) => a + MISS_TYPES.reduce((b, t) => b + x.play.misses[t], 0), 0);
      return [k, String(xs.length), String(s.gates.p50), sec(s.timeMs.p50), `${late}/${miss}`, avgOf(xs, (v) => v.offFeel), avgOf(xs, (v) => v.fun)];
    });
    out.push(table(['判定', 'プレイ数', '通過 中央', '時間 中央', '遅れのミス/全ミス', 'ずれた感じ（1〜5）', '爽快感'], rows));
    const seedsOf = (k: string) => new Set((byJudge.get(k) ?? []).map((x) => x.rec.seed));
    const keys = [...byJudge.keys()];
    const pairs = keys.flatMap((a, i) => keys.slice(i + 1).map((b) => `${a}×${b} ${[...seedsOf(a)].filter((x) => seedsOf(b).has(x)).length}`));
    out.push(`- 同じシードで遊んだ組：${pairs.join('、')}`);
    // シードごとの組（判定方式だけが違う記録どうし。ゲートの中身と速さはゲート番号ごとに同じ。時刻は停止の数が分かれると後ろがずれる）
    const rest = (x: Loaded) => {
      const c = cloneConfig(x.rec.cfg);
      c.judge = { mode: 'B', thresholdB: 0 };
      return `${x.rec.seed}|${JSON.stringify(c)}|${JSON.stringify(x.rec.courseCfg)}`;
    };
    const bySeed = new Map<string, Loaded[]>();
    for (const x of ok) (bySeed.get(rest(x)) ?? bySeed.set(rest(x), []).get(rest(x))!).push(x);
    const prow: string[][] = [];
    for (const xs of bySeed.values()) {
      if (new Set(xs.map((x) => judgeKey(x.rec.cfg))).size < 2) continue;
      const cell = (x: Loaded) => `${judgeKey(x.rec.cfg)}：${x.play.gates}ゲート・遅れ${x.play.misses.late}・停止${x.play.stops}・ずれ${x.rec.survey?.offFeel ?? '-'}`;
      const sorted = [...xs].sort((a, b) => a.rec.n - b.rec.n);
      prow.push([String(xs[0].rec.seed), sorted.map(cell).join(' → ')]);
    }
    if (prow.length) {
      out.push('- 判定方式だけが違う組（同じシード・同じ設定・同じコース。遊んだ順）');
      out.push(table(['シード', '記録'], prow));
    } else out.push('- 判定方式だけが違う組はない（シードかほかの設定・コースが違う）');
    out.push('');
  }

  // 一般向け（または開発者画面で公式設定を読み込んで遊んだ）記録とモデル（同じ設定・同じシード）
  const official = JSON.stringify(officialConfig());
  const normal = officialRecords(ok);
  if (normal.length > 0) {
    out.push('### 一般向けの設定の記録と、同じ設定・同じシードのモデル（合わせ直しの材料）');
    const off = normal.filter((x) => JSON.stringify(x.rec.cfg) === official).length;
    const courses = new Set(normal.map((x) => JSON.stringify(x.rec.courseCfg))).size;
    out.push(`- 使う記録：category normal ＋ 開発者画面で cfg が公式設定と同じもの（B/C の遊び比べの B を含む）。${normal.length} 件（公式設定と同じ cfg ${off} 件、コース設定 ${courses} 種類）`);
    const rows: string[][] = [rowOf('人（試遊）', summarizePlays(normal.map((x) => x.play)))];
    for (const p of PLAYERS.filter((p) => p.id !== 'reflex')) {
      const plays = normal.map((x) => {
        const g = createGame({ seed: x.rec.seed, cfg: cloneConfig(x.rec.cfg), makeCourse: courseOf(x.rec.courseCfg as CourseConfig) });
        playOut(g, p, x.rec.seed, limitMs);
        return analyzeGame(g);
      });
      rows.push(rowOf(`モデル ${p.label}`, summarizePlays(plays)));
    }
    out.push(table(HEAD, rows));
    out.push('');
    const s = summarizePlays(normal.map((x) => x.play));
    out.push('#### 人：速さごとの決める時間と正解率（停止の直後を除く）');
    out.push(table(['通過間隔', 'ゲート数', '決める 中央', '見えてから 中央', '正解率'], s.bySpeed.map((b) => [`${b.intervalMs}ms`, String(b.gates), b.decideMedianMs === null ? '-' : `${b.decideMedianMs}ms`, b.lastFromVisibleMedianMs === null ? '-' : `${b.lastFromVisibleMedianMs}ms`, pct(b.accuracy)])));
    out.push('');
    out.push('#### 人：予定の難易度（問題＋選択肢）ごとの正解率');
    out.push(table(['難易度', 'ゲート数', '正解率'], s.byDiff.map((b) => [String(b.diff), String(b.gates), pct(b.accuracy)])));
    out.push('');
    // 続けて遊んだか（端末の通し番号ごと）
    const retry = normal.filter((x) => x.rec.session.retry).length;
    const surveys = normal.map((x) => x.rec.survey).filter((v) => v !== null);
    const avg = (f: (v: NonNullable<PlaytestRecord['survey']>) => number | null) => {
      const xs = surveys.map(f).filter((v): v is number => v !== null);
      return xs.length ? `${(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2)}（${xs.length}件）` : '-';
    };
    out.push(`- 「もう一度」から始めた割合 ${pct(retry / normal.length)}。感想の平均（1〜5）：爽快感 ${avg((v) => v.fun)}、読みやすさ ${avg((v) => v.readable)}、ずれた感じ ${avg((v) => v.offFeel)}、もう一回 ${avg((v) => v.again)}`);
    out.push('');
    out.push(...fitSection(normal, limitMs, fitSeeds));
  }
  return out;
}

/** 合成の記録（動作確認用）：お手本のプレイを記録の形にする */
export function syntheticRecords(seeds: readonly number[], play: (g: ReturnType<typeof createGame>, seed: number) => void, cfg: GameConfig, courseCfg: CourseConfig, encode: (g: ReturnType<typeof createGame>) => string): PlaytestRecord[] {
  return seeds.map((seed, k) => {
    const g = createGame({ seed, cfg: cloneConfig(cfg), makeCourse: courseOf(courseCfg) });
    play(g, seed);
    const s = g.summary();
    return {
      n: k + 1,
      date: '2026-12-10',
      ver: { rule: RULE_VERSION, data: Number(DATA_VERSION), course: COURSE_CONFIG_VERSION },
      category: 'normal',
      variant: null,
      seed,
      cfg,
      courseCfg,
      log: encode(g),
      result: { score: s.score, gates: s.gates, timeMs: s.timeMs, end: g.isOver() ? 'over' : 'quit' },
      session: { index: k + 1, sinceLastEndMs: k === 0 ? null : 5000, retry: k > 0 },
      device: { input: 'keyboard', frameMsMedian: null, viewport: [1280, 720] },
      survey: null,
    };
  });
}
