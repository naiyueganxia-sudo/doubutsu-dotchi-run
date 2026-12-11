import type { Lane } from '../core/config.ts';
import { ANIMAL_IDS, animalName, type AnimalId } from '../render/animals.ts';
import { OnlineClient } from './client.ts';
import type { RoomInfo } from './protocol.ts';
import type { OnlineVersusSession } from './session.ts';

/**
 * プライベートルーム・ランクマッチの確認用ページ（/src/online/demo.html）。画面担当の組み込みまでの仮の画面で、文字だけ。
 * プライベートルーム：2つ以上のタブで開き、片方で部屋を作り、もう片方で合言葉を入れて入る。
 * ランクマッチ：「ランクマッチ」を押すと待ち行列へ。8人そろうか待ち時間が過ぎると、足りない席をゴースト・CPU で埋めて始まる。
 * ←→（A・D）で答える。?auto=1 をつけると正解へ自動で動く（確認用。&missFrom=N でゲート N から先は外れへ動く）。
 * &base=URL でサーバーの場所を変える。
 * ランクマッチは並ぶたびに Turnstile（人か機械かの確認）を通す（設定の turnstileSiteKey。既定は Cloudflare 公開のテスト用キーで、いつも通る）。
 * &ts=dummy でウィジェットを出さずにテスト用の答え（XXXX.DUMMY.TOKEN.XXXX）を送る。
 */

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const envBase = (import.meta.env.VITE_ONLINE_API as string | undefined) ?? '';
$<HTMLInputElement>('base').value = envBase || 'http://127.0.0.1:8795';
const sel = $<HTMLSelectElement>('animal');
sel.innerHTML = `<option value="">おまかせ</option>` + ANIMAL_IDS.map((a) => `<option value="${a}">${animalName(a)}</option>`).join('');

let client: OnlineClient | null = null;
const log = (s: string) => {
  const el = $('log');
  el.textContent = `${new Date().toLocaleTimeString()} ${s}\n` + (el.textContent ?? '');
};
const name = (a: string | null) => (a ? animalName(a as AnimalId) : 'おまかせ');
const animal = (): AnimalId | null => (sel.value ? (sel.value as AnimalId) : null);

function makeClient(): OnlineClient {
  client?.leave();
  const c = new OnlineClient({ base: $<HTMLInputElement>('base').value.trim(), human: () => turnstileToken(c.cfg.turnstileSiteKey) });
  c.on('status', (s) => ($('status').textContent = `接続：${s}`));
  c.on('room', (r) => showRoom(c, r));
  c.on('error', (code, msg) => log(`エラー ${code}：${msg}`));
  c.on('start', (s) => {
    log(`対戦開始（${s.match.mode === 'ranked' ? 'ランクマッチ' : 'プライベートルーム'}、席 ${s.me}、対戦 ${s.match.id}、席の中身 ${s.tags ? '公開' : '伏せている'}）`);
    $('result').textContent = '';
  });
  c.on('reveal', (tags) => log(`席の中身：${tags.map((t) => `${t.seat}=${t.kind}${t.rank ? `(${t.rank}位)` : ''}`).join(' ')}`));
  c.on('end', (s) => {
    const st = s.v.standings();
    $('result').innerHTML = '<h3>結果</h3>' + st.map((x) => `${x.rank}位 ${who(s, x.id)} ${x.score}点 ${x.gates}ゲート`).join('<br>');
    log('対戦終了');
  });
  client = c;
  Object.assign(window as object, { __online: c });
  return c;
}

/** Turnstile の答えを用意する（Cloudflare の公式のスクリプトを明示的に描く。答えは1回しか使えないので並ぶたびに作り直す） */
function turnstileToken(siteKey: string): Promise<string | null> {
  if (new URLSearchParams(location.search).get('ts') === 'dummy') return Promise.resolve('XXXX.DUMMY.TOKEN.XXXX');
  type Ts = { render(el: HTMLElement, o: Record<string, unknown>): string; remove(id: string): void };
  return new Promise((resolve) => {
    const draw = () => {
      const ts = (window as unknown as { turnstile?: Ts }).turnstile;
      if (!ts) return resolve(null);
      const box = $('ts');
      box.innerHTML = '';
      const done = (tok: string | null) => {
        log(tok ? 'Turnstile：通りました' : 'Turnstile：うまくいきませんでした');
        setTimeout(() => (box.innerHTML = ''), 1500);
        resolve(tok);
      };
      ts.render(box, { sitekey: siteKey, callback: (tok: string) => done(tok), 'error-callback': () => done(null) });
    };
    if ((window as unknown as { turnstile?: Ts }).turnstile) return draw();
    const sc = document.createElement('script');
    sc.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    sc.onload = draw;
    sc.onerror = () => resolve(null);
    document.head.appendChild(sc);
  });
}

/** 席の表示。中身が分かっていれば（結果・プライベートルーム）ゴースト・CPU と書く */
function who(s: OnlineVersusSession, id: number): string {
  const p = s.v.players[id]!;
  const tag = s.tagOf(id);
  const kind = tag?.kind === 'ghost' ? `（ゴースト${tag.rank ? `・ランキング${tag.rank}位` : ''}）` : tag?.kind === 'cpu' ? `（CPU${tag.level ? `・${tag.level}` : ''}）` : '';
  return `${p.animal ? animalName(p.animal as AnimalId) : '?'}${kind}${id === s.me ? '（あなた）' : ''}`;
}

function showRoom(c: OnlineClient, r: RoomInfo): void {
  $('lobby').hidden = false;
  const ranked = r.mode === 'ranked';
  $('roomCode').textContent = ranked ? 'ランクマッチ' : r.code;
  $('roomState').textContent = ranked
    ? { lobby: `相手を探しています（${r.members.length}/${r.maxPlayers}人）`, playing: '対戦中', result: '結果' }[r.state]
    : { lobby: '待合室', playing: '対戦中', result: '結果' }[r.state] + (r.locked ? '（締め切り中）' : '') + (r.watchLate ? '（観戦の途中参加：可）' : '');
  $('lock').textContent = r.locked ? '開ける' : '締め切る';
  $('watchLate').textContent = r.watchLate ? '観戦の途中参加を許さない' : '観戦の途中参加を許す';
  $('rankedOps').hidden = !ranked;
  $('members').innerHTML =
    '<tr><th>番号</th><th>動物の希望</th><th></th><th></th></tr>' +
    r.members
      .map(
        (m) =>
          `<tr class="${m.id === c.member ? 'me' : ''}"><td>${m.id}</td><td>${name(m.animal)}${m.role === 'watch' ? '（観戦席）' : ''}</td><td>${m.kind === 'bot' ? `bot${m.bot?.kind === 'cpu' && m.bot.level ? `（${m.bot.level}）` : ''}` : m.id === r.host ? 'ホスト' : ''}${m.id === c.member ? '（あなた）' : ''}${m.online ? '' : '（切断中）'}</td>` +
          `<td>${m.kind === 'bot' && c.isHost && r.state === 'lobby' ? `<button data-rm="${m.id}">外す</button>` : ''}</td></tr>`,
      )
      .join('');
  $('members')
    .querySelectorAll<HTMLButtonElement>('button[data-rm]')
    .forEach((b) => (b.onclick = () => c.removeBot(Number(b.dataset.rm))));
  $('hostOps').hidden = !c.isHost || ranked;
  $('play').hidden = r.state === 'lobby';
}

$('create').onclick = async () => {
  const c = makeClient();
  try {
    const code = await c.createRoom(animal());
    $<HTMLInputElement>('code').value = code;
    log(`部屋を作りました：${code}`);
  } catch (e) {
    log(String(e));
  }
};
$('join').onclick = () => makeClient().joinRoom($<HTMLInputElement>('code').value.trim(), animal());
$('watch').onclick = () => makeClient().joinRoom($<HTMLInputElement>('code').value.trim(), animal(), 'watch');
$('ranked').onclick = () => makeClient().joinRanked(animal());
$('cancel').onclick = () => {
  client?.leave();
  log('待ち行列から抜けました');
  $('lobby').hidden = true;
  $('play').hidden = true;
};
$('requeue').onclick = () => client?.again();
$('ghost').onclick = () => client?.addGhost();
$('leave').onclick = () => {
  client?.leave();
  $('lobby').hidden = true;
  $('play').hidden = true;
};
sel.onchange = () => client?.setAnimal(animal());
$('bot').onclick = () => client?.addBot(($<HTMLSelectElement>('botLevel').value || undefined) as never);
$('start').onclick = () => client?.start();
$('again').onclick = () => client?.again();
$('lock').onclick = () => client?.lock(!client.room?.locked);
$('watchLate').onclick = () => client?.allowWatchLate(!client.room?.watchLate);

const press = (lane: Lane) => client?.session?.press(lane, performance.now());
$('left').onclick = () => press(0);
$('right').onclick = () => press(1);
addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft' || e.key === 'a') press(0);
  if (e.key === 'ArrowRight' || e.key === 'd') press(1);
});

const stateText = { run: '走行', stop: '停止中', out: '脱落', won: '勝ち' } as const;
const qs = new URLSearchParams(location.search);
const auto = qs.get('auto') === '1';
const missFrom = Number(qs.get('missFrom') ?? Infinity);
if (qs.get('base')) $<HTMLInputElement>('base').value = qs.get('base')!;
let autoGate = -1;

function frame(): void {
  const c = client;
  const left = c?.fillLeft() ?? null;
  $('fill').textContent = left !== null ? `あと ${Math.ceil(left / 1000)} 秒で、足りない席を埋めて始めます` : '';
  const s = client?.session;
  if (s) {
    const now = performance.now();
    if (auto && s.running && s.countdownLeft(now) === 0 && !s.game.isOver() && autoGate !== s.game.nextGate) {
      autoGate = s.game.nextGate;
      const ans = s.game.gate(autoGate).answerLane;
      const want = autoGate >= missFrom ? ((1 - ans) as Lane) : ans;
      if (s.game.mover.target !== want) s.press(want, now);
    }
    for (const e of s.frame(now)) {
      if (e.type === 'gate') log(`ゲート ${e.index}：${e.correct ? '○' : '×'}（バリア ${e.barrier}）`);
      if (e.type === 'over') log(`あなたは脱落（${e.score}点）`);
    }
    for (const e of s.drainOthers()) {
      if (e.type === 'out') log(`${who(s, e.player)} 脱落 → ${e.rank}位、のこり ${e.alive}人`);
    }
    const cd = s.countdownLeft(now);
    $('count').textContent = cd > 0 ? String(Math.ceil(cd / 1000)) : s.v.isOver() ? '対戦終了' : s.game.isOver() ? '観戦中' : '';
    const g = s.game;
    const gate = g.gate(g.nextGate);
    $('qlabel').textContent = `ゲート ${gate.index}　${gate.label}`;
    $('question').textContent = gate.question;
    $('c0').textContent = gate.choices[0];
    $('c1').textContent = gate.choices[1];
    $('c0').classList.toggle('on', g.mover.target === 0);
    $('c1').classList.toggle('on', g.mover.target === 1);
    const t = s.clock.timeF;
    const view = s.v.view(t);
    const me = view[s.me];
    const stop = me && me.stopUntil !== null ? `（あと ${Math.ceil((me.stopUntil - t) / 1000)}秒）` : '';
    $('mine').textContent = me
      ? `あなた：${who(s, s.me)} 得点 ${me.score} バリア ${me.barrier} ${stateText[me.state]}${stop}　時刻合わせ rtt ${client!.sync.rtt?.toFixed(0) ?? '-'}ms　作り直し ${s.rebuilds}`
      : `観戦席（${Math.round(s.v.displayLagMs(t) / 1000)}秒遅れ）　時刻合わせ rtt ${client!.sync.rtt?.toFixed(0) ?? '-'}ms`;
    $('rivals').innerHTML =
      '<tr><th>席</th><th>動物</th><th>状態</th><th>進んだ位置</th><th>バリア</th><th>得点</th><th>順位</th></tr>' +
      view
        .map(
          (p) =>
            `<tr class="${p.id === s.me ? 'me' : ''}"><td>${p.id}</td><td>${who(s, p.id)}</td><td>${stateText[p.state]}</td><td>${p.D.toFixed(1)}</td><td>${p.barrier}</td><td>${p.score}</td><td>${p.rank ?? ''}</td></tr>`,
        )
        .join('');
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
