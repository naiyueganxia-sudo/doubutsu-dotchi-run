/**
 * 署名（HMAC-SHA256）と、それを使う「名前なしの端末の鍵」「ランクマッチの部屋に入る券」（docs/online-design.md 16.2④・16.4）。
 * 部屋の処理（RoomCore）を同期のまま保つため、SHA-256 を自前で持つ（Workers の crypto.subtle は非同期のため）。
 * 秘密の値は Worker の環境変数 SIGN_SECRET（手元は wrangler.jsonc の仮の値。公開するときは secret にする）。
 */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const enc = new TextEncoder();

/** SHA-256（バイト列 → 32バイト） */
export function sha256(data: Uint8Array): Uint8Array {
  const len = data.length;
  const total = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(total);
  buf.set(data);
  buf[len] = 0x80;
  const bits = len * 8;
  const dv = new DataView(buf.buffer);
  dv.setUint32(total - 8, Math.floor(bits / 0x100000000));
  dv.setUint32(total - 4, bits >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!;
      const b = w[i - 2]!;
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h[0]!, b = h[1]!, c = h[2]!, d = h[3]!, e = h[4]!, f = h[5]!, g = h[6]!, hh = h[7]!;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i]! + w[i]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const mj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + mj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]! + a) >>> 0;
    h[1] = (h[1]! + b) >>> 0;
    h[2] = (h[2]! + c) >>> 0;
    h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0;
    h[5] = (h[5]! + f) >>> 0;
    h[6] = (h[6]! + g) >>> 0;
    h[7] = (h[7]! + hh) >>> 0;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, h[i]!);
  return out;
}

/** HMAC-SHA256（16進） */
export function hmacHex(secret: string, msg: string): string {
  let key: Uint8Array = enc.encode(secret);
  if (key.length > 64) key = sha256(key);
  const k = new Uint8Array(64);
  k.set(key);
  const ipad = new Uint8Array(64);
  const opad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    ipad[i] = k[i]! ^ 0x36;
    opad[i] = k[i]! ^ 0x5c;
  }
  const m = enc.encode(msg);
  const inner = new Uint8Array(64 + m.length);
  inner.set(ipad);
  inner.set(m, 64);
  const ih = sha256(inner);
  const outer = new Uint8Array(96);
  outer.set(opad);
  outer.set(ih, 64);
  return hex(sha256(outer));
}

function hex(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += x.toString(16).padStart(2, '0');
  return s;
}

/** 時間をかけずに比べると、どこまで合っているかが時間で漏れる。長さが同じなら全部比べる */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** 署名の長さ（16進32文字 = 128bit） */
const SIG = 32;

/** 端末の鍵を作る：d1.<id>.<署名>。id は推測されにくい英数字 */
export function makeDeviceKey(secret: string, id: string): string {
  return `d1.${id}.${hmacHex(secret, `device:${id}`).slice(0, SIG)}`;
}

/** 端末の鍵を確かめる。正しければ id、だめなら null */
export function checkDeviceKey(secret: string, key: string | undefined): string | null {
  if (!secret || !key) return null;
  const m = /^d1\.([0-9a-zA-Z]{8,64})\.([0-9a-f]+)$/.exec(key);
  if (!m) return null;
  return same(m[2]!, hmacHex(secret, `device:${m[1]}`).slice(0, SIG)) ? m[1]! : null;
}

/** ランクマッチの部屋に入る券：t1.<部屋>.<端末>.<期限（36進）>.<署名> */
export function makeTicket(secret: string, room: string, device: string, exp: number): string {
  const e = Math.floor(exp).toString(36);
  return `t1.${room}.${device}.${e}.${hmacHex(secret, `ticket:${room}:${device}:${e}`).slice(0, SIG)}`;
}

/** 券を確かめる（この部屋あて・期限内・署名が合う）。正しければ端末の id、だめなら null */
export function checkTicket(secret: string, ticket: string | undefined, room: string, now: number): string | null {
  if (!secret || !ticket) return null;
  const m = /^t1\.([0-9A-Za-z]{1,40})\.([0-9a-zA-Z]{8,64})\.([0-9a-z]{1,12})\.([0-9a-f]+)$/.exec(ticket);
  if (!m || m[1] !== room) return null;
  if (parseInt(m[3]!, 36) < now) return null;
  return same(m[4]!, hmacHex(secret, `ticket:${m[1]}:${m[2]}:${m[3]}`).slice(0, SIG)) ? m[2]! : null;
}
