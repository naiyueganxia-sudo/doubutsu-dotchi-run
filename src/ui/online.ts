import type { Settings } from '../app/settings.ts';
import type { ConnStatus } from '../online/client.ts';
import type { MemberInfo, Role, RoomInfo } from '../online/protocol.ts';
import { animalName } from '../render/animals.ts';
import { animalCard, animalPicker, mysteryCard } from './animal.ts';
import { h } from './dom.ts';

/**
 * プライベートルーム（ともだちと）の画面。通信はオンライン担当の OnlineClient（src/online/client.ts）、ここは表示だけ。
 * - 入口：「ホスト」（部屋をつくる）／「入室」（合言葉で入る）。ユーザー決定 2026-12-02「プラべはホストと入室に使用」
 * - 待合室：合言葉・メンバー（動物で表す。名前入力はなし R-16）・自分の希望の動物・ホストは bot（ゴースト・CPU）の追加とスタート。
 *   すぐ遊びたい人は、ホストが1人で部屋をつくってゴースト・CPU を足して始める（ランクマッチには「今すぐ始める」を付けない：同じ決定）
 * - タブを隠すとその人は入力できずに脱落する（O-13）ので、待合室に短く「この画面を開いたままにしてね」
 * - 観戦席（ユーザー「プラべは観戦席も作る(10秒ずらしで)」。docs/online-design.md 15章）：入室で「走る／観戦」を選ぶ。待合室では走る人と観戦席を分けて出し、
 *   スタート前なら切り替えられる。対戦中の部屋には観戦席としてだけ入れる
 */

/** 走る／観戦 の選び方（入口・待合室で共用） */
export function roleChips(role: Role, onRole: (r: Role) => void, id: string): HTMLElement {
  const opt = (r: Role, label: string, note: string) =>
    h('button', { type: 'button', role: 'radio', 'aria-checked': String(role === r), 'data-role': r, class: `chip${role === r ? ' on' : ''}`, onclick: () => onRole(r) }, label, h('small', {}, note));
  return h('div', { class: 'toggles role-chips', role: 'radiogroup', 'aria-label': '走る／観戦', id }, opt('play', '走る', '対戦に出る'), opt('watch', '観戦', '10秒遅れで見るだけ'));
}

export const KEEP_OPEN_NOTE = 'この画面を開いたままにしてね（ほかのタブやアプリに切り替えると、走れずに脱落します）';

const STATUS_TEXT: Record<ConnStatus, string> = {
  idle: '',
  connecting: 'つないでいます…',
  open: '',
  reconnecting: '通信をつなぎ直しています…',
  closed: '通信が切れました',
};

export interface OnlineEntryProps {
  settings: Settings;
  /** 作成・参加の途中（ボタンを押せなくする） */
  busy: boolean;
  error: string | null;
  codeLength: number;
  /** 前に入力した合言葉（エラーのあと入れ直しやすく） */
  code: string;
  /** 走る／観戦（入るときの選択） */
  role: Role;
  /** 走るで入ろうとして対戦中だった合言葉（「観戦席で入る」を出す） */
  watchOffer: string | null;
  onAnimal(): void;
  onRole(role: Role): void;
  onCreate(): void;
  onJoin(code: string): void;
  /** 対戦中の部屋に観戦席で入る */
  onWatchJoin(code: string): void;
  onBack(): void;
}

/** 入口：部屋をつくる／合言葉を入れて入る */
export function renderOnlineEntry(root: HTMLElement, p: OnlineEntryProps): void {
  const s = p.settings;
  const input = h('input', {
    type: 'text',
    id: 'room-code',
    class: 'room-code-input',
    inputmode: 'numeric',
    autocomplete: 'off',
    maxlength: p.codeLength,
    pattern: `[0-9]{${p.codeLength}}`,
    placeholder: '0'.repeat(p.codeLength),
    'aria-label': `合言葉（数字${p.codeLength}けた）`,
    value: p.code,
  }) as HTMLInputElement;
  const join = () => {
    const code = input.value.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/\D/g, '');
    input.value = code;
    if (code.length !== p.codeLength) {
      input.focus();
      return;
    }
    p.onJoin(code);
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') join();
  });
  root.replaceChildren(
    h(
      'div',
      { class: 'panel' },
      h('h2', {}, 'プライベートルーム', h('small', {}, '（知ってる人で対戦）')),
      h('p', { class: 'note' }, '同じ合言葉の部屋に入った人どうしで、最後まで残った人の勝ち。記録は自己ベスト・ランキングに入りません'),
      h('h3', {}, `どうぶつ：${s.animal === 'omakase' ? 'おまかせ' : animalName(s.animal)}`),
      animalPicker(s, () => p.onAnimal()),
      h('p', { class: 'note' }, 'ほかの人と同じ動物のときは、スタートのときに抽選します'),
      p.error ? h('div', { class: 'err-box', role: 'alert', id: 'online-error' }, p.error) : null,
      // 走るで入ろうとしたら対戦中だった：観戦席としてなら入れる
      p.watchOffer
        ? h(
            'button',
            { type: 'button', class: 'btn', id: 'btn-room-watch-join', disabled: p.busy, onclick: () => p.onWatchJoin(p.watchOffer!) },
            `観戦席で入る（合言葉 ${p.watchOffer}）`,
          )
        : null,
      h('h3', {}, '走る／観戦'),
      roleChips(p.role, (r) => p.onRole(r), 'entry-role'),
      h('p', { class: 'note' }, p.role === 'watch' ? '観戦席は走る8人の枠に入りません。対戦中の部屋には、部屋を作った人がスタート前に「途中から見る」を許していれば入れます（10秒遅れで見ます）' : '観戦にすると、走らずに見るだけ（待合室で切り替えられます）'),
      // 呼び方は「ホスト」「入室」（ユーザー決定 2026-12-02「プラべはホストと入室に使用」）
      h(
        'button',
        { type: 'button', class: 'btn primary mode-btn', id: 'btn-room-create', disabled: p.busy, onclick: () => p.onCreate() },
        h('b', {}, 'ホスト'),
        h('small', {}, '部屋をつくる（1人でもゴースト・CPU とすぐ遊べる）'),
      ),
      h('h3', {}, '入室', h('small', {}, '（合言葉で入る）')),
      h('div', { class: 'room-join' }, input, h('button', { type: 'button', class: 'btn', id: 'btn-room-join', disabled: p.busy, onclick: join }, '入室')),
      h('button', { type: 'button', class: 'btn small', id: 'btn-online-back', onclick: () => p.onBack() }, 'タイトルへ'),
    ),
  );
}

export interface LobbyProps {
  room: RoomInfo;
  /** 自分のメンバー番号 */
  me: number | null;
  isHost: boolean;
  status: ConnStatus;
  error: string | null;
  settings: Settings;
  /** スタート前は、ほかの参加者（友だち・ゴースト・CPU とも）の動物を「？」の影にする（settings.waitAnimals.room。仮の既定は見せる） */
  hideAnimals?: boolean;
  onAnimal(): void;
  onAddBot(): void;
  /** ゴースト（ランキングの記録で走る bot）を足す。記録が取れなければサーバーが普通の CPU にする */
  onAddGhost(): void;
  onRemoveBot(member: number): void;
  /** 自分の 走る／観戦（スタート前だけ切り替えられる） */
  myRole: Role;
  onRole(role: Role): void;
  /** ホスト：部屋を締め切る／開ける（新しい人が入れなくなる。前からいた人のつなぎ直しは入れる。docs/online-design.md 16.8②） */
  onLock(on: boolean): void;
  /** ホスト：対戦中・結果のときに観戦席として途中から入るのを許す／許さない（既定は許さない） */
  onWatchLate(on: boolean): void;
  onStart(): void;
  onLeave(): void;
}

function memberLabel(m: MemberInfo, me: number | null, host: number | null): { name: string; tags: string[] } {
  const tags: string[] = [];
  if (m.id === host) tags.push('ホスト');
  if (!m.online) tags.push('切断中');
  if (m.kind === 'bot') return { name: m.bot?.kind === 'ghost' ? 'ゴースト' : 'CPU', tags };
  return { name: m.id === me ? 'あなた' : 'ともだち', tags };
}

/** 待合室 */
export function renderLobby(root: HTMLElement, p: LobbyProps): void {
  const r = p.room;
  const status = STATUS_TEXT[p.status];
  // 走る人（bot を含む。8人の枠）と観戦席（枠に数えない。上限 maxWatchers）を分けて出す
  const players = r.members.filter((m) => m.kind === 'bot' || m.role !== 'watch');
  const watchers = r.members.filter((m) => m.kind !== 'bot' && m.role === 'watch');
  const n = players.length;
  const row = (m: MemberInfo) => {
    const { name, tags } = memberLabel(m, p.me, r.host);
    const watching = m.role === 'watch' && m.kind !== 'bot';
    const hidden = p.hideAnimals === true && r.state === 'lobby' && m.id !== p.me && !watching;
    return h(
      'li',
      { class: `lobby-row${m.id === p.me ? ' me' : ''}${m.kind === 'bot' ? ' bot' : ''}${m.online ? '' : ' off'}`, 'data-member': m.id, 'data-role': m.kind === 'bot' ? 'play' : m.role },
      hidden ? mysteryCard(34, 32, 'rv-face') : animalCard(watching ? null : m.animal, 34, 32, 'rv-face'),
      h('span', { class: 'lobby-name' }, name, h('small', {}, watching ? '観戦' : hidden ? 'ひみつ' : m.animal ? animalName(m.animal) : 'おまかせ')),
      ...tags.map((t) => h('span', { class: 'lobby-tag' }, t)),
      m.kind === 'bot' && p.isHost && r.state === 'lobby'
        ? h('button', { type: 'button', class: 'btn small lobby-rm', 'data-rm': m.id, 'aria-label': 'この bot を外す', onclick: () => p.onRemoveBot(m.id) }, '外す')
        : null,
    );
  };
  const list = h('ol', { class: 'lobby-list', id: 'lobby-list' }, ...players.map(row));
  const watchList = watchers.length > 0 ? h('ol', { class: 'lobby-list watchers', id: 'lobby-watchers' }, ...watchers.map(row)) : h('p', { class: 'note', id: 'lobby-watchers-empty' }, 'まだいません');
  const canStart = n >= 2;
  const full = n >= r.maxPlayers || r.state !== 'lobby';
  const watching = p.myRole === 'watch';
  const inLobby = r.state === 'lobby';
  // 自分の 走る／観戦 の切り替え（スタート前だけ。走るに戻るのは走る枠があいているときだけ）
  const roleSwitch = inLobby
    ? h(
        'button',
        {
          type: 'button',
          class: 'btn small',
          id: 'btn-room-role',
          disabled: watching ? n >= r.maxPlayers : watchers.length >= r.maxWatchers,
          onclick: () => p.onRole(watching ? 'play' : 'watch'),
        },
        watching ? '走る側にうつる' : '観戦席にうつる',
      )
    : null;
  // 部屋の入り方（ホストが変える。ほかの人には今の状態だけ）。文言は仮
  const access = h(
    'div',
    { class: 'room-access', id: 'room-access' },
    p.isHost && inLobby
      ? h(
          'div',
          { class: 'row-btns' },
          h(
            'button',
            { type: 'button', class: `btn small${r.locked ? ' on' : ''}`, id: 'btn-room-lock', 'aria-pressed': String(r.locked), onclick: () => p.onLock(!r.locked) },
            r.locked ? '締め切り中' : '締め切る',
            h('small', {}, r.locked ? '押すと開ける（また入れる）' : 'もう誰も入れない'),
          ),
          h(
            'button',
            { type: 'button', class: `btn small${r.watchLate ? ' on' : ''}`, id: 'btn-room-watchlate', 'aria-pressed': String(r.watchLate), onclick: () => p.onWatchLate(!r.watchLate) },
            r.watchLate ? '途中から見る：許す' : '途中から見る：許さない',
            h('small', {}, '対戦中に観戦席で入れるか（スタート前だけ変えられる）'),
          ),
        )
      : null,
    h(
      'p',
      { class: 'note', id: 'room-access-note' },
      `${r.locked ? '締め切り中（新しい人は入れません）' : '合言葉で入れます'}・途中から見る：${r.watchLate ? '許す' : '許さない'}`,
    ),
  );
  root.replaceChildren(
    h(
      'div',
      { class: 'panel' },
      h('h2', {}, '待合室'),
      h('div', { class: 'room-code', id: 'room-code-show' }, h('small', {}, '合言葉'), h('b', {}, r.code)),
      h('p', { class: 'note' }, 'ともだちに この数字を伝えてね'),
      access,
      status ? h('p', { class: 'warn-box', id: 'online-status' }, status) : null,
      p.error ? h('div', { class: 'err-box', role: 'alert', id: 'online-error' }, p.error) : null,
      h('h3', {}, `走る人 ${n} / ${r.maxPlayers}人`),
      list,
      // ホストは bot を足せる（観戦席のホストも）。ゴースト＝ランキングの記録で走る相手（記録が取れなければ普通の CPU になる）。1人でも足せばすぐ始められる
      p.isHost
        ? h(
            'div',
            { class: 'row-btns room-bots' },
            h(
              'button',
              { type: 'button', class: 'btn small', id: 'btn-room-ghost', disabled: full, onclick: () => p.onAddGhost() },
              'ゴーストを足す',
              h('small', {}, 'ランキングの記録で走る'),
            ),
            h('button', { type: 'button', class: 'btn small', id: 'btn-room-bot', disabled: full, onclick: () => p.onAddBot() }, 'CPU を足す', h('small', {}, '強さはいろいろ')),
          )
        : null,
      p.isHost && n < 2 ? h('p', { class: 'note', id: 'lobby-solo' }, watching ? '観戦席からでも、ゴーストや CPU を2人以上足せば スタートできます' : 'ひとりでも、ゴーストや CPU を足せば すぐスタートできます') : null,
      h('h3', {}, `観戦席 ${watchers.length} / ${r.maxWatchers}人`, h('small', {}, '（10秒遅れで見るだけ）')),
      watchList,
      roleSwitch,
      watching ? h('p', { class: 'note', id: 'lobby-watching' }, 'あなたは観戦席です。走らずに、10秒遅れの様子を見ます') : h('p', { class: 'keep-open', id: 'keep-open' }, KEEP_OPEN_NOTE),
      p.isHost
        ? h('button', { type: 'button', class: 'btn primary', id: 'btn-room-start', disabled: !canStart || !inLobby, onclick: () => p.onStart() }, canStart ? `スタート（${n}人）` : 'スタート（走る人2人から）')
        : h('p', { class: 'note lobby-wait', id: 'lobby-wait' }, inLobby ? 'ホストがスタートするのを待っています' : '対戦の準備中…'),
      watching ? null : h('h3', {}, `あなたの どうぶつ：${p.settings.animal === 'omakase' ? 'おまかせ' : animalName(p.settings.animal)}`),
      watching ? null : animalPicker(p.settings, () => p.onAnimal()),
      h('button', { type: 'button', class: 'btn small', id: 'btn-room-leave', onclick: () => p.onLeave() }, '部屋を出る'),
    ),
  );
}
