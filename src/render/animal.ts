import { animalDesign, type AnimalDesign, type AnimalId } from './animals.ts';

/**
 * 動物の描画（円の組み合わせ）。プレイ中は後ろ姿（2.5D で奥へ走る）、選択画面・結果画面は正面。
 * 位置は game.mover.xAt(t) から決まり、ここは見た目だけ。種類は animals.ts。
 */
export interface AnimalPose {
  /** 横移動の向き（-1..1、移動中だけ傾ける） */
  lean: number;
  barrier: number;
  barrierMax: number;
  /** 被弾の点滅（0..1） */
  hurt: number;
  /** 正解のはずみ（0..1） */
  joy: number;
  /** 止まっている（終了・一時停止） */
  still: boolean;
  /** 向き（既定は後ろ姿） */
  facing?: 'back' | 'front';
  /** 足踏み（ミス後の停止中。前へは進まず、ゆっくり足だけ動かす） */
  tread?: boolean;
}

const BLUSH = 'rgba(255,140,170,0.55)';
const EYE = '#2b1a10';

type Ctx = CanvasRenderingContext2D;

function ellipse(ctx: Ctx, x: number, y: number, rx: number, ry: number, rot = 0): void {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2);
}

function blob(ctx: Ctx, fill: string, stroke: boolean): void {
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) ctx.stroke();
}

/** 耳（頭の後ろに描く）。s = -1 左 / 1 右 */
function drawEar(ctx: Ctx, d: AnimalDesign, s: number, hy: number, r: number): void {
  const k = d.earScale ?? 1;
  const col = d.earColor ?? d.head ?? d.fur;
  switch (d.ear) {
    case 'pointy': {
      const shape = () => {
        ctx.beginPath();
        ctx.moveTo(s * r * 0.62, hy - r * 0.1);
        ctx.quadraticCurveTo(s * r * (0.62 + 0.1 * k), hy - r * (0.2 + 0.75 * k), s * r * 0.26, hy - r * (0.3 + 0.32 * k));
        ctx.closePath();
      };
      shape();
      ctx.fillStyle = col;
      ctx.fill();
      if (d.earTip) {
        ctx.save();
        shape();
        ctx.clip();
        ctx.fillStyle = d.earTip;
        ctx.fillRect(-r * 2, hy - r * 3, r * 4, r * (3 - 0.5 * k));
        ctx.restore();
      }
      shape();
      ctx.stroke();
      if (d.earInner) {
        ctx.beginPath();
        ctx.moveTo(s * r * 0.55, hy - r * 0.25);
        ctx.quadraticCurveTo(s * r * (0.55 + 0.07 * k), hy - r * (0.25 + 0.5 * k), s * r * 0.36, hy - r * (0.35 + 0.2 * k));
        ctx.closePath();
        blob(ctx, d.earInner, false);
      }
      break;
    }
    case 'round': {
      const er = r * 0.23 * k;
      const ex = s * r * (0.48 - 0.06 * (1 - k));
      const ey = hy - r * (0.5 - 0.08 * (1 - k));
      ellipse(ctx, ex, ey, er, er);
      blob(ctx, col, true);
      if (d.earInner) {
        ellipse(ctx, ex, ey, er * 0.5, er * 0.5);
        blob(ctx, d.earInner, false);
      }
      break;
    }
    case 'long': {
      const rot = s * 0.16;
      ellipse(ctx, s * r * 0.27, hy - r * 0.92, r * 0.17, r * 0.46, rot);
      blob(ctx, col, true);
      if (d.earInner) {
        ellipse(ctx, s * r * 0.27, hy - r * 0.9, r * 0.08, r * 0.33, rot);
        blob(ctx, d.earInner, false);
      }
      break;
    }
    case 'floppy': {
      ctx.beginPath();
      // 外へたれる三角（先が下を向く）
      ctx.moveTo(s * r * 0.12, hy - r * 0.62);
      ctx.quadraticCurveTo(s * r * 0.7, hy - r * 0.92, s * r * 0.86, hy - r * 0.22);
      ctx.quadraticCurveTo(s * r * 0.6, hy - r * 0.36, s * r * 0.5, hy - r * 0.3);
      ctx.closePath();
      blob(ctx, col, true);
      break;
    }
    case 'side': {
      const rot = s * 0.35;
      ellipse(ctx, s * r * 0.74, hy - r * 0.06, r * 0.25, r * 0.11, rot);
      blob(ctx, col, true);
      if (d.earInner) {
        ellipse(ctx, s * r * 0.76, hy - r * 0.06, r * 0.14, r * 0.05, rot);
        blob(ctx, d.earInner, false);
      }
      break;
    }
    case 'bumps': {
      ellipse(ctx, s * r * 0.33, hy - r * 0.5, r * 0.25, r * 0.25);
      blob(ctx, col, true);
      break;
    }
    case 'none':
      break;
  }
}

/** しっぽ。後ろ姿はからだの上（手前）、正面はからだの後ろ（横からのぞく） */
function drawTail(ctx: Ctx, d: AnimalDesign, r: number, wag: number, front: boolean): void {
  const col = d.tailColor ?? d.fur;
  ctx.save();
  if (front) {
    if (d.tail !== 'long' && d.tail !== 'fluffy') {
      ctx.restore();
      return;
    }
    ctx.translate(r * 0.62, r * 0.5);
    ctx.rotate(0.35 + wag * 0.4);
  } else {
    ctx.translate(0, r * 0.42);
    ctx.rotate(wag);
  }
  switch (d.tail) {
    case 'curl': {
      ellipse(ctx, 0, 0, r * 0.26, r * 0.26);
      blob(ctx, d.light, true);
      ctx.strokeStyle = d.dark;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.12, 0.5, Math.PI * 1.7);
      ctx.stroke();
      break;
    }
    case 'long': {
      const path = () => {
        ctx.beginPath();
        ctx.moveTo(0, r * 0.05);
        ctx.quadraticCurveTo(r * 0.55, -r * 0.05, r * 0.42, -r * 0.62);
      };
      ctx.lineCap = 'round';
      path();
      ctx.lineWidth = r * 0.24;
      ctx.strokeStyle = d.outline;
      ctx.stroke();
      path();
      ctx.lineWidth = r * 0.14;
      ctx.strokeStyle = col;
      ctx.stroke();
      // 先だけ濃い
      ctx.beginPath();
      ctx.moveTo(r * 0.47, -r * 0.42);
      ctx.lineTo(r * 0.42, -r * 0.62);
      ctx.strokeStyle = d.dark;
      ctx.stroke();
      break;
    }
    case 'puff': {
      ellipse(ctx, 0, 0, r * 0.22, r * 0.22);
      blob(ctx, d.light, true);
      break;
    }
    case 'stub': {
      ellipse(ctx, 0, r * 0.02, r * 0.15, r * 0.13);
      blob(ctx, col, true);
      break;
    }
    case 'fluffy': {
      const rot = 0.55;
      const shape = () => ellipse(ctx, r * 0.16, -r * 0.22, r * 0.27, r * 0.5, rot);
      shape();
      ctx.fillStyle = col;
      ctx.fill();
      ctx.save();
      shape();
      ctx.clip();
      ellipse(ctx, r * 0.16 + Math.sin(rot) * r * 0.48, -r * 0.22 - Math.cos(rot) * r * 0.48, r * 0.26, r * 0.26);
      ctx.fillStyle = d.light;
      ctx.fill();
      ctx.restore();
      shape();
      ctx.stroke();
      break;
    }
    case 'pig': {
      ctx.strokeStyle = d.dark;
      ctx.lineWidth = Math.max(1.5, r * 0.08);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.1, Math.PI * 0.2, Math.PI * 1.9);
      ctx.arc(r * 0.06, -r * 0.03, r * 0.17, Math.PI * 1.9, Math.PI * 1.2, true);
      ctx.stroke();
      break;
    }
    case 'none':
      break;
  }
  ctx.restore();
}

/** からだの模様（からだの形で切り抜く） */
function drawBodyPattern(ctx: Ctx, d: AnimalDesign, r: number, front: boolean): void {
  if (!d.pattern) return;
  ctx.save();
  ellipse(ctx, 0, r * 0.25, r * 0.9, r * 0.78);
  ctx.clip();
  switch (d.pattern) {
    case 'saddle':
      ellipse(ctx, 0, -r * 0.08, r * 0.95, r * 0.6);
      ctx.fillStyle = d.fur;
      ctx.fill();
      break;
    case 'panda':
      ellipse(ctx, 0, -r * 0.12, r * 1.0, r * 0.3);
      ctx.fillStyle = d.dark;
      ctx.fill();
      break;
    case 'stripes':
      if (!front) {
        ctx.strokeStyle = d.dark;
        ctx.lineWidth = r * 0.1;
        ctx.lineCap = 'round';
        for (const i of [-1, 0, 1]) {
          ctx.beginPath();
          ctx.moveTo(i * r * 0.36, -r * 0.2);
          ctx.quadraticCurveTo(i * r * 0.42, r * 0.05, i * r * 0.3, r * 0.22);
          ctx.stroke();
        }
      }
      break;
    case 'spots':
      if (!front) {
        ctx.fillStyle = d.dark;
        for (const [sx, sy, sr] of [
          [-0.38, 0.05, 0.13],
          [0.32, 0.28, 0.11],
          [0.08, -0.12, 0.08],
          [-0.12, 0.42, 0.07],
        ] as const) {
          ellipse(ctx, sx * r, sy * r, sr * r, sr * r);
          ctx.fill();
        }
      }
      break;
  }
  ctx.restore();
  // 輪郭を描き直す
  ellipse(ctx, 0, r * 0.25, r * 0.9, r * 0.78);
  ctx.stroke();
}

function drawBody(ctx: Ctx, d: AnimalDesign, r: number): void {
  if (d.body === 'wool') {
    // もこもこ：外周の小さな丸 → 内側を塗りつぶして中の線を消す
    const n = 12;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      ellipse(ctx, Math.cos(a) * r * 0.74, r * 0.25 + Math.sin(a) * r * 0.62, r * 0.24, r * 0.24);
      blob(ctx, d.fur, true);
    }
    ellipse(ctx, 0, r * 0.25, r * 0.78, r * 0.66);
    ctx.fillStyle = d.fur;
    ctx.fill();
    return;
  }
  ellipse(ctx, 0, r * 0.25, r * 0.9, r * 0.78);
  blob(ctx, d.pattern === 'saddle' ? d.light : d.fur, true);
}

function drawTopper(ctx: Ctx, d: AnimalDesign, hy: number, r: number): void {
  if (d.topper === 'wool') {
    for (const [sx, sy] of [
      [-0.34, -0.46],
      [0.34, -0.46],
      [-0.14, -0.6],
      [0.14, -0.6],
    ] as const) {
      ellipse(ctx, sx * r, hy + sy * r, r * 0.21, r * 0.21);
      blob(ctx, d.fur, true);
    }
  } else if (d.topper === 'tuft') {
    ctx.fillStyle = d.fur;
    for (const a of [-0.45, 0, 0.45]) {
      ctx.save();
      ctx.translate(0, hy - r * 0.62);
      ctx.rotate(a);
      ellipse(ctx, 0, -r * 0.14, r * 0.07, r * 0.17);
      blob(ctx, d.fur, true);
      ctx.restore();
    }
  }
}

/** 正面の顔 */
function drawFace(ctx: Ctx, d: AnimalDesign, hy: number, r: number): void {
  const lw = ctx.lineWidth;
  if (d.faceMask) {
    ctx.fillStyle = d.faceMask;
    ellipse(ctx, -r * 0.2, hy + r * 0.02, r * 0.3, r * 0.34);
    ctx.fill();
    ellipse(ctx, r * 0.2, hy + r * 0.02, r * 0.3, r * 0.34);
    ctx.fill();
    ellipse(ctx, 0, hy + r * 0.24, r * 0.4, r * 0.3);
    ctx.fill();
  }
  if (d.eyePatch) {
    ctx.fillStyle = d.eyePatch;
    for (const s of [-1, 1]) {
      ellipse(ctx, s * r * 0.26, hy + r * 0.03, r * 0.14, r * 0.19, s * -0.55);
      ctx.fill();
    }
  }
  // ほっぺ
  ctx.fillStyle = BLUSH;
  for (const s of [-1, 1]) {
    ellipse(ctx, s * r * 0.44, hy + r * 0.2, r * 0.12, r * 0.075);
    ctx.fill();
  }
  // 目
  const eyeY = d.ear === 'bumps' ? hy - r * 0.5 : hy;
  const eyeX = d.ear === 'bumps' ? 0.33 : 0.25;
  for (const s of [-1, 1]) {
    if (d.ear === 'bumps') {
      ellipse(ctx, s * r * eyeX, eyeY, r * 0.16, r * 0.16);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
    }
    ellipse(ctx, s * r * eyeX, eyeY + (d.ear === 'bumps' ? r * 0.02 : 0), r * 0.078, r * 0.09);
    ctx.fillStyle = EYE;
    ctx.fill();
    ellipse(ctx, s * r * eyeX + r * 0.025, eyeY - r * 0.03, r * 0.03, r * 0.03);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  }
  // 口まわり
  const mouth = (y: number) => {
    ctx.strokeStyle = EYE;
    ctx.lineWidth = Math.max(1, r * 0.045);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(-r * 0.055, y, r * 0.055, 0.1 * Math.PI, 0.9 * Math.PI);
    ctx.moveTo(r * 0.11, y);
    ctx.arc(r * 0.055, y, r * 0.055, 0.1 * Math.PI, 0.9 * Math.PI);
    ctx.stroke();
  };
  const nose = (y: number, col: string, w = 0.075) => {
    ellipse(ctx, 0, y, r * w, r * w * 0.7);
    ctx.fillStyle = col;
    ctx.fill();
  };
  switch (d.muzzle) {
    case 'muzzle':
      ellipse(ctx, 0, hy + r * 0.25, r * 0.27, r * 0.19);
      ctx.fillStyle = d.light;
      ctx.fill();
      nose(hy + r * 0.17, EYE);
      mouth(hy + r * 0.25);
      break;
    case 'whisker':
    case 'nose':
      nose(hy + r * 0.17, d.muzzle === 'whisker' ? '#ff8fa8' : EYE, 0.06);
      mouth(hy + r * 0.23);
      if (d.muzzle === 'whisker') {
        ctx.strokeStyle = d.outline;
        ctx.lineWidth = Math.max(1, r * 0.03);
        for (const s of [-1, 1]) {
          for (const dy of [-0.03, 0.05]) {
            ctx.beginPath();
            ctx.moveTo(s * r * 0.3, hy + r * (0.2 + dy));
            ctx.lineTo(s * r * 0.58, hy + r * (0.17 + dy * 2));
            ctx.stroke();
          }
        }
      }
      break;
    case 'beak':
      ctx.beginPath();
      ctx.moveTo(-r * 0.13, hy + r * 0.17);
      ctx.lineTo(0, hy + r * 0.09);
      ctx.lineTo(r * 0.13, hy + r * 0.17);
      ctx.lineTo(0, hy + r * 0.3);
      ctx.closePath();
      ctx.fillStyle = d.beak ?? '#ffa23a';
      ctx.fill();
      ctx.lineWidth = lw * 0.7;
      ctx.strokeStyle = d.outline;
      ctx.stroke();
      break;
    case 'snout':
      ellipse(ctx, 0, hy + r * 0.22, r * 0.21, r * 0.15);
      ctx.fillStyle = d.dark;
      ctx.fill();
      ctx.lineWidth = lw * 0.7;
      ctx.strokeStyle = d.outline;
      ctx.stroke();
      ctx.fillStyle = d.outline;
      for (const s of [-1, 1]) {
        ellipse(ctx, s * r * 0.075, hy + r * 0.22, r * 0.035, r * 0.055);
        ctx.fill();
      }
      break;
    case 'smile':
      ctx.strokeStyle = d.outline;
      ctx.lineWidth = Math.max(1, r * 0.05);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(0, hy + r * 0.02, r * 0.3, 0.22 * Math.PI, 0.78 * Math.PI);
      ctx.stroke();
      break;
  }
  ctx.lineWidth = lw;
}

/** 後ろ姿の頭の模様と、横を向いたときに少し見える目 */
function drawBackHead(ctx: Ctx, d: AnimalDesign, hy: number, r: number, lean: number): void {
  if (d.pattern === 'stripes') {
    ctx.save();
    ellipse(ctx, 0, hy, r * 0.68, r * 0.68);
    ctx.clip();
    ctx.strokeStyle = d.dark;
    ctx.lineWidth = r * 0.09;
    ctx.lineCap = 'round';
    for (const i of [-1, 0, 1]) {
      ctx.beginPath();
      ctx.moveTo(i * r * 0.2, hy - r * 0.7);
      ctx.lineTo(i * r * 0.17, hy - r * 0.38);
      ctx.stroke();
    }
    ctx.restore();
  }
  if (Math.abs(lean) > 0.05) {
    const s = Math.sign(lean);
    ellipse(ctx, s * r * 0.52, hy + r * 0.18, r * 0.2, r * 0.16);
    ctx.fillStyle = d.muzzle === 'beak' ? (d.beak ?? '#ffa23a') : d.light;
    ctx.fill();
    ellipse(ctx, s * r * 0.5, hy - r * 0.05, r * 0.07, r * 0.07);
    ctx.fillStyle = EYE;
    ctx.fill();
  }
}

export function drawAnimal(ctx: Ctx, x: number, y: number, r: number, tMs: number, pose: AnimalPose, id: AnimalId = 'shiba'): void {
  const d = animalDesign(id);
  const front = pose.facing === 'front';
  const run = pose.still ? 0 : tMs / (pose.tread ? 190 : 95);
  const bob = pose.still ? 0 : Math.abs(Math.sin(run)) * r * (pose.tread ? 0.05 : 0.12);
  const hop = pose.joy > 0 ? Math.sin(pose.joy * Math.PI) * r * 0.35 : 0;
  const cy = y - r * 0.95 - bob - hop;

  // 影
  ctx.fillStyle = 'rgba(40,30,20,0.22)';
  ellipse(ctx, x, y, r * 0.95 * (1 - hop / (r * 2)), r * 0.28);
  ctx.fill();

  ctx.save();
  ctx.translate(x, cy);
  ctx.rotate(pose.lean * 0.22);
  ctx.lineWidth = Math.max(1.5, r * 0.07);
  ctx.strokeStyle = d.outline;
  ctx.lineJoin = 'round';
  const wag = pose.still ? 0 : Math.sin(tMs / 70) * 0.25;

  if (front) drawTail(ctx, d, r, wag, true);

  // 足（交互に上下）
  const step = Math.sin(run) * r * 0.16;
  for (const [sx, dy] of [
    [-0.42, step],
    [0.42, -step],
  ] as const) {
    ellipse(ctx, sx * r, r * 0.82 + Math.max(0, dy), r * 0.24, r * 0.2);
    blob(ctx, d.feet ?? d.dark, true);
  }

  // 手・ひれ・つばさ（からだの横）
  if (d.arms || d.pattern === 'panda') {
    const flap = pose.still ? 0 : Math.sin(run) * 0.25;
    for (const s of [-1, 1]) {
      ellipse(ctx, s * r * 0.84, r * 0.22, r * 0.19, r * 0.33, s * (0.45 + flap));
      blob(ctx, d.arms ?? d.dark, true);
    }
  }

  drawBody(ctx, d, r);
  drawBodyPattern(ctx, d, r, front);
  if (front && d.belly) {
    ellipse(ctx, 0, r * 0.38, r * 0.55, r * 0.44);
    ctx.fillStyle = d.light;
    ctx.fill();
  }

  // 頭
  const hy = -r * 0.55;
  for (const s of [-1, 1]) drawEar(ctx, d, s, hy, r);
  ellipse(ctx, 0, hy, r * 0.68, r * 0.68);
  blob(ctx, d.head ?? d.fur, true);
  drawTopper(ctx, d, hy, r);

  if (front) drawFace(ctx, d, hy, r);
  else {
    drawBackHead(ctx, d, hy, r, pose.lean);
    drawTail(ctx, d, r, wag, false);
  }

  ctx.restore();

  // バリア（泡）：枚数で濃さと周りの粒の数が変わる
  if (pose.barrier > 0) {
    const br = r * 1.55;
    const by = y - r * 0.95 - hop;
    const a = 0.1 + 0.06 * pose.barrier;
    const grad = ctx.createRadialGradient(x - br * 0.3, by - br * 0.4, br * 0.1, x, by, br);
    grad.addColorStop(0, `rgba(255,255,255,${a + 0.1})`);
    grad.addColorStop(0.7, `rgba(140,225,255,${a})`);
    grad.addColorStop(1, `rgba(90,200,255,${a + 0.15})`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, by, br, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = `rgba(120,215,255,${0.5 + 0.1 * pose.barrier})`;
    ctx.lineWidth = 2;
    ctx.stroke();
    for (let i = 0; i < pose.barrier; i++) {
      const ang = tMs / 600 + (i / pose.barrier) * Math.PI * 2;
      ctx.fillStyle = '#e8fbff';
      ctx.beginPath();
      ctx.arc(x + Math.cos(ang) * br, by + Math.sin(ang) * br * 0.35, Math.max(3, r * 0.1), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (pose.hurt > 0) {
    ctx.fillStyle = `rgba(255,60,60,${pose.hurt * 0.35})`;
    ctx.beginPath();
    ctx.arc(x, cy, r * 1.2, 0, Math.PI * 2);
    ctx.fill();
  }
}

/**
 * 正面の小さな絵（選択画面・結果画面）。canvas の CSS サイズ w×h に合わせて描く（高解像度画面ではくっきり）。
 * id が null なら「おまかせ」の絵（？）。
 */
export function paintAnimalCard(canvas: HTMLCanvasElement, w: number, h: number, id: AnimalId | null): void {
  const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  const c = canvas.getContext('2d');
  if (!c) return;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  // 耳の先まで入る大きさ：全高 ≒ 2.9r（長い耳は 3.2r）、横幅 ≒ 2.5r
  const tall = id ? animalDesign(id).ear === 'long' : false;
  const r = Math.min(w / 2.6, h / (tall ? 3.25 : 3.0));
  if (!id) {
    c.fillStyle = 'rgba(40,30,20,0.18)';
    ellipse(c, w / 2, h - r * 0.3, r * 0.95, r * 0.28);
    c.fill();
    ellipse(c, w / 2, h / 2 + r * 0.05, r * 1.05, r * 1.05);
    c.fillStyle = '#efeaff';
    c.fill();
    c.lineWidth = Math.max(1.5, r * 0.08);
    c.strokeStyle = '#7b6cff';
    c.setLineDash([r * 0.22, r * 0.16]);
    c.stroke();
    c.setLineDash([]);
    c.fillStyle = '#5a4bd8';
    c.font = `900 ${Math.round(r * 1.3)}px "Hiragino Maru Gothic ProN", "BIZ UDPGothic", "Yu Gothic UI", "Meiryo", sans-serif`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText('？', w / 2, h / 2 + r * 0.1);
    return;
  }
  drawAnimal(c, w / 2, h - r * 0.32, r, 0, { lean: 0, barrier: 0, barrierMax: 3, hurt: 0, joy: 0, still: true, facing: 'front' }, id);
}
