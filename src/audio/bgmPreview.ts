import { createAudioContext, createBgm, type Bgm, type BgmOptions } from './bgm.ts';

/**
 * BGM の試聴用（開発時だけ。ゲーム本体からは使わない）。
 * `npm run dev` で開いたページのコンソールで：
 *   const m = await import('/src/audio/bgmPreview.ts'); m.bgmPreview();
 * 右下に小さな操作パネルが出る（開始・一時停止・ミス停止・ゲームオーバー・速さ・音量）。
 * 戻り値の bgm をコンソールから直接操作してもよい。
 */
export function bgmPreview(opts: BgmOptions = {}): { bgm: Bgm; close: () => void } | null {
  const ctx = createAudioContext();
  if (!ctx) return null;
  void ctx.resume();
  const bgm = createBgm(ctx, opts);

  const panel = document.createElement('div');
  panel.style.cssText =
    'position:fixed;right:8px;bottom:8px;z-index:99999;background:rgba(30,25,50,.92);color:#fff;font:12px sans-serif;padding:8px;border-radius:8px;display:flex;flex-direction:column;gap:4px;min-width:220px';
  const info = document.createElement('div');
  const row = (): HTMLDivElement => {
    const d = document.createElement('div');
    d.style.cssText = 'display:flex;gap:4px;flex-wrap:wrap;align-items:center';
    panel.append(d);
    return d;
  };
  const btn = (parent: HTMLElement, label: string, fn: () => void): void => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.onclick = () => {
      void ctx.resume();
      fn();
    };
    parent.append(b);
  };
  const slider = (parent: HTMLElement, label: string, min: number, max: number, step: number, value: number, fn: (v: number) => void): void => {
    const l = document.createElement('label');
    l.textContent = label;
    const s = document.createElement('input');
    s.type = 'range';
    s.min = String(min);
    s.max = String(max);
    s.step = String(step);
    s.value = String(value);
    s.oninput = () => fn(Number(s.value));
    l.append(s);
    parent.append(l);
  };

  panel.append(info);
  const r1 = row();
  btn(r1, 'タイトル', () => bgm.start('title'));
  btn(r1, 'プレイ', () => bgm.start('play'));
  btn(r1, '一時停止', () => bgm.pause());
  btn(r1, '再開', () => bgm.resume());
  const r2 = row();
  btn(r2, 'ミス停止3秒', () => {
    bgm.duck(true);
    setTimeout(() => bgm.duck(false), 3000);
  });
  btn(r2, 'ゲームオーバー', () => bgm.stop(1500));
  let auto: ReturnType<typeof setInterval> | null = null;
  btn(r2, '自動で加速', () => {
    if (auto) {
      clearInterval(auto);
      auto = null;
      return;
    }
    let sp = 1;
    bgm.setSpeed(sp);
    auto = setInterval(() => {
      sp = Math.min(5, sp + 0.25);
      bgm.setSpeed(sp);
    }, 6000);
  });
  const r3 = row();
  slider(r3, '速さ ', 1, 5, 0.05, 1, (v) => bgm.setSpeed(v));
  const r4 = row();
  slider(r4, '音量 ', 0, 1, 0.01, bgm.config.volume, (v) => bgm.setVolume(v));
  let muted = false;
  btn(r4, 'ミュート', () => bgm.setMuted((muted = !muted)));
  const r5 = row();
  btn(r5, '閉じる', () => close());
  document.body.append(panel);

  const tick = setInterval(() => {
    const s = bgm.status();
    info.textContent = `${s.state}・${s.mode}・小節${s.bar}・${s.bpm.toFixed(0)}→${s.targetBpm.toFixed(0)}bpm・強さ${s.intensity.toFixed(2)}${s.ducked ? '・duck' : ''}`;
  }, 100);

  const close = (): void => {
    clearInterval(tick);
    if (auto) clearInterval(auto);
    bgm.stop(0);
    panel.remove();
    void ctx.close();
  };
  return { bgm, close };
}
