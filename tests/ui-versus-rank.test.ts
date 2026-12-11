import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { PlayerView } from '../src/core/versus.ts';
import { makeSpec, prepareRun } from '../src/app/run.ts';
import { defaultSettings, normalizeSettings } from '../src/app/settings.ts';
import { buildVersus, leadGatesLeft, rankLabel, ranksFinal, versusRuleConfig } from '../src/app/versusPlay.ts';

/**
 * 対戦の順位の見せ方（ユーザー決定 Q-39 の続き 2026-12-08）：
 * - 順位は通過ゲート数 → スコア（VERSUS_RULE_VERSION 2）。脱落した時点の順位は見込み（まだ走っている人しだい）なので「N位以内」と出す
 * - 最後の1人は前の人を越えるまで走る（survivor 'lead'）：そのあいだ「1位まで あとNゲート」（仮）
 * - 開発者画面の CPU 対戦で rankTie・survivor を切り替えられる
 */

function pv(id: number, state: PlayerView['state'], gates: number, rank: number | null = null): PlayerView {
  return { id, kind: 'cpu', name: null, level: 'normal', animal: null, bot: 'cpu', state, D: gates, gates, barrier: 0, score: 0, combo: 0, stopUntil: null, rank, endedAt: null };
}

describe('順位の文字', () => {
  it('確定前は「N位以内」、確定したら「N位」', () => {
    expect(rankLabel(3, false)).toBe('3位以内');
    expect(rankLabel(3, true)).toBe('3位');
  });

  it('確定：対戦が終わり、遅らせた観戦も追いついたとき。遅らせた観戦の途中（lagging）は確定前', () => {
    expect(ranksFinal({ isOver: () => false })).toBe(false);
    expect(ranksFinal({ isOver: () => true })).toBe(true);
    expect(ranksFinal({ isOver: () => true, lagging: true })).toBe(false);
    expect(ranksFinal({ isOver: () => true, lagging: false })).toBe(true);
  });
});

describe('最後の1人（前の人を越えるまで走る）', () => {
  it('走っている人が1人・脱落した人がいるときだけ、脱落した人の最多ゲート＋1 まであと何ゲートか', () => {
    expect(leadGatesLeft([pv(0, 'run', 5), pv(1, 'out', 9, 2), pv(2, 'out', 4, 3)])).toEqual({ id: 0, left: 5 });
    expect(leadGatesLeft([pv(0, 'stop', 9), pv(1, 'out', 9, 2)])).toEqual({ id: 0, left: 1 });
    // もう越えている・2人以上走っている・勝ちが決まった・誰も脱落していない → 出さない
    expect(leadGatesLeft([pv(0, 'run', 10), pv(1, 'out', 9, 2)])).toBeNull();
    expect(leadGatesLeft([pv(0, 'run', 3), pv(1, 'run', 4), pv(2, 'out', 9, 3)])).toBeNull();
    expect(leadGatesLeft([pv(0, 'won', 10, 1), pv(1, 'out', 9, 2)])).toBeNull();
    expect(leadGatesLeft([pv(0, 'run', 3)])).toBeNull();
  });

  it('CPU 対戦（survivor lead）：脱落の見込みの順位は、終わったときの順位と同じか上。最後の1人が走るあいだ leadGatesLeft が出る', () => {
    // 最後の1人が走る場面はシードしだい（VERSUS_RULE_VERSION 4・CPU の正誤は予定の難易度。シード1〜40 では 20・21・32・38）。
    // 場面が出るまでシードを進める（出たらそのシードで終わり。版が変わって場面のシードが動いても、40までに出ればよい）
    let sawLead = false;
    let checked = 0;
    for (let seed = 1; seed <= 40 && !sawLead; seed++) {
      const spec = makeSpec(defaultSettings());
      spec.seed = seed;
      const prep = prepareRun(spec);
      if (!prep.ok) throw new Error('prepare');
      const v = buildVersus(spec, prep.course, 4, null, [], versusRuleConfig({ rankTie: null, survivor: 'lead' }));
      expect(v.vcfg.survivor).toBe('lead');
      const prov = new Map<number, number>();
      for (let t = 0; !v.isOver() && t < 40 * 60_000; t += 250) {
        v.advanceTo(t);
        for (const e of v.drainEvents()) if (e.type === 'out') prov.set(e.player, e.rank);
        if (!v.isOver() && leadGatesLeft(v.view()) !== null) sawLead = true;
      }
      expect(v.isOver()).toBe(true);
      for (const st of v.standings()) {
        const p = prov.get(st.id);
        if (p === undefined) continue;
        expect(st.rank).toBeLessThanOrEqual(p);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(0);
    expect(sawLead).toBe(true);
  });
});

describe('開発者画面の順位のルール（rankTie・survivor）', () => {
  it('設定：既定は null（コアの既定）。正しくない値は null にもどす', () => {
    expect(defaultSettings().versusRule).toEqual({ rankTie: null, survivor: null, cpuStyle: null, cpu: {} });
    expect(normalizeSettings({ versusRule: { rankTie: 'time', survivor: 'wins' } }).versusRule).toEqual({ rankTie: 'time', survivor: 'wins', cpuStyle: null, cpu: {} });
    expect(normalizeSettings({ versusRule: { rankTie: 'x', survivor: 3 } }).versusRule).toEqual({ rankTie: null, survivor: null, cpuStyle: null, cpu: {} });
  });

  it('CPU 対戦に当てる：null はコアの既定、値があればそれ', () => {
    expect(versusRuleConfig({ rankTie: 'time', survivor: 'wins' })).toMatchObject({ rankTie: 'time', survivor: 'wins' });
    const d = versusRuleConfig({ rankTie: null, survivor: null });
    expect(d.survivor).toBe('lead');
    expect(d.rankTie).toBe('same');
  });

  it('画面：開発者画面に切り替え、CPU 対戦は settings.versusRule で作る', () => {
    const dev = readFileSync(new URL('../src/ui/dev.ts', import.meta.url), 'utf8');
    const app = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');
    expect(dev).toContain("ruleChips('rankTie', 'ゲート数もスコアも同じ人', RANK_TIES)");
    expect(dev).toContain("ruleChips('survivor', '最後の1人', SURVIVORS)");
    expect(app).toContain('buildVersus(spec, prep.course, versusPlayers, wish, ghosts, versusRuleConfig(this.settings.versusRule))');
  });

  it('通信の対戦にも渡す（部屋ごと。docs/online-design.md 16.9）：OnlineClient の dev に、null でないものだけ足す。開発時・?dev=1 のときだけ', () => {
    const dev = readFileSync(new URL('../src/ui/dev.ts', import.meta.url), 'utf8');
    const app = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');
    expect(app).toContain('new OnlineClient({ base: this.onlineBase, dev: this.onlineClientDev(), human });');
    const f = app.slice(app.indexOf('private onlineClientDev'), app.indexOf('private botReveal'));
    expect(f).toContain("const dev = import.meta.env.DEV || new URLSearchParams(location.search).get('dev') === '1';");
    expect(f).toContain('if (vr.rankTie !== null) out.rankTie = vr.rankTie;');
    expect(f).toContain('if (vr.survivor !== null) out.survivor = vr.survivor;');
    // 説明は「効かない」でなく、通信先にも渡すことを書く。オンラインの欄に同じ切り替えを二重に置かない
    expect(dev).not.toContain('ここは効かない');
    expect(dev).toContain('ランクマッチ・プライベートルームにも渡す');
    expect(dev).not.toMatch(/chips\('rankTie'/);
  });
});

describe('画面のつなぎ（N位以内）', () => {
  const app = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');
  const ui = readFileSync(new URL('../src/ui/versus.ts', import.meta.url), 'utf8');

  it('脱落のお知らせは「N位以内 ・ 観戦できます」', () => {
    expect(app).toContain('const rankText = rank !== null ? rankLabel(rank, false) : null;');
    expect(app).toContain("r.fx.banner('だつらく…', rankText !== null ? `${rankText} ・ 観戦できます` : '観戦できます', '#ffffff', 1400);");
    expect(app).not.toMatch(/`\$\{rank\}位 ・ 観戦できます`/);
  });

  it('相手の帯・観戦のバー・結果は ranksFinal で確定前と確定後を分ける', () => {
    expect(app).toContain('this.rivals.update(view, vt, g.cfg.barrier.max, this.spect, ranksFinal(vs.v));');
    expect(app).toContain('rankLabel(rk, ranksFinal(vs.v))');
    expect(app).toContain("final: ranksFinal(vs.v) };");
    expect(ui).toContain("if (p.state === 'out') return p.rank !== null ? rankLabel(p.rank, final) : '';");
    expect(ui).toContain("s && s.state === 'out' && p.final === false ? h('small', {}, '以内') : null");
    expect(ui).toContain('`（あなたは ${myRank}）`');
  });

  it('最後の1人：帯の「のこり」の代わりに「1位まで あとN」、自分なら1回だけお知らせ', () => {
    expect(ui).toContain('const lead = final ? null : leadGatesLeft(view);');
    expect(ui).toContain('lead ? `1位まで あと${lead.left}` : `のこり ${alive}/${n}`');
    expect(app).toContain("this.hud.toast('のこり あなただけ！', `前の人を越えたら1位（あと${lead.left}ゲート）`, '#ffe45c');");
    expect(app.match(/this\.leadShown = false;/g)).toHaveLength(2);
  });

  it('注意書きは新しい順位の決め方（最後まで残った人が上、の言い方は使わない）', () => {
    expect(ui).toContain("export const RANK_NOTE = '順位は、進んだゲートの多い人が上（同じならスコア）。脱落したときは「N位以内」（まだ走っている人しだいで決まる）';");
    expect(app).not.toContain('最後まで残った人が上');
    expect(ui).not.toContain('最後まで残った人が上');
  });
});
