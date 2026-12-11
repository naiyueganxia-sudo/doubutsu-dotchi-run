import { animalName } from '../render/animals.ts';
import { ACCURACY_PLACES, BUTTON_SIZES, INPUT_MODES, type Records, type Settings } from '../app/settings.ts';
import { OFFICIAL_BEST_KEY, devChangedCount } from '../app/run.ts';
import { h } from './dom.ts';
import { animalCard, animalPicker } from './animal.ts';

export interface TitleProps {
  settings: Settings;
  records: Records;
  error: { title: string; messages: string[] } | null;
  onChange(): void;
  onStart(): void;
  onDev(): void;
  /** ランキング画面を開く */
  onRanking(): void;
  /** プライベートルーム（知ってる人で対戦）の入口。通信先（VITE_ONLINE_API）がなければ null で、ボタンを出さない */
  onOnline: (() => void) | null;
  /** ランクマッチ（見知らぬ人と対戦）の入口。null ならボタンを出さない */
  onRank: (() => void) | null;
  onClearRecords(): void;
  /** 開発者画面への入口を出すか（Q-30：開発中はいつも、公開用のビルドでは ?dev=1 で開いたときだけ。src/app/devEntry.ts） */
  showDev: boolean;
}

/**
 * タイトル画面。一般のプレイヤーが遊ぶ設定は1つだけ（ユーザー決定 2026-12-01「一つの設定のみにしてランキング」）なので、
 * テンポ・コース・試遊パターン・問題の間隔は選ばせない（比較・調整は開発者画面）。
 * 残すのは遊び方に関係ないもの：動物（見た目だけ）・操作方法・音・演出軽減・正解率の表示・自己ベスト・スタート。ランキングの入口の場所も空けておく。
 * CPU 対戦は出さない（ユーザー決定 2026-12-01「CPUモードはなくていい・人数合わせの bot の役割」）。確認用に開発者画面から起動できる。
 * 入口は3つ：通常（ひとりで）・ランクマッチ（見知らぬ人と対戦）・プライベートルーム（知ってる人で対戦。通信先があるときだけ）
 */
export function renderTitle(root: HTMLElement, p: TitleProps): void {
  const s = p.settings;
  const dev = s.dev.enabled;
  const set = (f: () => void) => () => {
    f();
    p.onChange();
  };

  const inputChips = h(
    'div',
    { class: 'chips' },
    ...INPUT_MODES.map((m) =>
      h('button', { type: 'button', class: `chip${s.inputMode === m.id ? ' on' : ''}`, title: m.note, onclick: set(() => (s.inputMode = m.id)) }, m.label, h('small', {}, m.note)),
    ),
  );
  const toggles = h(
    'div',
    { class: 'toggles' },
    h('button', { type: 'button', class: `chip${s.sound ? ' on' : ''}`, onclick: set(() => (s.sound = !s.sound)) }, `音：${s.sound ? 'ON' : 'OFF'}`),
    h('button', { type: 'button', class: `chip${s.reducedFx ? ' on' : ''}`, onclick: set(() => (s.reducedFx = !s.reducedFx)) }, `演出軽減：${s.reducedFx ? 'ON' : 'OFF'}`),
  );

  // 音量（効果音と BGM は別のつまみ。ユーザー決定 2026-12-10）。「音：OFF」のときは出さない
  const vol = (id: string, label: string, get: () => number, put: (v: number) => void) => {
    const num = h('span', { class: 'vol-num' }, `${Math.round(get() * 100)}%`);
    const input = h('input', { type: 'range', id, min: 0, max: 100, step: 5, value: String(Math.round(get() * 100)), 'aria-label': `${label}の音量` }) as HTMLInputElement;
    input.addEventListener('input', () => (num.textContent = `${input.value}%`));
    input.addEventListener('change', () => {
      put(Math.round(Number(input.value)) / 100);
      p.onChange();
    });
    return h('div', { class: 'vol-row' }, h('label', { for: id }, label), input, num);
  };
  const volumes = s.sound
    ? h(
        'div',
        { class: 'volumes', id: 'volumes' },
        vol('f-sfx-volume', '効果音', () => s.sfxVolume, (v) => (s.sfxVolume = v)),
        vol('f-bgm-volume-title', 'BGM', () => s.bgmVolume, (v) => (s.bgmVolume = v)),
      )
    : null;
  // 操作のオプション（ユーザー決定 2026-12-10：まずはボタンの大きさと振動だけ）
  const opts = h(
    'div',
    { class: 'toggles', id: 'input-opts' },
    s.inputMode === 'buttons'
      ? h(
          'button',
          {
            type: 'button',
            class: `chip${s.buttonSize === 'large' ? ' on' : ''}`,
            id: 'btn-size',
            onclick: set(() => (s.buttonSize = s.buttonSize === 'large' ? 'normal' : 'large')),
          },
          `ボタン：${BUTTON_SIZES.find((b) => b.id === s.buttonSize)?.label ?? ''}`,
        )
      : null,
    h('button', { type: 'button', class: `chip${s.vibrate ? ' on' : ''}`, id: 'btn-vibrate', onclick: set(() => (s.vibrate = !s.vibrate)) }, `振動：${s.vibrate ? 'ON' : 'OFF'}`, h('small', {}, 'ミスしたとき（Android など）')),
  );

  const accChips = h(
    'div',
    { class: 'toggles' },
    ...ACCURACY_PLACES.map((pl) =>
      h(
        'button',
        { type: 'button', class: `chip${s.accuracy[pl.id] ? ' on' : ''}`, onclick: set(() => (s.accuracy[pl.id] = !s.accuracy[pl.id])) },
        pl.label,
        h('small', {}, s.accuracy[pl.id] ? 'ON' : 'OFF'),
      ),
    ),
  );
  const clearBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn ghost small',
      onclick: () => {
        if (globalThis.confirm?.('自己ベストと正解率の記録をすべて消します。元に戻せません。よろしいですか？')) p.onClearRecords();
      },
    },
    '記録をすべて消す',
  );

  const best = p.records.best[OFFICIAL_BEST_KEY] ?? 0;
  const art = animalCard(s.animal === 'omakase' ? null : s.animal, 120, 104, 'title-art');

  root.replaceChildren(
    h(
      'div',
      { class: 'panel' },
      // ゲーム名（ユーザー決定 2026-12-11）。狭い画面では「どうぶつ／どっち？どっち？ラン」で改行する（それぞれ途中では折らない）
      h('h1', { class: 'game-title' }, h('span', {}, 'どうぶつ'), h('span', {}, 'どっち？どっち？ラン')),
      h('p', { class: 'title-sub' }, 'とびらを えらんで かけぬけろ！'),
      art,
      dev
        ? h(
            'div',
            { class: 'dev-on' },
            `開発者設定 ON（変更 ${devChangedCount(s.dev.cfg)} 項目・${s.dev.seedFixed ? `シード固定 ${s.dev.seed}` : 'シードはランダム'}）`,
            h('br'),
            '記録は通常の自己ベストと別に残します',
          )
        : null,
      h('h3', {}, `どうぶつ：${s.animal === 'omakase' ? 'おまかせ（毎回ランダム）' : animalName(s.animal)}`),
      animalPicker(s, () => p.onChange()),
      h('p', { class: 'note' }, '見た目だけで、性能・問題は変わりません'),
      h('h3', {}, '操作（スマホ）'),
      inputChips,
      opts,
      h('p', { class: 'note' }, 'PC：← → キー または A / D ・ Space / Esc で一時停止'),
      toggles,
      volumes,
      h('h3', {}, '正解率の表示'),
      accChips,
      h('p', { class: 'note' }, 'この端末のあなたの通常プレイの記録から、問題と選択肢の組み合わせごとに出します（対戦・開発者設定のプレイは数えません）。5回未満は「集計中」'),
      dev ? null : h('p', { class: 'best-line' }, '自己ベスト ', h('b', {}, best)),
      // ランキングの入口（みんなのランキングは一般向けの1つの設定のプレイだけ。通信先がないときは「この端末」だけ）
      h('div', { class: 'ranking-slot', id: 'ranking-slot' }, h('button', { type: 'button', class: 'btn small', id: 'btn-ranking', onclick: () => p.onRanking() }, 'ランキング')),
      p.error
        ? h('div', { class: 'err-box', role: 'alert' }, h('b', {}, p.error.title), h('ul', {}, ...p.error.messages.map((m) => h('li', {}, m))))
        : null,
      // 3つのモード（ユーザー決定 2026-12-01「通常・ランクマッチ（見知らぬ人と対戦）・プライベートルーム（知ってる人で対戦）」）。
      // CPU 対戦はここには出さない（開発者画面だけ）
      h(
        'div',
        { class: 'mode-list', id: 'mode-list' },
        h('button', { type: 'button', class: 'btn primary mode-btn', id: 'btn-start', onclick: () => p.onStart() }, h('b', {}, '通常'), h('small', {}, 'ひとりで走る（自己ベスト・ランキング）')),
        p.onRank ? h('button', { type: 'button', class: 'btn mode-btn', id: 'btn-rank', onclick: () => p.onRank!() }, h('b', {}, 'ランクマッチ'), h('small', {}, '見知らぬ人と対戦（8人）')) : null,
        p.onOnline ? h('button', { type: 'button', class: 'btn mode-btn', id: 'btn-online', onclick: () => p.onOnline!() }, h('b', {}, 'プライベートルーム'), h('small', {}, '知ってる人で対戦（合言葉）')) : null,
      ),
      p.showDev ? h('button', { type: 'button', class: 'btn ghost small', id: 'btn-dev', onclick: () => p.onDev() }, '開発者画面') : null,
      clearBtn,
    ),
  );
}
