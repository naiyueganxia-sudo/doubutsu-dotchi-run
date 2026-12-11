import type { Game } from '../core/game.ts';
import { byId } from './dom.ts';

/** HUD：スコア・レベル・バリア・報酬ゲージ（値が変わったときだけ書き換える） */
export class Hud {
  private readonly root = byId('hud');
  private readonly score = byId('hud-score');
  private readonly level = byId('hud-level');
  private readonly speed = byId('hud-speed');
  private readonly barrier = byId('hud-barrier');
  private readonly icon = byId('hud-reward-icon');
  private readonly fill = byId('hud-gauge-fill');
  private readonly gtext = byId('hud-gauge-text');
  private readonly dev = byId('hud-dev');
  private readonly gain = byId('hud-gain');
  private readonly comboEl = byId('hud-combo');
  private readonly toastEl = byId('hud-toast');
  private readonly levelBox = this.level.parentElement as HTMLElement;
  private last = '';
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  show(on: boolean, dev = false): void {
    this.root.hidden = !on;
    this.dev.hidden = !dev;
    this.last = '';
    this.combo(0);
    this.toastEl.classList.remove('show');
    this.gain.textContent = '';
  }

  /** CSS のアニメーションをやり直す */
  private replay(el: HTMLElement, cls: string): void {
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  }

  /**
   * 得点の加算：スコアの右に小さく「+120」を出して、すっと消える（0.6秒）。
   * 以前は通った扉の上に大きく出していたが、問題を読む場所に近いので HUD に移した（2026-11-30 ユーザー「気が散る」）
   */
  addPoints(points: number): void {
    if (points <= 0) return;
    this.gain.textContent = `+${points}`;
    this.replay(this.gain, 'show');
  }

  /** コンボ：3 以上でスコアの右に「12 COMBO」。増えるたびに小さくはねる。ミスで消える */
  combo(n: number): void {
    if (n < 3) {
      this.comboEl.hidden = true;
      return;
    }
    this.comboEl.hidden = false;
    this.comboEl.textContent = `${n} COMBO`;
    this.comboEl.classList.toggle('hot', n >= 10);
    this.replay(this.comboEl, 'bump');
  }

  /**
   * レベルアップなどの短いお知らせ：HUD のすぐ下に小さな帯で 1.1 秒。レベルの数字も光ってはねる。
   * 以前は画面の中ほどに大きな帯を出していたが、問題・選択肢を読む場所なので外した
   */
  toast(text: string, sub: string, color: string, ms = 1100): void {
    this.toastEl.replaceChildren();
    const main = document.createElement('b');
    main.textContent = text;
    main.style.color = color;
    this.toastEl.append(main);
    if (sub) {
      const small = document.createElement('small');
      small.textContent = sub;
      this.toastEl.append(small);
    }
    this.toastEl.style.setProperty('--toast-ms', `${ms}ms`);
    this.replay(this.toastEl, 'show');
    this.replay(this.levelBox, 'lvup');
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.toastEl.classList.remove('show'), ms);
  }

  update(g: Game): void {
    const lv = g.level;
    const st = g.tempo.stateForGate(g.status === 'over' ? Math.max(0, g.nextGate - 1) : g.nextGate);
    const speedX = g.cfg.tempo.initialIntervalMs / st.intervalMs;
    const full = g.barrier >= g.cfg.barrier.max;
    const key = `${g.score}|${lv}|${g.barrier}|${g.gauge.count}|${g.gauge.required}|${full}|${st.intervalMs}`;
    if (key === this.last) return;
    const prevScore = this.score.textContent;
    const prevBarrier = this.barrier.dataset.v;
    this.last = key;

    this.score.textContent = String(g.score);
    if (prevScore !== String(g.score) && g.score > 0) {
      this.score.classList.remove('pop');
      void this.score.offsetWidth;
      this.score.classList.add('pop');
    }
    this.level.textContent = String(lv + 1);
    this.speed.textContent = `速さ ×${speedX.toFixed(1)}${st.intervalMs <= g.cfg.tempo.minIntervalMs ? ' MAX' : ''}`;

    const max = g.cfg.barrier.max;
    this.barrier.innerHTML = '';
    for (let i = 0; i < max; i++) {
      const s = document.createElement('span');
      s.textContent = '🛡';
      if (i >= g.barrier) s.className = 'off';
      this.barrier.append(s);
    }
    if (prevBarrier !== undefined && Number(prevBarrier) > g.barrier) {
      this.barrier.classList.remove('hit');
      void this.barrier.offsetWidth;
      this.barrier.classList.add('hit');
    }
    this.barrier.dataset.v = String(g.barrier);

    const req = g.gauge.required;
    this.icon.textContent = full ? '★' : '♥';
    this.icon.title = full ? '次の報酬：ボーナス点' : '次の報酬：バリア回復';
    this.fill.style.width = `${Math.min(100, (g.gauge.count / Math.max(1, req)) * 100)}%`;
    this.fill.classList.toggle('bonus', full);
    this.gtext.textContent = `${g.gauge.count}/${req}`;
  }
}
