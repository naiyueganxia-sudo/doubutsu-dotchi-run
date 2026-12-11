import { OFFICIAL_COURSE_PRESET, officialConfig, type GameConfig } from '../src/core/config.ts';
import { analyzeGame, summarizePlays, type PlaySummary } from '../src/core/playtest.ts';
import { createGame, type CourseFactory } from '../src/core/replay.ts';
import { simCourse, type SimCourseId } from './course.ts';
import { PLAYERS, playOut, type PlayerModel } from './model.ts';
import { calibratedFit, loadPlaytests, officialRecords } from './playtestReport.ts';

/**
 * Phase 5 順5：設定の候補の比較（`node sim/sim.ts --report=candidates [--playtest=記録.json]`）。
 * 公式設定から1か所ずつ変えた候補を、仮定のモデル（ゆっくり・ふつう・上級）と、試遊に合わせた本人のモデルで比べる。
 * どれも案で、値を変えるのはユーザーが決めてから。
 */

interface Candidate {
  id: string;
  label: string;
  cfg: () => GameConfig;
  /** 序盤やさしめ（withEarlyEasy の levels。0 = なし） */
  early: number;
}

const r50 = (v: number) => Math.round(v / 50) * 50;

export const CANDIDATES: readonly Candidate[] = [
  { id: 'now', label: '今の公式設定', cfg: officialConfig, early: 0 },
  {
    id: 'barrier4',
    label: 'バリア 4/4',
    cfg: () => {
      const c = officialConfig();
      c.barrier = { initial: 4, max: 4 };
      return c;
    },
    early: 0,
  },
  { id: 'early2', label: '序盤やさしめ 2レベル（最初の20ゲート）', cfg: officialConfig, early: 2 },
  {
    id: 'reward8',
    label: '報酬を早く 8/4（今 10/5）',
    cfg: () => {
      const c = officialConfig();
      c.reward = { ...c.reward, initialRequired: 8, step: 4 };
      return c;
    },
    early: 0,
  },
  {
    id: 'slowStart',
    label: '最初をゆっくり 3000ms（今 2500）',
    cfg: () => {
      const c = officialConfig();
      c.tempo = { ...c.tempo, initialIntervalMs: r50(c.tempo.initialIntervalMs * 1.2) };
      return c;
    },
    early: 0,
  },
  {
    id: 'faster',
    label: '加速を強く 増分0.4（今 0.3）',
    cfg: () => {
      const c = officialConfig();
      c.speedMultStep = 0.4;
      return c;
    },
    early: 0,
  },
  {
    id: 'early2+reward8',
    label: '序盤やさしめ 2 ＋ 報酬 8/4',
    cfg: () => {
      const c = officialConfig();
      c.reward = { ...c.reward, initialRequired: 8, step: 4 };
      return c;
    },
    early: 2,
  },
];

const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
const sec = (ms: number) => {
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

function run(cfg: GameConfig, mc: CourseFactory, p: PlayerModel, seeds: readonly number[], limitMs: number): PlaySummary {
  return summarizePlays(
    seeds.map((seed) => {
      const g = createGame({ seed, cfg, makeCourse: mc });
      playOut(g, p, seed, limitMs);
      return analyzeGame(g);
    }),
  );
}

export function candidatesReport(seeds: readonly number[], limitMs: number, playtestFiles: readonly string[]): string[] {
  const out: string[] = [];
  const models: { p: PlayerModel; label: string }[] = PLAYERS.filter((p) => p.id !== 'reflex').map((p) => ({ p, label: p.label }));
  const notes: string[] = [];
  if (playtestFiles.length > 0) {
    const normal = officialRecords(loadPlaytests(playtestFiles).ok);
    if (normal.length > 0) {
      const { cal } = calibratedFit(normal, limitMs);
      models.push({ p: { ...cal.model, label: '本人' }, label: `本人（試遊 ${normal.length} 回に合わせた）` });
      notes.push(`- 本人＝試遊の記録 ${normal.length} 回に合わせたモデル（--report=playtest の「合わせ直し」と同じ）。${normal.length < 8 ? '**記録が少なく、とても不確か**' : ''}`);
    }
  }
  const course = OFFICIAL_COURSE_PRESET as SimCourseId;
  out.push(`## 設定の候補の比較（順5、${seeds.length} シード、コース ${course}）`);
  out.push('- 公式設定から1か所ずつ変えた案（最後だけ2つの組み合わせ）。**どれも案で、値を変えるのはユーザーが決めてから**');
  out.push('- ゆっくり・ふつう・上級は仮定のモデル（人の試遊では合わせていない）。時間は p10 / 中央 / p90、早期終了＝速度上昇2回未満で終了');
  out.push(...notes);
  out.push('');
  const head = ['候補', ...models.map((m) => m.label)];
  const rowsTime: string[][] = [];
  const rowsEarly: string[][] = [];
  const rowsGates: string[][] = [];
  for (const c of CANDIDATES) {
    const mc = simCourse(course, c.early);
    const cfg = c.cfg();
    const ss = models.map((m) => run(cfg, mc, m.p, seeds, limitMs));
    rowsTime.push([c.label, ...ss.map((s) => `${sec(s.timeMs.p10)} / ${sec(s.timeMs.p50)} / ${sec(s.timeMs.p90)}`)]);
    rowsEarly.push([c.label, ...ss.map((s) => `${pct(s.earlyEnd)}・報酬${s.rewardsMedian}`)]);
    rowsGates.push([c.label, ...ss.map((s) => `${s.gates.p50}（得点 ${s.score.p50}）`)]);
  }
  out.push('### プレイ時間（停止込み）p10 / 中央 / p90');
  out.push(table(head, rowsTime));
  out.push('');
  out.push('### 早期終了・報酬の回数（中央）');
  out.push(table(head, rowsEarly));
  out.push('');
  out.push('### 通過ゲート（中央）と得点（中央）');
  out.push(table(head, rowsGates));
  out.push('');
  return out;
}
