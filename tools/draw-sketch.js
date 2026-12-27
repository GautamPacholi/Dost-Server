// Draws the hand-sketched background: node tools/draw-sketch.js  ->  ui/sketch.svg
// All characters are our own blocky doodles, not Minecraft's artwork.
const fs = require('fs'), path = require('path');
let seed = 11;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const j = (a) => (rnd() - 0.5) * 2 * a;
const n = (v) => +v.toFixed(1);
const out = [];
const add = (d, w = 2.2, o = 1) => out.push(`<path d="${d}" stroke-width="${w}"${o < 1 ? ` opacity="${o}"` : ''}/>`);

// A pencil line: slightly bent, overshoots a little, and drawn twice.
function line(x1, y1, x2, y2, w = 2.2) {
  const L = Math.hypot(x2 - x1, y2 - y1) || 1, b = Math.min(2.4, L * 0.02), k = Math.min(3, L * 0.03);
  const ux = (x2 - x1) / L, uy = (y2 - y1) / L;
  for (let i = 0; i < 2; i++) {
    const o = i ? 1.1 : 0.5;
    add(`M${n(x1 - ux * k * rnd() + j(o))} ${n(y1 - uy * k * rnd() + j(o))}Q${n((x1 + x2) / 2 - uy * j(b))} ${n((y1 + y2) / 2 + ux * j(b))} ${n(x2 + ux * k * rnd() + j(o))} ${n(y2 + uy * k * rnd() + j(o))}`, i ? w * 0.55 : w, i ? 0.6 : 1);
  }
}
const poly = (p, w) => p.forEach((a, i) => { const b = p[(i + 1) % p.length]; line(a[0], a[1], b[0], b[1], w); });
const fill = (p, c, o = 1) => out.push(`<path d="M${p.map((q) => q.map(n).join(' ')).join('L')}Z" fill="${c}" stroke="none" opacity="${o}"/>`);
// Pencil shading inside a four-sided face.
function shade(p, count, w = 1.1) {
  const at = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  for (let i = 1; i < count; i++) {
    const t = i / count + j(0.012), a = at(p[0], p[3], t), b = at(p[1], p[2], Math.max(0, t - 0.09));
    add(`M${n(a[0])} ${n(a[1])}L${n(b[0])} ${n(b[1])}`, w, 0.55);
  }
}
// A box seen from the front, slightly from above and from the right.
function box(x, y, w, h, d, { shades = Math.max(3, Math.round(h / 8)), lw = 2.2, paper = '#fff' } = {}) {
  const dx = d * 0.8, dy = d * 0.5;
  const front = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  const top = [[x, y], [x + dx, y - dy], [x + w + dx, y - dy], [x + w, y]];
  const side = [[x + w, y], [x + w + dx, y - dy], [x + w + dx, y + h - dy], [x + w, y + h]];
  [front, top, side].forEach((f) => fill(f, paper));
  shade(side, shades); poly(side, lw); poly(top, lw); poly(front, lw);
}
const dot = (x, y, s) => fill([[x, y], [x + s, y + j(0.5)], [x + s, y + s * 1.25], [x, y + s * 1.25]], '#161412');
const smile = (x, y, w) => add(`M${x} ${y}Q${n(x + w / 2)} ${n(y + w * 0.45)} ${x + w} ${n(y - 1)}`, 2);

function daisy(x, y, r, stem) {
  if (stem) add(`M${x} ${y}Q${x + 5} ${y + stem / 2} ${x + 1} ${y + stem}`, 2);
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4 + j(0.08), c = Math.cos(a), s = Math.sin(a);
    out.push(`<path d="M${n(x + c * r * 0.3)} ${n(y + s * r * 0.3)}Q${n(x + c * r - s * r * 0.45)} ${n(y + s * r + c * r * 0.45)} ${n(x + c * r * 1.15)} ${n(y + s * r * 1.15)}Q${n(x + c * r + s * r * 0.45)} ${n(y + s * r - c * r * 0.45)} ${n(x + c * r * 0.3)} ${n(y + s * r * 0.3)}" fill="#fff" stroke-width="1.5"/>`);
  }
  out.push(`<circle cx="${x}" cy="${y}" r="${n(r * 0.36)}" fill="#F8C02C" stroke-width="1.5"/>`);
}

function person(x, base, { hat, arm }) {
  const hy = base - 218;
  if (arm !== 'up') box(x - 20, base - 142, 20, 66, 14);
  box(x + 2, base - 74, 26, 74, 16); box(x + 30, base - 74, 26, 74, 16);
  box(x, base - 144, 58, 70, 16, { shades: 9 });
  if (arm === 'up') box(x - 36, base - 186, 20, 62, 12); line(x - 16, base - 126, x, base - 118);
  box(x + 60, base - 142, 20, 66, 14);
  box(x - 8, hy, 74, 72, 26, { shades: 9 });
  // face
  dot(x + 8, hy + 32, 7); dot(x + 40, hy + 32, 7); smile(x + 17, hy + 52, 22);
  if (hat === 'cap') { box(x - 11, hy - 12, 80, 22, 28, { shades: 4 }); line(x - 16, hy + 11, x + 44, hy + 11, 3); daisy(x + 28, hy - 1, 9); }
  else { // zig-zag hair
    let p = [x - 8, hy + 18];
    for (let i = 1; i <= 8; i++) { const q = [x - 8 + i * 9.25, hy + (i % 2 ? 9 : 19)]; line(...p, ...q, 1.8); p = q; }
    for (let i = 0; i < 9; i++) line(x - 4 + i * 8, hy + 2, x - 6 + i * 8, hy + 10, 1);
  }
  line(x, base - 86, x + 58, base - 86, 1.8); // belt
}
function pickaxe(x, y) {
  line(x, y, x + 62, y - 92, 2.4); line(x + 7, y + 4, x + 69, y - 88, 2.4); line(x, y, x + 7, y + 4);
  add(`M${x + 24} ${y - 112}Q${x + 74} ${y - 112} ${x + 104} ${y - 52}Q${x + 72} ${y - 88} ${x + 24} ${y - 112}Z`, 2.4);
}
function sheep(x, base) {
  for (const lx of [8, 74]) box(x + lx, base - 26, 13, 26, 9);
  box(x, base - 78, 96, 54, 30, { shades: 7 });
  for (let i = 0; i < 11; i++) { const a = x + 10 + (i % 4) * 22 + j(4), b = base - 66 + Math.floor(i / 4) * 15 + j(3); add(`M${n(a)} ${n(b)}q4 -7 8 0q4 -6 8 1`, 1.4); }
  box(x - 26, base - 98, 40, 40, 18, { shades: 6 });
  dot(x - 20, base - 84, 5.5); dot(x + 1, base - 84, 5.5); smile(x - 12, base - 68, 11);
}
function tree(x, base) {
  box(x + 38, base - 92, 26, 92, 14); for (let i = 0; i < 4; i++) line(x + 45 + (i % 2) * 9, base - 78 + i * 18, x + 45 + (i % 2) * 9, base - 66 + i * 18, 1.2);
  box(x - 8, base - 166, 116, 78, 36, { shades: 10 }); box(x + 20, base - 216, 62, 50, 26, { shades: 6 });
  for (let i = 0; i < 16; i++) { const a = x + 4 + rnd() * 88, b = base - 152 + rnd() * 52; add(`M${n(a)} ${n(b)}l6 0l0 6`, 1.2, 0.7); }
}
function grass(x, base) { add(`M${n(x)} ${base}q-2 -9 -6 -13M${n(x + 2)} ${base}q0 -10 1 -17M${n(x + 4)} ${base}q3 -8 7 -11`, 1.6); }
function cloud(x, y, s) { poly([[x, y], [x + 26 * s, y], [x + 26 * s, y - 18 * s], [x + 74 * s, y - 18 * s], [x + 74 * s, y - 5 * s], [x + 108 * s, y - 5 * s], [x + 108 * s, y + 16 * s], [x, y + 16 * s]], 1.6); }

const G = 372; // ground line
// far away: hills, sun, clouds
for (const p of [[[330, G - 60], [380, G - 60], [380, G - 104], [428, G - 104], [428, G - 146], [500, G - 146], [500, G - 96], [552, G - 96], [552, G - 52], [610, G - 52]]]) for (let i = 0; i < p.length - 1; i++) line(...p[i], ...p[i + 1], 1.4);
fill([[850, 60], [900, 60], [900, 110], [850, 110]], '#F8C02C', 0.75); poly([[850, 60], [900, 60], [900, 110], [850, 110]], 2);
for (const [a, b, c, d] of [[585, 46, 585, 30], [585, 124, 585, 140], [546, 85, 530, 85], [624, 85, 640, 85], [550, 50, 540, 40], [620, 50, 630, 40], [550, 120, 540, 130], [620, 120, 630, 130]]) line(a + 290, b, c + 290, d, 1.8);
cloud(690, 60, 0.95);
// ground and blocks under it
line(0, G, 1000, G, 2.6);
for (let r = 0; r < 2; r++) for (let x = r ? -30 : 0; x < 1000; x += 62) { line(x, G + 1 + r * 34, x, G + 34 + r * 34, 1.4); if (rnd() > 0.55) for (let k = 0; k < 3; k++) add(`M${n(x + 12 + rnd() * 34)} ${n(G + 9 + r * 34 + rnd() * 16)}l5 0`, 1.2, 0.6); }
line(0, G + 35, 1000, G + 35, 1.6);
tree(36, G); person(236, G, { hat: 'cap', arm: 'up' }); daisy(208, G - 222, 17, 34);
sheep(452, G); person(652, G, {}); pickaxe(722, G - 70);
box(850, G - 54, 54, 54, 26, { shades: 7 }); box(918, G - 54, 54, 54, 26, { shades: 7 }); box(884, G - 108, 54, 54, 26, { shades: 7 });
daisy(394, G - 26, 9, 26); daisy(826, G - 20, 8, 20);
for (const x of [18, 176, 204, 412, 600, 628, 800, 838, 988]) grass(x, G);

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 440" fill="none" stroke="#161412" stroke-linecap="round" stroke-linejoin="round">${out.join('')}</svg>\n`;
fs.writeFileSync(path.join(__dirname, '..', 'ui', 'sketch.svg'), svg);
console.log('ui/sketch.svg', Math.round(svg.length / 1024) + ' KB');
