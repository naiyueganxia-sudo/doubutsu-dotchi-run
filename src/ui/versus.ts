import type { PlayerView, Standing } from '../core/versus.ts';
import type { AnimalId } from '../render/animals.ts';
import { isGhost, leadGatesLeft, playerName, playerSub, rankLabel } from '../app/versusPlay.ts';
import { animalCard } from './animal.ts';
import { h } from './dom.ts';

/**
 * CPU 対戦の画面の部品。
 * - 相手の帯（RivalStrip）：HUD のすぐ下（HUD の中）に、相手ごとに動物・バリア・状態（走っている／止まっている／脱落）・順位・進んだゲート数。
 *   **どちらのレーンを選んでいるかは出さない**（指示書）。HUD の中に置くので、問題を読む場所は今までどおり空く（R-08。遠近の上端は HUD の下端で決まる）
 * - 観戦のバー（SpectateBar）：自分が脱落した後、画面の下に「観戦中：○○」・見る相手の切り替え・結果へ
 * - 対戦の結果画面（renderVersusResult）。CPU 対戦（開発者画面）とプライベートルームで共用
 * ゴースト（ランキングの記録から作った bot）は、顔を少し透かして点線の枠・元の順位の小さな札で、普通の CPU と見分けられるようにする。
 * ただし対戦中の見せ方は未確定で設定（settings.ghostLook）で切り替える。暫定の既定は「人と同じ」（印なし）で、結果画面でゴースト・CPU と明示する
 */

/** ゴーストの元の順位（表示名「ランキング3位」から）。ゴーストでなければ null */
const ghostRank = (p: Pick<PlayerView, 'bot' | 'name'>): string | null => (isGhost(p) ? ((p.name ?? '').match(/\d+/)?.[0] ?? '?') : null);

/** 対戦の順位の説明（結果画面の注意書き。VERSUS_RULE_VERSION 2：通過ゲート数 → スコア。脱落した時点の順位は見込みなので「N位以内」） */
export const RANK_NOTE = '順位は、進んだゲートの多い人が上（同じならスコア）。脱落したときは「N位以内」（まだ走っている人しだいで決まる）';

/** 相手の帯の札。final=false（対戦中）の脱落は見込みの順位なので「N位以内」 */
const stateText = (p: PlayerView, t: number, final: boolean): string => {
  if (p.state === 'won') return '1位';
  if (p.state === 'out') return p.rank !== null ? rankLabel(p.rank, final) : '';
  if (p.state === 'stop' && p.stopUntil !== null) return `止 ${Math.max(1, Math.ceil((p.stopUntil - t) / 1000))}`;
  return '';
};

export class RivalStrip {
  readonly el: HTMLElement;
  private readonly alive: HTMLElement;
  private readonly list: HTMLElement;
  private cards = new Map<number, { root: HTMLElement; barrier: HTMLElement; badge: HTMLElement; gates: HTMLElement }>();
  private last = '';

  constructor(el: HTMLElement) {
    this.el = el;
    this.alive = h('span', { class: 'rv-alive' });
    this.list = h('div', { class: 'rv-list' });
    el.replaceChildren(this.alive, this.list);
  }

  /**
   * 対戦の始めに相手の顔ぶれで作り直す（自分 me は出さない）。
   * reveal=false（settings.ghostLook が「人と同じ」）なら、ゴースト・CPU の印（点線の枠・順位の札・説明）を出さず人と同じ見た目にする
   */
  reset(view: readonly PlayerView[], me: number, reveal = true): void {
    this.cards.clear();
    this.last = '';
    this.list.replaceChildren(
      ...view
        .filter((p) => p.id !== me)
        .map((p) => {
          const barrier = h('span', { class: 'rv-barrier' });
          const badge = h('span', { class: 'rv-badge' });
          const gates = h('span', { class: 'rv-gates' });
          const gr = reveal ? ghostRank(p) : null;
          const sub = playerSub(p, reveal);
          const root = h(
            'div',
            { class: `rv-card${gr ? ' ghost' : ''}`, 'data-id': p.id, 'data-bot': reveal ? (p.bot ?? 'human') : null, title: `${playerName(p, me, reveal)}${sub ? `（${sub}）` : ''}` },
            animalCard((p.animal as AnimalId | null) ?? null, 30, 28, 'rv-face'),
            gr ? h('span', { class: 'rv-tag', 'aria-label': `ランキング${gr}位のゴースト` }, `#${gr}`) : null,
            barrier,
            gates,
            badge,
          );
          this.cards.set(p.id, { root, barrier, badge, gates });
          return root;
        }),
    );
    this.el.hidden = false;
  }

  hide(): void {
    this.el.hidden = true;
    this.cards.clear();
    this.list.replaceChildren();
  }

  /**
   * 毎フレーム呼んでよい（変わったところだけ書き換える）。final：順位が確定しているか（ranksFinal。対戦中は false で、脱落した人は「N位以内」）。
   * 最後の1人が前の人を越えるまで走っているあいだ（survivor 'lead'）は、「のこり」の代わりに「1位まで あとNゲート」（仮）
   */
  update(view: readonly PlayerView[], t: number, barrierMax: number, spectating: number | null, final = false): void {
    const n = view.length;
    const alive = view.filter((p) => p.state === 'run' || p.state === 'stop').length;
    const lead = final ? null : leadGatesLeft(view);
    const key = view.map((p) => `${p.id}:${p.state}:${p.barrier}:${p.gates}:${stateText(p, t, final)}`).join('|') + `#${spectating}#${lead?.left}`;
    if (key === this.last) return;
    this.last = key;
    this.alive.textContent = lead ? `1位まで あと${lead.left}` : `のこり ${alive}/${n}`;
    this.alive.classList.toggle('lead', lead !== null);
    this.alive.title = lead ? `最後の1人：前の人（脱落した人の最多 ${lead.left + view.find((p) => p.id === lead.id)!.gates - 1}ゲート）を越えたら1位` : '';
    for (const p of view) {
      const c = this.cards.get(p.id);
      if (!c) continue;
      c.root.dataset.state = p.state;
      c.root.classList.toggle('watching', spectating === p.id);
      c.barrier.textContent = '●'.repeat(Math.max(0, p.barrier)) + '○'.repeat(Math.max(0, barrierMax - p.barrier));
      c.gates.textContent = String(p.gates);
      c.badge.textContent = stateText(p, t, final);
    }
  }
}

export interface SpectateHandlers {
  onPrev(): void;
  onNext(): void;
  onSkip(): void;
}

export class SpectateBar {
  readonly el: HTMLElement;
  private readonly who: HTMLElement;
  private readonly lag: HTMLElement;
  private readonly skip: HTMLElement;

  constructor(el: HTMLElement, hd: SpectateHandlers) {
    this.el = el;
    this.who = h('span', { class: 'sp-who' });
    // 遅らせた観戦の「◯秒前の様子」：観戦のバー（画面の下）の中に小さく。真ん中には出さない（「真ん中に文字が出ると気が散る」）
    this.lag = h('small', { class: 'sp-lag', id: 'spectate-lag', hidden: true });
    const stop = (f: () => void) => (e: Event) => {
      e.stopPropagation();
      f();
    };
    this.skip = h('button', { type: 'button', class: 'btn small sp-skip', id: 'btn-spectate-skip', onclick: stop(() => hd.onSkip()) }, 'とばして結果へ');
    el.replaceChildren(
      h('div', { class: 'sp-row' }, h('button', { type: 'button', class: 'sp-btn', 'aria-label': '前の人を見る', onclick: stop(() => hd.onPrev()) }, '◀'), this.who, h('button', { type: 'button', class: 'sp-btn', 'aria-label': '次の人を見る', onclick: stop(() => hd.onNext()) }, '▶')),
      this.lag,
      this.skip,
    );
    el.hidden = true;
  }

  /** 「とばして結果へ」を出すか（オンラインは残りを先に計算できないので出さない）。label で文字を変える（遅らせた観戦の途中で終わったときの「結果へ」） */
  setSkip(on: boolean, label = 'とばして結果へ'): void {
    this.skip.hidden = !on;
    if (this.skip.textContent !== label) this.skip.textContent = label;
  }

  /** myRank：自分の順位の文字（rankLabel。確定前は「N位以内」。なければ null）。lagSec：遅らせた観戦なら何秒前の様子か（null なら出さない） */
  show(target: PlayerView | null, myRank: string | null, me: number, reveal = true, lagSec: number | null = null, label = '観戦中'): void {
    if (this.el.hidden) this.el.hidden = false;
    const lag = lagSec !== null ? `${lagSec}秒前の様子` : '';
    if (this.lag.textContent !== lag) this.lag.textContent = lag;
    this.lag.hidden = lag === '';
    const text = `${label}：${target ? playerName(target, me, reveal) : '—'}${myRank !== null ? `（あなたは ${myRank}）` : ''}`;
    if (this.who.textContent !== text) this.who.textContent = text;
  }

  hide(): void {
    if (!this.el.hidden) this.el.hidden = true;
  }
}

export interface VersusResultProps {
  view: readonly PlayerView[];
  standings: readonly Standing[];
  me: number;
  /** 途中でやめた */
  quit: boolean;
  onAgain(): void;
  onTitle(): void;
  /** もう一度のボタン（省略時は「もう一度 対戦（n人）」）。enabled=false なら押せず、note を添える（オンラインでホスト以外） */
  again?: { label: string; enabled: boolean; note?: string };
  /** タイトルへのボタンの文字（オンラインは「部屋を出てタイトルへ」） */
  titleLabel?: string;
  /** 結果画面の注意書き（省略時は CPU 対戦のもの） */
  note?: string;
  /** PC のキーの案内（省略時は Enter・Esc） */
  keys?: string;
  /** ゴースト・CPU を明かすか（省略時 true。ランクマッチでサーバーが明かさないとき＝rankedBotDisplay 'never' は false） */
  reveal?: boolean;
  /** 順位が確定しているか（省略時 true）。途中でやめたときは脱落した人の順位が見込みなので false（「以内」を添える） */
  final?: boolean;
}

/** 対戦の結果画面：順位（同順位あり）・自分のスコア。対戦の記録は自己ベスト・ランキングに入れない */
export function renderVersusResult(root: HTMLElement, p: VersusResultProps): void {
  const n = p.view.length;
  const reveal = p.reveal ?? true;
  const byId = new Map(p.standings.map((s) => [s.id, s]));
  // 観戦席（プライベートルームで走らずに見ていた人）は view に自分がいない：順位・得点の代わりに「観戦席」と優勝した人を出す
  const meV = p.view.find((v) => v.id === p.me) ?? null;
  const mine = byId.get(p.me) ?? null;
  const tied = mine ? p.standings.filter((s) => s.rank === mine.rank).length > 1 : false;
  // 順位の決まっていない人（途中でやめたとき）は後ろに、進んだゲートの多い順
  const rows = [...p.view].sort((a, b) => {
    const ra = byId.get(a.id)?.rank ?? Infinity;
    const rb = byId.get(b.id)?.rank ?? Infinity;
    return ra - rb || b.gates - a.gates || a.id - b.id;
  });
  const winners = p.standings.filter((x) => x.rank === 1).map((x) => p.view.find((v) => v.id === x.id)).filter((v): v is PlayerView => !!v);
  const head = !meV
    ? h('p', { class: 'vs-rank watch', id: 'vs-watch' }, '観戦席', h('small', {}, `（${n}人の対戦を見ました）`))
    : p.quit
    ? h('p', { class: 'vs-rank' }, '途中でやめた')
    : h('p', { class: `vs-rank${mine?.rank === 1 ? ' win' : ''}` }, mine ? `${mine.rank}位` : '—', h('small', {}, ` / ${n}人${tied ? '（同順位）' : ''}`));
  root.replaceChildren(
    h(
      'div',
      { class: 'panel' },
      h('h2', {}, 'たいせん けっか'),
      meV ? h('div', { class: 'result-animal', id: 'result-animal', 'data-animal': meV.animal ?? '' }, animalCard((meV.animal as AnimalId | null) ?? null, 56, 56), h('span', {}, 'あなた')) : null,
      head,
      mine?.rank === 1 && !p.quit ? h('p', { class: 'vs-win' }, tied ? 'どうてん優勝！' : 'ゆうしょう！') : null,
      !meV && winners.length > 0
        ? h('p', { class: 'vs-win', id: 'vs-winner' }, `ゆうしょう：${winners.map((v) => playerName(v, p.me, false)).join('・')}${winners.length > 1 ? '（どうてん）' : ''}`)
        : null,
      meV ? h('p', { class: 'result-score' }, meV.score) : null,
      meV ? h('p', { class: 'result-breakdown' }, `通過ゲート ${meV.gates}`) : null,
      h(
        'ol',
        { class: 'vs-table', id: 'vs-table' },
        ...rows.map((v) => {
          const s = byId.get(v.id);
          return h(
            'li',
            { class: `vs-row${v.id === p.me ? ' me' : ''}${s?.rank === 1 ? ' top' : ''}${reveal && isGhost(v) ? ' ghost' : ''}` },
            h('span', { class: 'vs-no' }, s ? `${s.rank}` : '—', s && s.state === 'out' && p.final === false ? h('small', {}, '以内') : null),
            animalCard((v.animal as AnimalId | null) ?? null, 30, 28, 'rv-face'),
            // 結果画面ではゴースト・CPU と明示する（対戦中の見せ方が「人と同じ」でも）：名前は動物、ゴーストは札、下の説明に元の順位・CPU の強さ。
            // ただしサーバーが明かさない設定（reveal=false）なら出さない
            h(
              'span',
              { class: 'vs-name' },
              playerName(v, p.me, false),
              reveal && isGhost(v) ? h('span', { class: 'vs-kind ghost' }, 'ゴースト') : null,
              h('small', {}, playerSub(v, reveal)),
            ),
            h('span', { class: 'vs-gates' }, `${v.gates}ゲート`),
            h('span', { class: 'vs-score' }, v.score),
          );
        }),
      ),
      h('p', { class: 'note' }, p.note ?? `${RANK_NOTE}。対戦の記録は自己ベスト・ランキングに入りません`),
      h('button', { type: 'button', class: 'btn primary', id: 'btn-versus-again', disabled: p.again ? !p.again.enabled : false, onclick: () => p.onAgain() }, p.again?.label ?? `もう一度 対戦（${n}人）`),
      p.again?.note ? h('p', { class: 'note', id: 'versus-again-note' }, p.again.note) : null,
      h('button', { type: 'button', class: 'btn small', id: 'btn-versus-title', onclick: () => p.onTitle() }, p.titleLabel ?? 'タイトルへ'),
      h('p', { class: 'note only-pc' }, p.keys ?? 'Enter：もう一度 ／ Esc：タイトル'),
    ),
  );
}
