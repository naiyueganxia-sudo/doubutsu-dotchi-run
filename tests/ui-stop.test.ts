import { describe, expect, it } from 'vitest';
import { ALL_PARAMS, normalizeConfig } from '../src/app/params.ts';
import { PlaySession } from '../src/app/play.ts';
import { courseFactory, makeRecord, makeSpec, normalBestKey, prepareRun } from '../src/app/run.ts';
import { defaultSettings, normalizeSettings } from '../src/app/settings.ts';
import { RULE_VERSION, defaultConfig, type Lane } from '../src/core/config.ts';
import type { GameEvent } from '../src/core/game.ts';
import { decodeLog, replay } from '../src/core/replay.ts';

/** ミス後の停止（RULE_VERSION 2）の画面側：一時停止（ポーズ）と重なっても時刻がずれない・停止中の入力・記録の版 */

type Stop = { index: number; start: number; end: number };

/** 何も押さずに走らせ、最初の停止の途中で pauseRealMs だけ一時停止する（0 なら止めない）。停止の記録と入力を返す */
function runWithStop(pauseRealMs: number, pressDuringStop: Lane | null) {
  const spec = makeSpec(defaultSettings(), 31);
  const prep = prepareRun(spec);
  if (!prep.ok) throw new Error(prep.title);
  const ps = new PlaySession(prep.game, spec.maxFrameMs);
  let real = 1000;
  ps.begin(real);
  const starts: GameEvent[] = [];
  const ends: GameEvent[] = [];
  let paused = false;
  let pressed = false;
  for (let k = 0; k < 4000 && !prep.game.isOver(); k++) {
    real += 16;
    const evs = ps.frame(real);
    for (const e of evs) {
      if (e.type === 'stopStart') starts.push(e);
      if (e.type === 'stopEnd') ends.push(e);
    }
    const st = prep.game.stopAt(prep.game.now);
    // 最初の停止の真ん中あたりで一時停止 → 実時間 pauseRealMs 後に再開
    if (st && starts.length === 1 && !paused && prep.game.now - st.start > 1400) {
      paused = true;
      if (pauseRealMs > 0) {
        ps.pause(real, 'manual');
        real += pauseRealMs;
        ps.resume(real);
      }
    }
    if (st && starts.length === 1 && pressDuringStop !== null && !pressed && prep.game.now - st.start > 500) {
      pressed = true;
      ps.press(pressDuringStop, real);
    }
  }
  return { spec, prep, ps, starts, ends, stops: prep.game.stops as Stop[] };
}

describe('ミス後の停止（画面側）', () => {
  it('停止の途中で一時停止しても、停止はゲーム時刻のまま（再開時刻・以降のゲート時刻がずれない）', () => {
    const a = runWithStop(0, null);
    const b = runWithStop(10_000, null);
    expect(a.stops.length).toBeGreaterThan(0);
    expect(a.stops[0].end - a.stops[0].start).toBe(3000);
    expect(b.stops).toEqual(a.stops);
    expect(b.prep.game.summary().score).toBe(a.prep.game.summary().score);
    expect(b.prep.game.stats).toEqual(a.prep.game.stats);
    const n = a.prep.game.stats.length;
    expect(n).toBeGreaterThan(3);
    for (let i = 0; i < n; i++) expect(b.prep.game.gateTime(i)).toBe(a.prep.game.gateTime(i));
    // stopStart の until と stopEnd の時刻が一致
    expect(b.ends[0]).toMatchObject({ type: 'stopEnd', t: (b.starts[0] as { until: number }).until });
    expect(b.ps.pauses).toHaveLength(1);
    expect(b.ps.pauses[0].ms).toBe(10_000);
  });

  it('停止中の左右移動は受け付けて記録され、記録から同じに再生できる', () => {
    const r = runWithStop(0, 1);
    const first = r.stops[0];
    const inp = r.prep.game.inputs.find((p) => p.t >= first.start && p.t < first.end);
    expect(inp).toBeDefined();
    const rec = makeRecord(r.spec, r.prep.game, r.prep.course, { endReason: 'barrier', pauses: r.ps.pauses, presses: r.ps.presses, day: '2026-11-29' });
    const json = JSON.parse(JSON.stringify(rec)) as typeof rec;
    expect(json.cfg.recovery.pauseMs).toBe(3000);
    const rp = replay({ seed: json.seed, cfg: json.cfg, makeCourse: courseFactory(json.courseCfg), dataVersion: json.dataVersion }, decodeLog(json.log!)!);
    expect(rp.game.stops).toEqual(r.stops);
    expect(rp.game.stats).toEqual(json.stats);
  });

  it('開発者画面に「ミス後の停止」の欄（0〜10000ms・500刻み）。0 で停止なし', () => {
    const p = ALL_PARAMS.find((x) => x.path === 'recovery.pauseMs');
    expect(p).toMatchObject({ kind: 'int', min: 0, max: 10000, step: 500, unit: 'ms' });
    const s = defaultSettings();
    s.dev.enabled = true;
    s.dev.cfg.recovery.pauseMs = 0;
    const prep = prepareRun(makeSpec(s, 31));
    if (!prep.ok) throw new Error(prep.title);
    prep.game.advanceTo(60_000);
    expect(prep.game.stops).toHaveLength(0);
  });
});

describe('前のルール版の保存データ', () => {
  it('自己ベストのキーにルール版が入るので、前の版（1〜今の版−1）の記録とは自動的に分かれる（消さずに残る）。版の数字は固定しない（版3＝得点を予定の難易度で数える、2026-12-08）', () => {
    expect(RULE_VERSION).toBeGreaterThanOrEqual(2);
    const k = normalBestKey('standard', 'mix');
    expect(k.startsWith(`r${RULE_VERSION}-`)).toBe(true);
    const s = defaultSettings();
    s.dev.enabled = true;
    const devKey = makeSpec(s).bestKey;
    expect(devKey.startsWith(`r${RULE_VERSION}-`)).toBe(true);
    for (let v = 1; v < RULE_VERSION; v++) {
      const old = k.replace(new RegExp(`^r${RULE_VERSION}-`), `r${v}-`);
      expect(old).not.toBe(k);
      expect([k, devKey]).not.toContain(old);
    }
  });

  it('版1のときに保存した開発者設定（recovery なし）は、読み込むと停止 3000ms（既定）になる', () => {
    const old = JSON.parse(JSON.stringify(defaultConfig('standard'))) as Record<string, unknown>;
    delete old.recovery;
    expect(normalizeConfig(old).recovery).toEqual({ pauseMs: 3000 });
    expect(normalizeSettings({ dev: { cfg: old } }).dev.cfg.recovery.pauseMs).toBe(3000);
  });
});
