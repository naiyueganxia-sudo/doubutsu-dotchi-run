import type { CpuLevel, Lane } from '../core/config.ts';
import { CPU_LEVELS } from '../core/config.ts';
import type { InputRecord } from '../core/game.ts';
import type { GateContent } from '../core/types.ts';
import type { PlayerInfo, PlayerView, PublicGameEvent, Standing } from '../core/versus.ts';
import { ANIMAL_IDS, type AnimalId } from '../render/animals.ts';
import { parseDevPrefs, type DevPrefs } from './config.ts';

/**
 * プライベートルーム・ランクマッチの通信の形（JSON、WebSocket）。サーバーとブラウザで共用する。DOM 非依存。
 * 表の意味は docs/online-design.md 5章・12章。
 */

/** lobby = 待合室（ランクマッチでは待ち行列）／playing = 対戦中／result = 結果 */
export type RoomState = 'lobby' | 'playing' | 'result';

/** private = プライベートルーム（合言葉）／ranked = ランクマッチ（見知らぬ人と。段位・ポイントは今は付けない） */
export type RoomMode = 'private' | 'ranked';

/**
 * bot の指定。ghost はランキングの記録から作るゴースト（src/core/ghost.ts）。
 * ghostId は口だけ（今は無視し、サーバーが取ってきた記録から順に使う。記録がなければ普通の CPU）
 */
export type BotSpec = { kind: 'cpu'; level?: CpuLevel } | { kind: 'ghost'; ghostId?: string };

/**
 * 席の中身（人数合わせの席を明かすときに送る）。
 * ghost = ランキングの記録から作った bot（rank はそのときのランキングの順位）／cpu = 普通の CPU
 */
export interface SeatTag {
  seat: number;
  kind: 'human' | 'ghost' | 'cpu';
  rank: number | null;
  level: CpuLevel | null;
}

/** 走る／観戦（プライベートルームの観戦席。走らずに見るだけ。8人の走る枠に数えない） */
export type Role = 'play' | 'watch';

export interface MemberInfo {
  /** 部屋の中の番号（入った順。抜けても詰めない） */
  id: number;
  kind: 'human' | 'bot';
  /** 走る／観戦（bot はいつも play） */
  role: Role;
  /** 希望の動物（null = おまかせ） */
  animal: AnimalId | null;
  /** bot の中身 */
  bot: BotSpec | null;
  /** 接続中か（bot は常に true） */
  online: boolean;
}

export interface RoomInfo {
  code: string;
  state: RoomState;
  /** ホストのメンバー番号（いなければ null） */
  host: number | null;
  members: MemberInfo[];
  maxPlayers: number;
  /** 観戦席の上限（ランクマッチは 0） */
  maxWatchers: number;
  /** 設定の種類（今は一般向けの設定だけ。P-24 の自由設定の口） */
  settingId: 'official';
  mode: RoomMode;
  /** ランクマッチの待ち行列：足りない席を埋めて始める時刻（サーバーの時計）。それ以外は null */
  fillAt: number | null;
  /** 締め切った（ホストが締めた。新しい人は入れない。再接続はできる）。16.3 */
  locked: boolean;
  /** 対戦中・結果のときに、観戦席として途中から入るのをホストが許している。16.3 */
  watchLate: boolean;
}

export interface MatchInfo {
  /**
   * 対戦の ID（乱数。同じ対戦かの見分けに使う）。シードは対戦中は送らない（Q-46 ⑤・19章）：
   * ゲートは見える少し前のぶんだけ 'start'・'gates'・'sync' で届き、シードは終わってから 'course' で届く
   */
  id: string;
  /** サーバーの時計で走り出す時刻（対戦の時刻 0） */
  startAt: number;
  /**
   * 席ごとの情報（core の PlayerInfo。決まった動物つき）。
   * 人数合わせの席を伏せているあいだは、その席も kind 'human'・name/level/bot null で届く
   */
  players: PlayerInfo[];
  /** 席 → メンバー番号（-1 = ランクマッチで自動で埋めた席） */
  seats: number[];
  /** 受け取った人の席（観戦だけなら null） */
  you: number | null;
  /** ルール・データ・コース設定の版 */
  ver: string;
  graceMs: number;
  settingId: 'official';
  mode: RoomMode;
  /** 席の中身（null = 伏せている。結果で reveal が届く） */
  tags: SeatTag[] | null;
}

/**
 * 相手が判定済みのゲートで通ったレーン [席, ゲート番号, レーン, 通過時刻（対戦の時計）]。
 * 見る人ごとに、見せてよいぶんだけ届く（config の laneShowOut / laneShowRunning）
 */
export type LaneMark = [seat: number, gate: number, lane: Lane, t: number];

/** 相手のできごと（core の VersusEvent から、本人だけが見てよいものを除いた形） */
export type OnlineEvent =
  | { type: 'other'; player: number; ev: PublicGameEvent }
  | { type: 'out'; player: number; t: number; gates: number; score: number; rank: number; alive: number }
  | { type: 'end'; t: number; winners: number[]; standings: Standing[] };

export type ErrorCode =
  | 'notFound'
  | 'full'
  | 'playing'
  | 'version'
  | 'notHost'
  | 'badMessage'
  | 'unsupported'
  | 'state'
  | 'tooFew'
  | 'closed'
  | 'origin'
  | 'locked'
  | 'watchLate'
  | 'tooMany'
  | 'otherTab'
  | 'human'
  | 'ticket';

/**
 * 画面にそのまま出す文言（プレイヤー向け。モード名は「対戦（ランクマッチ／プライベートルーム）」、相手は人・CPU・ゴーストのどれでもありうる）。
 * 文言は仮（とりまとめの案「うまく送れませんでした。もう一度ためしてね」の調子にそろえた）
 */
export const ERROR_TEXT: Record<ErrorCode, string> = {
  notFound: 'その合言葉の部屋は見つかりませんでした。合言葉をたしかめてね',
  full: 'この部屋はもういっぱいです',
  playing: 'いま対戦中です。終わったら入れるよ',
  version: 'ゲームが新しくなりました。ページを読み込み直してね',
  notHost: 'これは部屋を作った人だけができます',
  badMessage: 'うまく送れませんでした。もう一度ためしてね',
  unsupported: 'これはまだできません',
  state: 'いまはできません',
  tooFew: '走る人が2人以上（CPU・ゴーストもふくむ）で始められます',
  closed: '部屋が閉じました。もう一度ためしてね',
  origin: 'このページからは対戦できません',
  locked: 'この部屋は締め切られています',
  watchLate: 'この部屋は、対戦が始まってからの観戦を受け付けていません', // 仮の文。許すかどうかはスタート前にホストが決める（ユーザー決定 2026-12-08）
  tooMany: '少し待ってから、もう一度ためしてね',
  otherTab: 'ほかのタブで並んでいます。そのタブで遊んでね',
  human: 'うまく確認できませんでした。もう一度ためしてね',
  ticket: 'もう一度ならび直してね',
};

export type ClientMsg =
  | {
      type: 'hello';
      proto: number;
      ver: string;
      animal: AnimalId | null;
      key?: string;
      hostKey?: string;
      dev?: DevPrefs;
      role?: Role;
      /** 名前なしの端末の鍵（ランクマッチ。サーバーが発行して署名したもの。16.2④） */
      device?: string;
      /** ランクマッチの部屋に入る券（待ち行列の受付が発行。部屋・端末・期限つき） */
      ticket?: string;
      /** Turnstile（人か機械かの確認）の答え。ランクマッチの受付で確かめる */
      human?: string;
    }
  /** 待合室で走る／観戦を切り替える（スタート前だけ） */
  | { type: 'role'; role: Role }
  | { type: 'ping'; c: number }
  | { type: 'animal'; animal: AnimalId | null }
  | { type: 'addBot'; bot: BotSpec }
  | { type: 'removeBot'; member: number }
  | { type: 'start' }
  | { type: 'input'; seq: number; t: number; lane: Lane }
  | { type: 'again' }
  | { type: 'leave' }
  /** ホスト：部屋を締め切る／開ける（16.3） */
  | { type: 'lock'; on: boolean }
  /** ホスト：対戦中・結果のときに観戦席として途中から入るのを許す／許さない（16.3） */
  | { type: 'watchLate'; on: boolean }
  /** サーバーの sping への返事（回線の往復時間をサーバーで計る。16.2①） */
  | { type: 'spong'; s: number };

export type ServerMsg =
  | { type: 'welcome'; member: number; key: string; room: RoomInfo }
  | { type: 'room'; room: RoomInfo }
  | { type: 'pong'; c: number; s: number }
  /** 対戦が始まる。gates は最初に配るゲート（0 から。'start' の時点で gate(0) が読める） */
  | { type: 'start'; match: MatchInfo; gates: GateContent[] }
  /** 配るゲートの追加（その人の位置で、見え始めより gateLead ゲート早く。番号順・重ならない。19章） */
  | { type: 'gates'; add: GateContent[] }
  /** 対戦が終わったので、コース全体のシード（結果・記録用。end のあとに届く。再接続でも終わっていれば届く） */
  | { type: 'course'; seed: number }
  | { type: 'ev'; events: OnlineEvent[] }
  | { type: 'snap'; t: number; views: PlayerView[] }
  | { type: 'adjust'; seq: number; t: number | null }
  /**
   * 遅らせた相手の様子（laneShowOut / laneShowRunning が 'delayed' の人だけに届く）。t は対戦の時計で、今より delay 以上前。
   * views は snap と同じ形、x は席ごとの横位置 0..1（自分の席は null。まだ走っている人が通っていないゲートの手前で止めてある）
   */
  | { type: 'lag'; t: number; delay: number; views: PlayerView[]; x: (number | null)[] }
  /**
   * 対戦が終わったとき、遅らせて見ている人に残りの様子をまとめて送る（end のできごとより先に届く）。
   * ブラウザは遅らせた時刻が end に追いつくまで v.lagging を true のままにする（最後の約10秒も見られる）
   */
  | { type: 'lagTail'; delay: number; snaps: { t: number; views: PlayerView[]; x: (number | null)[] }[] }
  /** 相手のレーン（追加分。再接続したら最初から送り直す） */
  | { type: 'lanes'; add: LaneMark[] }
  /** 伏せていた席の中身を明かす（ランクマッチの結果。end のできごとの直前に届く） */
  | { type: 'reveal'; tags: SeatTag[] }
  /** 再接続：gates はこれまで配ったぶん全部（0 から） */
  | { type: 'sync'; match: MatchInfo; gates: GateContent[]; inputs: (InputRecord & { seq: number })[]; nextSeq: number; events: OnlineEvent[]; state: RoomState }
  | { type: 'error'; code: ErrorCode; msg: string }
  /** ランクマッチの受付から：この部屋につなぎ直す（16.4）。device は端末の鍵（新しく発行したとき・持っていたもの） */
  | { type: 'goto'; room: string; ticket: string; device: string }
  /** 回線の往復時間を計る（すぐ spong を返す） */
  | { type: 'sping'; s: number };

/** 部屋を作る（POST /api/online/rooms）の返事 */
export interface CreateRoomResponse {
  code: string;
  hostKey: string;
}

// ---- 受け取ったメッセージの点検（サーバーはブラウザからの入力を信用しない） ----

const MAX_MSG_CHARS = 4000; // Turnstile の答え（最大2048文字）が入る hello のため
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const isKey = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-zA-Z_-]{8,64}$/.test(v);
/** 署名つきの文字列（端末の鍵・入る券） */
const isToken = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-zA-Z_.-]{8,200}$/.test(v);

export function isAnimal(v: unknown): v is AnimalId {
  return typeof v === 'string' && (ANIMAL_IDS as readonly string[]).includes(v);
}

function parseBot(v: unknown): BotSpec | null {
  if (!isObj(v)) return null;
  if (v.kind === 'cpu') {
    if (v.level === undefined) return { kind: 'cpu' };
    return typeof v.level === 'string' && (CPU_LEVELS as readonly string[]).includes(v.level) ? { kind: 'cpu', level: v.level as CpuLevel } : null;
  }
  if (v.kind === 'ghost') {
    if (v.ghostId === undefined) return { kind: 'ghost' };
    return typeof v.ghostId === 'string' && v.ghostId.length > 0 && v.ghostId.length <= 64 ? { kind: 'ghost', ghostId: v.ghostId } : null;
  }
  return null;
}

/** ブラウザ → サーバーのメッセージを点検する。形が正しくなければ null */
export function parseClientMsg(raw: unknown): ClientMsg | null {
  if (typeof raw !== 'string' || raw.length > MAX_MSG_CHARS) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(v)) return null;
  switch (v.type) {
    case 'hello': {
      if (!isInt(v.proto) || typeof v.ver !== 'string' || v.ver.length > 64) return null;
      const animal = v.animal === null || v.animal === undefined ? null : isAnimal(v.animal) ? v.animal : undefined;
      if (animal === undefined) return null;
      if (v.key !== undefined && !isKey(v.key)) return null;
      if (v.hostKey !== undefined && !isKey(v.hostKey)) return null;
      const m: ClientMsg = { type: 'hello', proto: v.proto, ver: v.ver, animal };
      if (v.key !== undefined) m.key = v.key as string;
      if (v.hostKey !== undefined) m.hostKey = v.hostKey as string;
      if (v.role !== undefined && v.role !== 'play' && v.role !== 'watch') return null;
      if (v.role !== undefined) m.role = v.role;
      if (v.device !== undefined && !isToken(v.device)) return null;
      if (v.ticket !== undefined && !isToken(v.ticket)) return null;
      if (v.human !== undefined && (typeof v.human !== 'string' || v.human.length === 0 || v.human.length > 2048)) return null;
      if (v.device !== undefined) m.device = v.device;
      if (v.ticket !== undefined) m.ticket = v.ticket;
      if (v.human !== undefined) m.human = v.human as string;
      const dev = v.dev === undefined ? null : parseDevPrefs(v.dev);
      if (dev && Object.keys(dev).length > 0) m.dev = dev;
      return m;
    }
    case 'ping':
      return typeof v.c === 'number' && Number.isFinite(v.c) ? { type: 'ping', c: v.c } : null;
    case 'animal': {
      if (v.animal === null) return { type: 'animal', animal: null };
      return isAnimal(v.animal) ? { type: 'animal', animal: v.animal } : null;
    }
    case 'addBot': {
      const bot = parseBot(v.bot);
      return bot ? { type: 'addBot', bot } : null;
    }
    case 'role':
      return v.role === 'play' || v.role === 'watch' ? { type: 'role', role: v.role } : null;
    case 'removeBot':
      return isInt(v.member) && v.member >= 0 ? { type: 'removeBot', member: v.member } : null;
    case 'input':
      if (!isInt(v.seq) || v.seq < 0 || !isInt(v.t) || (v.lane !== 0 && v.lane !== 1)) return null;
      return { type: 'input', seq: v.seq, t: v.t, lane: v.lane };
    case 'lock':
    case 'watchLate':
      return typeof v.on === 'boolean' ? { type: v.type, on: v.on } : null;
    case 'spong':
      return typeof v.s === 'number' && Number.isFinite(v.s) ? { type: 'spong', s: v.s } : null;
    case 'start':
    case 'again':
    case 'leave':
      return { type: v.type };
    default:
      return null;
  }
}

/** サーバー → ブラウザ。サーバーは信頼するので種類だけ見る */
export function parseServerMsg(raw: unknown): ServerMsg | null {
  if (typeof raw !== 'string') return null;
  try {
    const v = JSON.parse(raw) as unknown;
    return isObj(v) && typeof v.type === 'string' ? (v as unknown as ServerMsg) : null;
  } catch {
    return null;
  }
}

/** 合言葉の形（数字 n 桁） */
export function isRoomCode(s: unknown, length: number): s is string {
  return typeof s === 'string' && s.length === length && /^[0-9]+$/.test(s);
}
