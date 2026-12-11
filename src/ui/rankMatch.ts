import type { QueueStatus } from '../app/rankMatch.ts';
import type { Settings } from '../app/settings.ts';
import { animalName, type AnimalId } from '../render/animals.ts';
import { animalCard, mysteryCard } from './animal.ts';
import { h } from './dom.ts';
import { KEEP_OPEN_NOTE } from './online.ts';

/**
 * ランクマッチ（見知らぬ人と対戦）のマッチング待ちの画面：あつまった人数・8つの席（来た人の動物。hideOthers なら自分以外は「？」の影）・残り時間・キャンセル。
 * 待ち行列（src/app/rankMatch.ts）の status() を毎フレームもらって書き換える。対戦の画面・結果はプライベートルームと共用。
 * 通信がつながらないときは、この端末だけで遊ぶ（ほかの人は来ない）ことをはっきり出す
 */

export interface MatchWaitProps {
  settings: Settings;
  max: number;
  /** この端末だけで待つか（通信がつながらない） */
  local: boolean;
  /** 待ち中にゴースト・CPU が1人ずつ入ってくるか（rankedBotJoin 'gradual'）。案内の文が変わる */
  gradual?: boolean;
  /** ほかの参加者（人・ゴースト・CPU とも）の動物を、始まるまで隠すか（settings.waitAnimals.ranked。仮）。自分の席はいつも見せる */
  hideOthers?: boolean;
  /** 席にだれかが入ってきた／抜けた（効果音） */
  onSeat?(kind: 'join' | 'leave'): void;
  onCancel(): void;
}

/** 待ち中の案内（仮）。gradual：だんだん入ってくる／前の作り：時間になったらまとめて埋める */
export function matchNote(gradual: boolean, local: boolean): string {
  return gradual
    ? `待っているあいだにも、ゴースト（ランキングの記録で走る相手）が少しずつ席に入ってきます。${local ? '' : '人が来たら席がふえます（満席なら入れかわります）。人が来ると少し延びます。'}時間になったら始めます。`
    : `時間になったら、足りない席はゴースト（ランキングの記録で走る相手）で埋めて始めます。${local ? '' : '人が来ると少し延びます。'}`;
}

/** 席の出入りのお知らせ（仮）。bot と人は区別しない。joined は入ってきた席の動物 */
export function seatFeedText(joined: readonly (AnimalId | null)[], left: number): string | null {
  const who = (a: AnimalId | null) => (a ? animalName(a) : 'だれか');
  if (joined.length === 0 && left === 0) return null;
  if (joined.length === 0) return left === 1 ? '1人 ぬけました' : `${left}人 ぬけました`;
  const j = joined.length === 1 ? `${who(joined[0]!)}が 入ってきた！` : `${joined.length}人 入ってきた！`;
  return left > 0 ? `入れかわり！ ${j}` : j;
}

/** 動物を隠しているときの案内（仮） */
export const HIDDEN_ANIMALS_NOTE = 'ほかの人の どうぶつは、始まるまで ひみつ。';

/** 同じ回に入った席を跳ねさせるずらし（秒）と、お知らせが出ている長さ（styles.css の feed-show と合わせる） */
const SEAT_STAGGER_S = 0.14;
const FEED_SHOW_MS = 2600;

/** 通信がつながらないときの案内（待ち画面） */
export const LOCAL_MATCH_NOTE = '通信がつながらないので、この端末だけで遊びます（ほかの人は来ません）';

/** 待ち画面を描き、状態の書き換え用の関数を返す（毎フレーム呼んでよい。変わったところだけ書き換える） */
export function renderMatchWait(root: HTMLElement, p: MatchWaitProps): (st: QueueStatus) => void {
  const s = p.settings;
  const mine = s.animal === 'omakase' ? null : s.animal;
  const count = h('b', {}, '1');
  const seatsEl = h('div', { class: 'match-seats', id: 'match-seats' });
  const left = h('span', { class: 'match-left-num' }, '');
  const fill = h('span', { class: 'match-bar-fill' });
  const phaseText = h('p', { class: 'match-phase', id: 'match-phase', role: 'status' }, '対戦相手をさがしています…');
  const conn = h('p', { class: 'warn-box', id: 'match-conn', hidden: true }, '');
  const feed = h('p', { class: 'match-feed', id: 'match-feed', 'aria-live': 'polite' }, '');
  root.replaceChildren(
    h(
      'div',
      { class: `panel${s.reducedFx ? ' calm' : ''}` },
      h('h2', {}, 'ランクマッチ', h('small', {}, '（見知らぬ人と対戦）')),
      phaseText,
      // Turnstile（人か機械かの確認）のウィジェットの置き場所（受付につなぐたびに src/ui/turnstile.ts が描く。終わったら空にする）
      p.local ? null : h('div', { class: 'match-human', id: 'match-human', hidden: true }),
      h('p', { class: 'match-count', id: 'match-count' }, 'あつまった人 ', count, ` / ${p.max}人`),
      seatsEl,
      feed,
      h('p', { class: 'match-left', id: 'match-left' }, 'のこり ', left),
      h('div', { class: 'match-bar', 'aria-hidden': 'true' }, fill),
      h(
        'p',
        { class: 'note', id: 'match-note' },
        `${matchNote(p.gradual === true, p.local)}${p.hideOthers ? HIDDEN_ANIMALS_NOTE : ''}あなたの どうぶつ：${mine ? animalName(mine) : 'おまかせ'}`,
      ),
      p.local ? h('p', { class: 'warn-box', id: 'match-local' }, LOCAL_MATCH_NOTE) : h('p', { class: 'keep-open', id: 'keep-open' }, KEEP_OPEN_NOTE),
      conn,
      h('p', { class: 'note' }, '対戦の記録は自己ベスト・ランキングに入りません（段位・ポイントは今はありません）'),
      h('button', { type: 'button', class: 'btn', id: 'btn-match-cancel', onclick: () => p.onCancel() }, 'キャンセル'),
      h('p', { class: 'note only-pc' }, 'Esc：キャンセル'),
    ),
  );
  let last = '';
  // 残り時間のバー：自分が待ち始めてからの割合（経った時間 ÷（経った時間＋残り））。全体の長さはサーバー（と開発者画面の値）で決まるので見積もらない。
  // 人が来て延びても、バーは戻さず止めるだけ（延びた分だけゆっくり進む）
  let t0: number | null = null;
  let barW = 0;
  // 席の出入り：前の ids と比べる。つないでいる途中（仮の席）からの最初の1回は、入ってきた席を跳ねさせるだけ（お知らせ・音なし）
  let prevIds: readonly (number | string)[] | null = null;
  let prevPhase: QueueStatus['phase'] | null = null;
  // お知らせを最後に出した時刻（続けて入るとき、消えかけから出し直さず、出たまま文だけ変える）
  let feedAt = -Infinity;
  return (st) => {
    const now = performance.now();
    if (st.leftMs !== null && t0 === null) t0 = now;
    if (st.leftMs !== null && t0 !== null) {
      const el = now - t0;
      barW = Math.max(barW, st.leftMs <= 0 ? 1 : el / Math.max(1, el + st.leftMs));
    }
    const sec = st.leftMs === null ? null : Math.ceil(st.leftMs / 1000);
    const key = `${st.phase}:${st.count}:${sec}:${st.reconnecting}:${st.animals.join(',')}:${st.ids.join(',')}:${st.max}`;
    if (key === last) return;
    last = key;
    const first = prevIds === null || prevPhase === 'connecting';
    const before = new Set(prevIds ?? []);
    const nowIds = new Set(st.ids);
    const fresh = new Set(st.ids.filter((id) => !before.has(id) && !(first && id === st.me)));
    const gone = first ? 0 : (prevIds ?? []).filter((id) => !nowIds.has(id)).length;
    const seatsChanged = prevIds === null || prevIds.join(',') !== st.ids.join(',');
    prevIds = st.ids;
    prevPhase = st.phase;
    if (count.textContent !== String(st.count)) {
      count.textContent = String(st.count);
      count.classList.remove('bump');
      void count.offsetWidth; // アニメーションをやり直す
      count.classList.add('bump');
    }
    if (seatsChanged || seatsEl.childElementCount !== st.max) {
      // 同じ回に何人も入ったときは、少しずつずらして跳ねさせる（続けて入ったように見せる）
      let order = 0;
      seatsEl.replaceChildren(
        ...Array.from({ length: st.max }, (_, i) => {
          if (i >= st.count) return h('span', { class: 'match-seat', 'aria-hidden': 'true' }, '？');
          const id = st.ids[i];
          const isMe = id !== undefined && id === st.me;
          const hidden = p.hideOthers === true && !isMe;
          const cls = `match-seat filled${id !== undefined && fresh.has(id) ? ' joined' : ''}${isMe ? ' me' : ''}${hidden ? ' hidden-animal' : ''}`;
          const delay = id !== undefined && fresh.has(id) ? SEAT_STAGGER_S * order++ : 0;
          return h('span', { class: cls, style: delay > 0 ? `--seat-delay: ${delay.toFixed(2)}s` : null }, hidden ? mysteryCard(34, 32, 'rv-face') : animalCard(st.animals[i] ?? null, 34, 32, 'rv-face'));
        }),
      );
    }
    if (!first) {
      // 隠しているときは、お知らせも動物の名前を出さない（「だれかが 入ってきた！」）
      const joined = st.ids.map((id, i) => (fresh.has(id) ? (p.hideOthers ? null : (st.animals[i] ?? null)) : undefined)).filter((a): a is AnimalId | null => a !== undefined);
      const text = seatFeedText(joined, gone);
      if (text) {
        feed.textContent = text;
        // 出ているあいだに次が来たら（rankedBotGapMs が短いとき）、消さずに文だけ変えて少し弾ませる（点滅させない）
        const again = now - feedAt < FEED_SHOW_MS;
        feedAt = now;
        feed.classList.remove('show', 'again');
        void feed.offsetWidth;
        feed.classList.add(again ? 'again' : 'show');
        p.onSeat?.(joined.length > 0 ? 'join' : 'leave');
      }
    }
    left.textContent = sec === null ? '—' : `${sec}秒`;
    fill.style.width = `${Math.round(barW * 100)}%`;
    phaseText.textContent =
      st.phase === 'connecting'
        ? 'つないでいます…'
        : st.phase === 'filling'
          ? 'ゴーストを呼んでいます…'
          : st.phase === 'ready' || st.count >= st.max
            ? `${st.max}人そろいました！`
            : '対戦相手をさがしています…';
    conn.hidden = !st.reconnecting;
    conn.textContent = st.reconnecting ? '通信をつなぎ直しています…（待ち行列の席はそのまま）' : '';
  };
}

export interface MatchErrorProps {
  /** 出す文（ERROR_TEXT の otherTab・human・tooMany・ticket など） */
  text: string;
  onRetry(): void;
  onTitle(): void;
}

/**
 * ランクマッチに並べなかったとき（ほかのタブで並んでいる・確認が通らない・回数が多すぎる・券が古い・版が古い）。
 * つながらないとき（network など）は今までどおりこの端末だけで遊ぶ。これらは端末だけに切り替えず、理由を出して止める
 */
export function renderMatchError(root: HTMLElement, p: MatchErrorProps): void {
  root.replaceChildren(
    h(
      'div',
      { class: 'panel' },
      h('h2', {}, 'ランクマッチ', h('small', {}, '（見知らぬ人と対戦）')),
      h('div', { class: 'err-box', role: 'alert', id: 'match-error' }, p.text),
      h('button', { type: 'button', class: 'btn primary', id: 'btn-match-retry', onclick: () => p.onRetry() }, 'もう一度ならぶ'),
      h('button', { type: 'button', class: 'btn small', id: 'btn-match-title', onclick: () => p.onTitle() }, 'タイトルへ'),
      h('p', { class: 'note only-pc' }, 'Esc：タイトルへ'),
    ),
  );
}
