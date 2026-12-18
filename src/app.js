import { load, save, watchSaveProblem, hosted } from './storage.js'

// Labels the cells of tables with class "stack" so they read as cards on a phone.
new MutationObserver(() => {
  for (const c of document.querySelectorAll('.stack td:not([data-l])')) {
    let i = 0,
      p = c
    while ((p = p.previousElementSibling)) i += p.colSpan
    c.dataset.l = c.closest('table').rows[0].cells[i]?.textContent || ''
  }
}).observe(document, { childList: true, subtree: true })

const $ = (s) => document.querySelector(s)
const uid = () => Math.random().toString(36).slice(2, 9)
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const okHex = (c) => (/^#[0-9a-f]{6}$/i.test(c || '') ? c.toLowerCase() : '#cccccc')
const lum = (h) => {
  h = okHex(h)
  return [1, 3, 5]
    .map((i) => parseInt(h.substr(i, 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((a, c, i) => a + c * [0.2126, 0.7152, 0.0722][i], 0)
}
const ct = (h) => (lum(h) > 0.3 ? '#1d1a16' : '#ffffff')
const sarea = (pts) =>
  pts.reduce((a, p, i) => {
    const q = pts[(i + 1) % pts.length]
    return a + p[0] * q[1] - q[0] * p[1]
  }, 0) / 2
const parea = (pts) => Math.abs(sarea(pts))
const r1 = (v) => Math.round(v * 10) / 10
const area = (m) => parea(m.pts) / 10000
const bb = (pts) => {
  const xs = pts.map((p) => p[0]),
    ys = pts.map((p) => p[1]),
    x = Math.min(...xs),
    y = Math.min(...ys)
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }
}
const pip = (x, y, pts) => {
  let c = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i],
      [xj, yj] = pts[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c
  }
  return c
}
const dseg = (x, y, a, b) => {
  const dx = b[0] - a[0],
    dy = b[1] - a[1],
    L = dx * dx + dy * dy,
    t = L ? clamp(((x - a[0]) * dx + (y - a[1]) * dy) / L, 0, 1) : 0
  return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy)
}
const edges = (pts) => pts.map((p, i) => [p, pts[(i + 1) % pts.length]])
const P2 = (pts) => pts.map((p) => p.join(',')).join(' ')
// A room's walls: index k, ends a and b, direction d, outward normal n, length L, middle c.
function roomWalls(pts) {
  const s = Math.sign(sarea(pts)) || 1,
    W = []
  pts.forEach((a, k) => {
    const b = pts[(k + 1) % pts.length],
      L = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (L < 1) return
    const d = [(b[0] - a[0]) / L, (b[1] - a[1]) / L]
    W.push({ k, a, b, d, n: [d[1] * s, -d[0] * s], L, c: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] })
  })
  return W
}
// How two parallel walls lie: the gap between their lines, how far they overlap along
// their length (negative: that far apart) and whether they face each other.
function wallPair(p, q) {
  if (Math.abs(p.d[0] * q.d[1] - p.d[1] * q.d[0]) > 0.01) return null
  const pr = (v) => v[0] * p.d[0] + v[1] * p.d[1],
    [a0, a1] = [pr(p.a), pr(p.b)].sort((x, y) => x - y),
    [b0, b1] = [pr(q.a), pr(q.b)].sort((x, y) => x - y),
    s0 = Math.max(a0, b0),
    s1 = Math.min(a1, b1)
  return {
    gap: Math.abs((q.c[0] - p.c[0]) * p.n[0] + (q.c[1] - p.c[1]) * p.n[1]),
    ov: s1 - s0,
    facing: p.n[0] * q.n[0] + p.n[1] * q.n[1] < 0,
  }
}
/* Open rooms. A room split by an open line, like an open-plan kitchen and living room,
   stays one room for everything about its walls. S.shells holds that room's outline (pts)
   and its dividing lines (cuts, each through point p running d). Each part is a room in
   S.rooms of its own, for its name, area, floor and furniture; its `shell` names the
   outline and its `sig` says which side of each line it lies on. A part's corners always
   come from the outline: change the outline or a line, then applyShell works them out. */
const shellOf = (m) => (m?.shell ? S.shells.find((s) => s.id === m.shell) || null : null)
// The outline that holds a room's walls: its open room's when it is a part of one.
const geo = (m) => shellOf(m) || m
// Every outline that has walls: ordinary rooms and open rooms.
const outlines = (rooms = S.rooms, shells = S.shells) => [...rooms.filter((r) => !r.shell), ...shells]
const sigKey = (s) =>
  Object.keys(s || {})
    .sort()
    .map((k) => k + (s[k] > 0 ? '+' : '-'))
    .join()
// Cuts the outline by each line in turn, within the part that holds the line's point.
function carve(sh) {
  const pieces = [{ pts: sh.pts, sig: {} }],
    chords = []
  for (const c of sh.cuts) {
    const i = pieces.findIndex((pc) => pip(c.p[0], c.p[1], pc.pts)),
      r = i >= 0 && splitPts(pieces[i].pts, c.p, c.d)
    if (!r) return null
    const n = [-c.d[1], c.d[0]],
      side = pip((r.X[0] + r.Y[0]) / 2 + n[0], (r.X[1] + r.Y[1]) / 2 + n[1], r.A) ? 1 : -1,
      sig = pieces[i].sig
    pieces.splice(i, 1, { pts: r.A, sig: { ...sig, [c.id]: side } }, { pts: r.B, sig: { ...sig, [c.id]: -side } })
    chords.push({ c, X: r.X, Y: r.Y })
  }
  return { pieces, chords }
}
// Gives each part of open room sh its corners. Returns false, changing nothing, when a
// line no longer fits (a part would vanish or a wall moved past a line).
function applyShell(sh, rooms = S.rooms) {
  const cv = carve(sh)
  if (!cv) return false
  const zs = rooms.filter((r) => r.shell === sh.id),
    by = new Map(cv.pieces.map((p) => [sigKey(p.sig), p.pts]))
  if (zs.some((z) => !by.has(sigKey(z.sig)))) return false
  for (const z of zs) z.pts = by.get(sigKey(z.sig))
  // keep each line's point in its middle, so it stays inside as the walls move
  for (const { c, X, Y } of cv.chords) c.p = [r1((X[0] + Y[0]) / 2), r1((X[1] + Y[1]) / 2)]
  return true
}
// Whether a door or window sits on the wall from a, running d, length L.
function onWallItem(it, a, d, L) {
  if (it.t !== 'door' && it.t !== 'window') return false
  const r = ((it.r || 0) * Math.PI) / 180,
    c = [it.x + it.w / 2 - a[0], it.y + it.d / 2 - a[1]],
    t = c[0] * d[0] + c[1] * d[1]
  return (
    Math.abs(Math.cos(r) * d[0] + Math.sin(r) * d[1]) > 0.99 &&
    t > 0 &&
    t < L &&
    Math.abs(c[0] * d[1] - c[1] * d[0]) <= it.d / 2 + 8
  )
}
// Where a door or window dragged near a wall sits in it: turned along the wall, with the
// line it opens on (a door's back edge, a window's middle) on the wall and its ends within
// the wall. A door swings into the side it came from. null when no wall is near.
function wallFit(it) {
  const cx = it.x + it.w / 2,
    cy = it.y + it.d / 2,
    oy = it.t === 'door' ? it.d / 2 : 0
  let best = null
  for (const m of outlines())
    for (const w of roomWalls(m.pts)) {
      const dd = dseg(cx, cy, w.a, w.b)
      if (w.L >= it.w && dd <= Math.max(it.w, it.d) / 2 + 15 && (!best || dd < best.dd)) best = { w, dd }
    }
  if (!best) return null
  const { w } = best,
    t = clamp(sn((cx - w.a[0]) * w.d[0] + (cy - w.a[1]) * w.d[1]), it.w / 2, w.L - it.w / 2),
    P = [w.a[0] + w.d[0] * t, w.a[1] + w.d[1] * t],
    sd = (cx - w.a[0]) * w.n[0] + (cy - w.a[1]) * w.n[1],
    into = sd > 0.5 ? w.n : [-w.n[0], -w.n[1]]
  let deg
  if (it.t === 'door') deg = (Math.atan2(into[0], -into[1]) * 180) / Math.PI
  else {
    // a window keeps whichever of its two ways along the wall is nearer its turn now
    const a = (Math.atan2(w.d[1], w.d[0]) * 180) / Math.PI,
      off = ((((it.r || 0) - a) % 360) + 360) % 360
    deg = off > 90 && off < 270 ? a + 180 : a
  }
  const th = (deg * Math.PI) / 180,
    x = P[0] + oy * Math.sin(th) - it.w / 2,
    y = P[1] - oy * Math.cos(th) - it.d / 2
  return { x: r1(x), y: r1(y), r: Math.round(((deg % 360) + 360) % 360 * 10) / 10 }
}
function labelPt(pts) {
  const b = bb(pts)
  let best = [b.x + b.w / 2, b.y + b.h / 2],
    bd = -1
  for (let i = 1; i < 14; i++)
    for (let j = 1; j < 14; j++) {
      const x = b.x + (b.w * i) / 14,
        y = b.y + (b.h * j) / 14
      if (!pip(x, y, pts)) continue
      const d = Math.min(...edges(pts).map(([a, c]) => dseg(x, y, a, c))) - Math.hypot(i - 7, j - 7) * 2
      if (d > bd) {
        bd = d
        best = [x, y]
      }
    }
  return best
}
const normRoom = (m) => {
  if (!Array.isArray(m.pts)) {
    const { x = 0, y = 0, w = 300, h = 300 } = m
    m.pts = [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ]
  }
  delete m.x
  delete m.y
  delete m.w
  delete m.h
  if (m.wall === undefined) m.wall = ''
  delete m.open // from an earlier version
  return m
}
const normS = (s) => {
  s.rooms.forEach(normRoom)
  if (!Array.isArray(s.shells)) s.shells = []
  // A part whose open room is missing becomes a room of its own, and an open room with
  // fewer than two parts goes back to being an ordinary room.
  for (const r of s.rooms)
    if (r.shell && !s.shells.some((h) => h.id === r.shell)) {
      delete r.shell
      delete r.sig
    }
  s.shells = s.shells.filter((h) => {
    const zs = s.rooms.filter((r) => r.shell === h.id)
    if (zs.length > 1) return true
    for (const z of zs) {
      z.pts = h.pts
      delete z.shell
      delete z.sig
    }
    return false
  })
  return s
}
const fa = (n) => n.toLocaleString('en', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

/* ---------- catalogue ---------- */
const P = [
  [
    'Structure',
    [
      ['door', 'Door', 85, 85, '#ffffff'],
      ['window', 'Window', 120, 14, '#dfeef3'],
      ['wall', 'Wall', 200, 12, '#2b2622'],
    ],
  ],
  [
    'Living',
    [
      ['sofa', 'Sofa', 220, 92, '#c9b79c'],
      ['armchair', 'Armchair', 85, 85, '#b8876b'],
      ['coffee', 'Coffee table', 110, 60, '#a9825c'],
      ['rug', 'Rug', 240, 170, '#d9cbb5'],
      ['tv', 'TV unit', 180, 42, '#8a6a4c'],
      ['lamp', 'Floor lamp', 40, 40, '#f1e3bf'],
      ['shelf', 'Bookshelf', 80, 32, '#a9825c'],
    ],
  ],
  [
    'Dining & kitchen',
    [
      ['table', 'Dining table', 160, 90, '#a9825c'],
      ['round', 'Round table', 110, 110, '#a9825c'],
      ['chair', 'Chair', 45, 50, '#7f6650'],
      ['counter', 'Counter', 240, 62, '#e7e2da'],
      ['stove', 'Hob', 60, 60, '#3a3632'],
      ['fridge', 'Fridge', 60, 65, '#eef0f0'],
      ['sink', 'Sink', 80, 62, '#dfe5e7'],
    ],
  ],
  [
    'Bedroom',
    [
      ['bed', 'Double bed', 180, 200, '#efe7da'],
      ['bed', 'Single bed', 90, 200, '#efe7da'],
      ['night', 'Nightstand', 45, 40, '#a9825c'],
      ['wardrobe', 'Wardrobe', 200, 60, '#d8cfc2'],
      ['dresser', 'Dresser', 120, 50, '#a9825c'],
    ],
  ],
  [
    'Bathroom',
    [
      ['bath', 'Bathtub', 170, 75, '#f4f6f7'],
      ['shower', 'Shower', 90, 90, '#e3ecef'],
      ['toilet', 'Toilet', 40, 65, '#f4f6f7'],
      ['basin', 'Washbasin', 60, 45, '#f4f6f7'],
      ['washer', 'Washer', 60, 60, '#eef0f0'],
    ],
  ],
  [
    'Work & decor',
    [
      ['desk', 'Desk', 140, 70, '#a9825c'],
      ['ochair', 'Desk chair', 60, 60, '#3a3632'],
      ['plant', 'Plant', 50, 50, '#6f8f5a'],
      ['generic', 'Box', 60, 60, '#cfc6ba'],
    ],
  ],
].map(([g, l]) => [g, l.map(([t, n, w, d, c]) => ({ t, n, w, d, c }))])
const PALL = P.flatMap((g) => g[1])
const WALLS = [
  ['Warm white', '#f2efea'],
  ['Chalk', '#f7f7f4'],
  ['Greige', '#d9d2c7'],
  ['Sage', '#bcc4b0'],
  ['Dusty blue', '#b8c5cd'],
  ['Terracotta', '#c98b6f'],
]
const FLOORS = [
  ['Oak', '#d8c09c'],
  ['Light ash', '#e8dcc8'],
  ['Walnut', '#8a6a4c'],
  ['Concrete', '#c9c6c0'],
  ['White tile', '#e4e2dd'],
  ['Terrazzo', '#ded6ca'],
  ['Blue tile', '#c9d4d6'],
  ['Carpet', '#cfc4b4'],
]
const ST = ['Idea', 'Want', 'Ordered', 'Owned'],
  CATS = ['Furniture', 'Lighting', 'Textiles', 'Decor', 'Storage', 'Kitchen', 'Bath', 'Plants', 'Other']
const TABS = ['plan', 'shopping', 'palettes', 'boards']

function shape(t, w, d, c) {
  c = okHex(c)
  const r = (x, y, W, H, f, rx = 2, e = '') =>
    `<rect x="${x}" y="${y}" width="${Math.max(0, W)}" height="${Math.max(0, H)}" rx="${rx}" fill="${f}"${e}/>`
  const l = (a, b, x, y, e = '') => `<line x1="${a}" y1="${b}" x2="${x}" y2="${y}"${e}/>`
  const o = (x, y, rr, f, e = '') => `<circle cx="${x}" cy="${y}" r="${Math.max(0, rr)}" fill="${f}"${e}/>`
  const el = (x, y, rx, ry, f) =>
    `<ellipse cx="${x}" cy="${y}" rx="${Math.max(0, rx)}" ry="${Math.max(0, ry)}" fill="${f}"/>`
  const S = 'rgba(0,0,0,.14)',
    H = 'rgba(255,255,255,.4)',
    m = Math.min(w, d),
    N = ' stroke="none"'
  switch (t) {
    case 'sofa':
    case 'armchair': {
      const b = Math.min(24, d * 0.26),
        a = Math.min(20, w * 0.14),
        n = t === 'armchair' ? 1 : w > 170 ? 3 : 2,
        sw = (w - 2 * a) / n
      let s = r(0, 0, w, d, c, 6) + r(0, 0, w, b, S, 6) + r(0, 0, a, d, S, 6) + r(w - a, 0, a, d, S, 6)
      for (let i = 1; i < n; i++) s += l(a + sw * i, b, a + sw * i, d - 3)
      return s
    }
    case 'bed': {
      const p = w >= 120 ? 2 : 1,
        pw = (w - 12 - (p - 1) * 6) / p
      let s = r(0, 0, w, d, c, 4) + r(0, 0, w, 9, S, 2)
      for (let i = 0; i < p; i++) s += r(6 + i * (pw + 6), 15, pw, Math.min(40, d * 0.2), '#ffffff', 6)
      return s + r(1, d * 0.36, w - 2, d * 0.64 - 1, S, 4, N) + l(0, d * 0.36 + 16, w, d * 0.36 + 16)
    }
    case 'coffee':
    case 'table':
    case 'night':
    case 'desk':
      return r(0, 0, w, d, c, 4) + r(5, 5, w - 10, d - 10, H, 3, N)
    case 'round':
      return el(w / 2, d / 2, w / 2, d / 2, c) + el(w / 2, d / 2, w / 2 - 7, d / 2 - 7, H)
    case 'chair':
      return r(0, d * 0.28, w, d * 0.72, c, 5) + r(0, 0, w, d * 0.28, S, 4)
    case 'ochair':
      return (
        o(w / 2, d / 2 + 2, m / 2 - 3, c) +
        `<path d="M${w * 0.12} ${d * 0.3} Q${w / 2} ${-d * 0.1} ${w * 0.88} ${d * 0.3}" fill="none" stroke-width="3"/>`
      )
    case 'rug':
      return r(0, 0, w, d, c, 3) + r(9, 9, w - 18, d - 18, 'none', 2, ' stroke-dasharray="5 4"')
    case 'tv':
      return r(0, 0, w, d, c, 3) + r(w * 0.15, d * 0.6, w * 0.7, 4, '#1d1a16', 1)
    case 'shelf': {
      let s = r(0, 0, w, d, c, 2)
      for (let x = 10; x < w - 4; x += 12) s += l(x, 3, x, d - 3)
      return s
    }
    case 'wardrobe':
      return r(0, 0, w, d, c, 2) + l(w / 2, 0, w / 2, d) + l(0, d - 6, w, d - 6, ' stroke-dasharray="3 3"')
    case 'dresser':
      return r(0, 0, w, d, c, 3) + l(w / 3, 0, w / 3, d) + l((2 * w) / 3, 0, (2 * w) / 3, d)
    case 'counter':
      return r(0, 0, w, d, c, 1) + l(0, d - 8, w, d - 8)
    case 'stove':
      return (
        r(0, 0, w, d, c, 3) +
        [
          [0.3, 0.3],
          [0.7, 0.3],
          [0.3, 0.7],
          [0.7, 0.7],
        ]
          .map(([a, b]) => o(w * a, d * b, m * 0.15, 'none', ' stroke="#9a948d"'))
          .join('')
      )
    case 'fridge':
      return r(0, 0, w, d, c, 3) + l(0, d * 0.18, w, d * 0.18)
    case 'washer':
      return r(0, 0, w, d, c, 3) + o(w / 2, d / 2, m * 0.32, 'none')
    case 'sink':
      return r(0, 0, w, d, c, 2) + r(w * 0.15, d * 0.18, w * 0.7, d * 0.64, H, 8)
    case 'bath':
      return (
        r(0, 0, w, d, c, 8) +
        r(8, 8, w - 16, d - 16, 'rgba(120,160,175,.2)', Math.min(28, d / 2 - 8)) +
        o(w - 22, d / 2, 3.5, 'none')
      )
    case 'shower':
      return (
        r(0, 0, w, d, c, 2) +
        l(0, 0, w, d, ' stroke-dasharray="4 4"') +
        l(w, 0, 0, d, ' stroke-dasharray="4 4"') +
        o(w / 2, d / 2, 4, 'none')
      )
    case 'toilet':
      return r(w * 0.08, 0, w * 0.84, d * 0.3, c, 3) + el(w / 2, d * 0.64, w / 2 - 1, d * 0.35, c)
    case 'basin':
      return r(0, 0, w, d, c, 6) + el(w / 2, d * 0.56, w * 0.34, d * 0.3, H)
    case 'plant':
      return (
        o(w / 2, d / 2, m / 2, c) +
        [0, 72, 144, 216, 288]
          .map((a) =>
            o(
              w / 2 + m * 0.28 * Math.cos((a * Math.PI) / 180),
              d / 2 + m * 0.28 * Math.sin((a * Math.PI) / 180),
              m * 0.17,
              'rgba(255,255,255,.2)',
              N,
            ),
          )
          .join('') +
        o(w / 2, d / 2, m * 0.1, 'rgba(0,0,0,.22)', N)
      )
    case 'lamp':
      return o(w / 2, d / 2, m / 2, c) + o(w / 2, d / 2, m * 0.16, '#fff8e2')
    case 'door':
      return (
        `<path d="M0 0A${w} ${d} 0 0 1 ${w} ${d}L0 ${d}Z" fill="var(--accs)" fill-opacity=".55" stroke-dasharray="4 4"/>` +
        l(0, 0, 0, d, ' stroke-width="3"')
      )
    case 'window':
      return r(0, 0, w, d, c, 0) + l(0, d / 2, w, d / 2)
    case 'wall':
      return r(0, 0, w, d, 'var(--wall)', 0, N)
    default:
      return r(0, 0, w, d, c, 4)
  }
}

/* ---------- data ---------- */
function blank(name = 'My apartment', cur = 'kr') {
  return { v: 1, sample: false, name, cur, budget: 0, rooms: [], shells: [], items: [], shop: [], pals: [], boards: [] }
}
function sample() {
  const R = (id, name, x, y, w, h, floor, pal = '') => ({
    id,
    name,
    pts: [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ],
    floor,
    wall: '',
    pal,
  })
  const I = (t, n, x, y, w, d, c, r = 0, shop = '') => ({ id: uid(), t, n, x, y, w, d, c, r, shop })
  const pi = (t) => String(PALL.findIndex((p) => p.t === t))
  const Sh = (id, name, cat, room, status, prio, qty, price, color, shape, notes = '') => ({
    id,
    name,
    cat,
    room,
    status,
    prio,
    qty,
    price,
    store: '',
    link: '',
    color,
    shape,
    notes,
  })
  const cols = (a) => a.map(([n, h]) => ({ n, h }))
  const p1 = cols([
    ['Linen', '#f4efe6'],
    ['Oat', '#e8dcc8'],
    ['Oak', '#b08a5f'],
    ['Clay', '#c4876b'],
    ['Charcoal', '#3a3632'],
  ])
  const p2 = cols([
    ['Chalk', '#f3f1ec'],
    ['Travertine', '#d6c7b0'],
    ['Mist', '#9fb4b8'],
    ['Slate teal', '#5d7a82'],
    ['Graphite', '#2f3436'],
  ])
  const T = (type, x, y, w, h, z, o) => ({ id: uid(), type, x, y, w, h, z, ...o })
  return {
    v: 1,
    sample: true,
    name: 'My apartment',
    cur: 'kr',
    budget: 60000,
    shells: [],
    rooms: [
      {
        ...R('r1', 'Living room', 0, 0, 520, 430, '#d8c09c', 'p1'),
        pts: [
          [0, 90],
          [90, 0],
          [520, 0],
          [520, 430],
          [0, 430],
        ],
      },
      R('r2', 'Kitchen', 520, 0, 300, 300, '#e4e2dd'),
      R('r3', 'Hall', 520, 300, 300, 180, '#cfc4b4'),
      R('r4', 'Bathroom', 520, 480, 300, 290, '#c9d4d6', 'p2'),
      R('r5', 'Bedroom', 0, 430, 520, 340, '#e8dcc8', 'p1'),
    ],
    items: [
      I('rug', 'Rug', 100, 160, 240, 170, '#d9cbb5', 0, 's3'),
      I('tv', 'TV unit', 120, 8, 180, 42, '#8a6a4c'),
      I('sofa', 'Sofa', 110, 320, 220, 92, '#c9b79c', 180, 's1'),
      I('coffee', 'Coffee table', 165, 215, 110, 60, '#a9825c', 0, 's2'),
      I('armchair', 'Armchair', 405, 190, 85, 85, '#b8876b', 90, 's4'),
      I('lamp', 'Floor lamp', 40, 360, 40, 40, '#f1e3bf', 0, 's5'),
      I('plant', 'Plant', 455, 15, 50, 50, '#6f8f5a', 0, 's13'),
      I('shelf', 'Bookshelf', -19, 154, 80, 32, '#a9825c', 90),
      I('window', 'Window', 290, -7, 160, 14, '#dfeef3'),
      I('window', 'Window', -5, 38, 100, 14, '#dfeef3', 315),
      I('door', 'Door', 400, 350, 80, 80, '#ffffff'),
      I('counter', 'Counter', 550, 5, 200, 62, '#e7e2da'),
      I('stove', 'Hob', 580, 6, 60, 60, '#3a3632'),
      I('sink', 'Sink', 665, 5, 80, 62, '#dfe5e7'),
      I('fridge', 'Fridge', 755, 5, 60, 65, '#eef0f0'),
      I('window', 'Window', 600, -7, 120, 14, '#dfeef3'),
      I('round', 'Round table', 620, 140, 100, 100, '#a9825c', 0, 's9'),
      I('chair', 'Chair', 648, 98, 45, 50, '#7f6650', 0, 's10'),
      I('chair', 'Chair', 648, 232, 45, 50, '#7f6650', 180, 's10'),
      I('chair', 'Chair', 580, 165, 45, 50, '#7f6650', 270, 's10'),
      I('chair', 'Chair', 714, 165, 45, 50, '#7f6650', 90, 's10'),
      I('wardrobe', 'Coat closet', 540, 307, 120, 60, '#d8cfc2'),
      I('door', 'Front door', 730, 385, 90, 90, '#ffffff', 270),
      I('door', 'Door', 540, 400, 80, 80, '#ffffff'),
      I('bath', 'Bathtub', 640, 690, 170, 75, '#f4f6f7'),
      I('toilet', 'Toilet', 538, 568, 40, 65, '#f4f6f7', 270),
      I('basin', 'Washbasin', 700, 488, 60, 45, '#f4f6f7'),
      I('washer', 'Washer', 750, 560, 60, 60, '#eef0f0'),
      I('bed', 'Double bed', 170, 440, 180, 200, '#efe7da', 0, 's6'),
      I('night', 'Nightstand', 118, 442, 45, 40, '#a9825c', 0, 's8'),
      I('night', 'Nightstand', 357, 442, 45, 40, '#a9825c', 0, 's8'),
      I('wardrobe', 'Wardrobe', 300, 703, 200, 60, '#d8cfc2'),
      I('dresser', 'Dresser', 20, 712, 120, 50, '#a9825c'),
      I('window', 'Window', -70, 553, 140, 14, '#dfeef3', 90),
    ],
    shop: [
      Sh(
        's1',
        'Three-seat sofa, oat bouclé',
        'Furniture',
        'r1',
        'Want',
        'Must',
        1,
        14990,
        '#c9b79c',
        pi('sofa'),
        'Deep seat, low back. Check it fits through the hall door.',
      ),
      Sh('s2', 'Oak coffee table', 'Furniture', 'r1', 'Ordered', 'Must', 1, 3490, '#a9825c', pi('coffee')),
      Sh('s3', 'Wool rug 170 × 240', 'Textiles', 'r1', 'Want', 'Nice', 1, 4290, '#d9cbb5', pi('rug')),
      Sh('s4', 'Reading armchair', 'Furniture', 'r1', 'Idea', 'Nice', 1, 6990, '#b8876b', pi('armchair')),
      Sh('s5', 'Brass floor lamp', 'Lighting', 'r1', 'Owned', 'Nice', 1, 1899, '#c9a464', pi('lamp')),
      Sh('s6', 'Bed frame 180 × 200', 'Furniture', 'r5', 'Ordered', 'Must', 1, 8990, '#efe7da', pi('bed')),
      Sh('s7', 'Linen bedding set', 'Textiles', 'r5', 'Want', 'Nice', 1, 1299, '#e8dcc8', ''),
      Sh('s8', 'Nightstand', 'Furniture', 'r5', 'Want', 'Nice', 2, 899, '#a9825c', pi('night')),
      Sh('s9', 'Round dining table', 'Furniture', 'r2', 'Want', 'Must', 1, 5490, '#a9825c', pi('round')),
      Sh('s10', 'Dining chair', 'Furniture', 'r2', 'Idea', 'Nice', 4, 1190, '#7f6650', pi('chair')),
      Sh('s11', 'Bath towels', 'Textiles', 'r4', 'Owned', 'Nice', 4, 249, '#9fb4b8', ''),
      Sh('s12', 'Hallway mirror', 'Decor', 'r3', 'Idea', 'Nice', 1, 1590, '#c9a464', ''),
      Sh('s13', 'Large potted plant', 'Plants', 'r1', 'Want', 'Nice', 1, 449, '#6f8f5a', pi('plant')),
    ],
    pals: [
      { id: 'p1', name: 'Warm minimal', cols: p1 },
      { id: 'p2', name: 'Bathroom calm', cols: p2 },
    ],
    boards: [
      {
        id: 'b1',
        name: 'Living room',
        bg: '#efe9e1',
        tiles: [
          ...p1.map((c, i) => T('color', 40 + i * 130, 40, 120, 190, i + 1, { color: c.h, text: c.n })),
          T('note', 720, 40, 280, 170, 6, { text: 'Low, deep sofa with room for lazy Sundays' }),
          T('note', 720, 240, 280, 150, 7, { text: 'Floor-length linen curtains on a ceiling rail' }),
          T('note', 40, 270, 250, 140, 8, { text: 'Brass and oak. No chrome.' }),
          T('prod', 330, 270, 330, 200, 9, { shop: 's1' }),
          T('prod', 330, 500, 330, 200, 10, { shop: 's3' }),
          T('prod', 720, 430, 280, 200, 11, { shop: 's13' }),
        ],
      },
      {
        id: 'b2',
        name: 'Bathroom',
        bg: '#e9eef0',
        tiles: [
          ...p2.map((c, i) => T('color', 40 + i * 130, 40, 120, 190, i + 1, { color: c.h, text: c.n })),
          T('note', 720, 40, 300, 170, 6, { text: 'Matte tiles, warm light, one wooden stool' }),
        ],
      },
    ],
  }
}

let S = sample(),
  hist = [],
  fut = [],
  imgCache = {}
const ui = {
  tab: 'plan',
  sel: null,
  vsel: null,
  hwall: null,
  mode: null, // 'split' while choosing where to split a room
  cut: null, // the split it would make now
  splitOpen: false, // split with an open boundary instead of a wall
  cutAng: null, // the split line's angle in degrees once turned, else null: along the walls
  hover: null, // where the pointer last was in split mode, for the preview
  view: null,
  snap: true,
  labels: true,
  board: null,
  q: '',
  fs: '',
  fr: 'all',
  so: 'room',
  gbase: '#c4876b',
  gh: 'analogous',
  gseed: 0,
  gen: null,
}

// Saving: storage.js sends each change to the saved-data folder (see server/savedData.js).
const uiSaved = () => ({
  tab: ui.tab,
  view: ui.view,
  snap: ui.snap,
  labels: ui.labels,
  board: ui.board,
  gbase: ui.gbase,
  gh: ui.gh,
})
function persist() {
  save('plan', S)
  save('ui', uiSaved())
}
const saveImages = () => save('images', imgCache)
function change(fn) {
  const snap = JSON.stringify(S)
  fn()
  commit(snap)
}
// Records a change already made to S, from the state before it (snap).
function commit(snap) {
  hist.push(snap)
  if (hist.length > 120) hist.shift()
  fut = []
  persist()
  render()
}
function fixSel() {
  if (ui.sel && !selObj()) ui.sel = null
}
function undo() {
  if (!hist.length) return toast('Nothing to undo')
  fut.push(JSON.stringify(S))
  S = JSON.parse(hist.pop())
  fixSel()
  persist()
  render()
}
function redo() {
  if (!fut.length) return toast('Nothing to redo')
  hist.push(JSON.stringify(S))
  S = JSON.parse(fut.pop())
  fixSel()
  persist()
  render()
}
function toast(msg, canUndo) {
  const t = $('#toast')
  t.innerHTML = `<span>${esc(msg)}</span>` + (canUndo ? '<button id="tu">Undo</button>' : '')
  t.classList.add('on')
  clearTimeout(t._t)
  t._t = setTimeout(() => t.classList.remove('on'), 4200)
}
$('#toast').addEventListener('click', (e) => {
  if (e.target.id === 'tu') {
    undo()
    $('#toast').classList.remove('on')
  }
})

const money = (n) => {
  const s = Math.round(+n || 0).toLocaleString('nb-NO')
  return S.cur === 'kr' ? s + '\u00a0kr' : S.cur + s
}
const shopBy = (id) => (id ? S.shop.find((s) => s.id === id) : null)
const pal = (id) => S.pals.find((p) => p.id === id)
const roomName = (id) => S.rooms.find((r) => r.id === id)?.name || 'Whole home'
const kindName = (t) => PALL.find((p) => p.t === t)?.n || 'Item'
const inRoom = (i, m) => pip(i.x + i.w / 2, i.y + i.d / 2, m.pts)
const roomOf = (i) => S.rooms.find((m) => inRoom(i, m))
function selObj() {
  const s = ui.sel
  if (!s) return null
  return (s.k === 'room' ? S.rooms : S.items).find((o) => o.id === s.id) || null
}

/* ---------- floor plan ---------- */
const svg = $('#plan')
const sn = (v) => (ui.snap ? Math.round(v / 5) * 5 : Math.round(v))
const RSH = [
  [
    'Rectangle',
    [
      [0, 0],
      [300, 0],
      [300, 300],
      [0, 300],
    ],
  ],
  [
    'L-shape',
    [
      [0, 0],
      [400, 0],
      [400, 200],
      [200, 200],
      [200, 400],
      [0, 400],
    ],
  ],
  [
    'Angled wall',
    [
      [0, 0],
      [300, 0],
      [400, 100],
      [400, 350],
      [0, 350],
    ],
  ],
  [
    'Bay',
    [
      [0, 0],
      [300, 0],
      [300, 220],
      [230, 300],
      [70, 300],
      [0, 220],
    ],
  ],
]
$('#lib').innerHTML =
  `<h3 style="margin-top:2px">Add a room</h3><div class="grid">${RSH.map(([n, pts], i) => {
    const b = bb(pts)
    return `<button data-room="${i}" title="Add a room: ${n}"><svg viewBox="-12 -12 ${b.w + 24} ${b.h + 24}" aria-hidden="true"><polygon points="${P2(pts)}" fill="#e8dcc8" stroke="#2b2622" stroke-width="18"/></svg>${n}</button>`
  }).join('')}</div>` +
  P.map(
    ([g, l]) =>
      `<h3>${g}</h3><div class="grid">${l.map((p) => `<button data-p="${PALL.indexOf(p)}" title="Add ${p.n}, ${p.w} × ${p.d} cm"><svg viewBox="-4 -4 ${p.w + 8} ${p.d + 8}" aria-hidden="true"><g class="fu" stroke="#2b2622" stroke-width="1" style="vector-effect:non-scaling-stroke">${shape(p.t, p.w, p.d, p.c)}</g></svg>${p.n}</button>`).join('')}</div>`,
  ).join('')

function bounds() {
  const a = [
    ...S.rooms.map((m) => {
      const b = bb(m.pts)
      return [b.x, b.y, b.x + b.w, b.y + b.h]
    }),
    ...S.items.map((i) => [i.x, i.y, i.x + i.w, i.y + i.d]),
  ]
  if (!a.length) return { x: 0, y: 0, w: 800, h: 600 }
  const x = Math.min(...a.map((b) => b[0])),
    y = Math.min(...a.map((b) => b[1]))
  return { x, y, w: Math.max(...a.map((b) => b[2])) - x, h: Math.max(...a.map((b) => b[3])) - y }
}
function fitView(r) {
  const b = bounds(),
    pad = Math.min(70, r.width * 0.08),
    top = 60
  const k = clamp(Math.min((r.width - pad * 2) / b.w, (r.height - pad - top) / b.h), 0.12, 3)
  return { k, x: b.x - (r.width / k - b.w) / 2, y: b.y - (top + (r.height - top - pad - b.h * k) / 2) / k }
}
function zoomAt(cx, cy, f) {
  const v = ui.view,
    r = svg.getBoundingClientRect(),
    nk = clamp(v.k * f, 0.12, 4),
    px = cx - r.left,
    py = cy - r.top
  v.x += px / v.k - px / nk
  v.y += py / v.k - py / nk
  v.k = nk
}
let raf = 0
const sched = () => {
  if (!raf)
    raf = requestAnimationFrame(() => {
      raf = 0
      renderPlan()
    })
}

function renderPlan() {
  if (ui.tab !== 'plan') return
  const r = svg.getBoundingClientRect()
  if (!r.width || !r.height) return
  if (!ui.view) ui.view = fitView(r)
  const { x, y, k } = ui.view,
    W = r.width / k,
    H = r.height / k,
    u = 1 / k
  svg.setAttribute('viewBox', `${x} ${y} ${W} ${H}`)
  const sel = ui.sel,
    so = selObj()
  let s = `<defs><pattern id="g5" width="50" height="50" patternUnits="userSpaceOnUse"><path d="M50 0H0V50" fill="none" stroke="var(--grid)" stroke-width="${u}"/></pattern><pattern id="g10" width="100" height="100" patternUnits="userSpaceOnUse"><path d="M100 0H0V100" fill="none" stroke="var(--grid2)" stroke-width="${u}"/></pattern></defs><rect x="${x}" y="${y}" width="${W}" height="${H}" fill="url(#g5)"/><rect x="${x}" y="${y}" width="${W}" height="${H}" fill="url(#g10)"/>`
  for (const m of S.rooms)
    s += `<polygon data-k="room" data-id="${esc(m.id)}" points="${P2(m.pts)}" fill="${okHex(m.floor)}"/>`
  // Walls: around each ordinary room, and around the whole of each open room
  for (const m of outlines())
    s += `<polygon points="${P2(m.pts)}" fill="none" stroke="var(--wall)" stroke-width="10" stroke-linejoin="miter" stroke-miterlimit="8" pointer-events="none"/>`
  // Open rooms' dividing lines: dots and nothing else
  const chords = new Map(S.shells.map((sh) => [sh.id, carve(sh)?.chords || []]))
  for (const ch of chords.values())
    for (const { X, Y } of ch)
      s += `<line x1="${X[0]}" y1="${X[1]}" x2="${Y[0]}" y2="${Y[1]}" stroke="var(--wall)" stroke-opacity=".6" stroke-width="${2.5 * u}" stroke-linecap="round" stroke-dasharray="0 ${6 * u}" pointer-events="none"/>`
  // The selected room's walls (the whole open room's, for a part of one) and dividing lines
  const G = so && sel.k === 'room' ? geo(so) : null,
    myChords = G?.cuts ? chords.get(G.id) : []
  // Grab bands, under the furniture so doors and windows stay clickable
  if (G && !ui.mode) {
    edges(G.pts).forEach(([a, b], i) => {
      if (a[0] !== b[0] || a[1] !== b[1])
        s += `<line data-h="w${i}" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="transparent" stroke-width="${16 * u}" pointer-events="stroke" style="cursor:${wallCursor(a, b)}"><title>Drag to move this wall in or out</title></line>`
    })
  }
  const fs = 12 * u
  for (const m of S.rooms) {
    const tc = ct(m.floor),
      b = bb(m.pts),
      [lx, ly] = labelPt(m.pts)
    if (b.w * k > 70 && b.h * k > 40)
      s += `<text x="${lx}" y="${ly - fs * 0.2}" text-anchor="middle" font-size="${fs * 1.15}" font-weight="700" fill="${tc}" opacity=".55">${esc(m.name)}</text><text x="${lx}" y="${ly + fs * 1.1}" text-anchor="middle" font-size="${fs}" fill="${tc}" opacity=".5">${fa(area(m))} m²</text>`
  }
  const its = [...S.items].sort((a, b) => (a.t === 'rug' ? 0 : 1) - (b.t === 'rug' ? 0 : 1))
  for (const i of its)
    s += `<g data-k="item" data-id="${esc(i.id)}" class="fu" transform="translate(${i.x} ${i.y}) rotate(${i.r || 0} ${i.w / 2} ${i.d / 2})${i.fx ? ` translate(${i.w} 0) scale(-1 1)` : ''}" stroke="#2b2622" stroke-width="1.1"><title>${esc(i.n)} · ${Math.round(i.w)} × ${Math.round(i.d)} cm</title>${shape(i.t, i.w, i.d, i.c)}</g>`
  if (ui.labels)
    for (const i of its) {
      const rot = Math.round((i.r || 0) / 90) % 2,
        vw = rot ? i.d : i.w,
        vh = rot ? i.w : i.d
      if (
        [
          'door',
          'window',
          'wall',
          'plant',
          'lamp',
          'stove',
          'toilet',
          'chair',
          'night',
          'basin',
          'counter',
          'sink',
          'fridge',
          'washer',
        ].includes(i.t)
      )
        continue
      if (vw * k < i.n.length * 6.5 + 8 || vh * k < 20) continue
      const bg = i.t === 'bed' ? '#efe7da' : i.c
      s += `<text x="${i.x + i.w / 2}" y="${i.y + i.d / 2 + fs * 0.35}" text-anchor="middle" font-size="${fs}" font-weight="600" fill="${ct(bg)}">${esc(i.n)}</text>`
    }
  if (G) {
    const m = G
    s += `<polygon points="${P2(so.pts)}" fill="none" stroke="var(--acc)" stroke-width="${3 * u}" stroke-linejoin="miter" pointer-events="none"/>`
    if (m !== so)
      s += `<polygon points="${P2(m.pts)}" fill="none" stroke="var(--acc)" stroke-opacity=".45" stroke-width="${1.5 * u}" stroke-linejoin="miter" pointer-events="none"/>`
    edges(m.pts).forEach(([a, b], i) => {
      const dx = b[0] - a[0],
        dy = b[1] - a[1],
        L = Math.hypot(dx, dy)
      if (!L) return
      const mx = (a[0] + b[0]) / 2,
        my = (a[1] + b[1]) / 2
      let nx = dy / L,
        ny = -dx / L
      if (pip(mx + nx * 3, my + ny * 3, m.pts)) {
        nx = -nx
        ny = -ny
      }
      let ang = (Math.atan2(dy, dx) * 180) / Math.PI
      if (ang > 90) ang -= 180
      if (ang < -90) ang += 180
      if (ui.hwall === i || (drag?.m === 'w' && drag.hw === i))
        s += `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="var(--acc)" stroke-width="${7 * u}" pointer-events="none"/>`
      if (L * k > 34)
        s += `<text transform="translate(${mx + nx * 17 * u} ${my + ny * 17 * u}) rotate(${ang})" text-anchor="middle" dominant-baseline="middle" font-size="${fs}" font-weight="700" fill="var(--acc)">${(L / 100).toFixed(2)} m</text>`
      if (L * k > 48)
        s += `<circle data-h="m${i}" cx="${mx}" cy="${my}" r="${6 * u}" fill="var(--bg)" stroke="var(--acc)" stroke-width="${2 * u}"><title>Drag to add a corner</title></circle>`
    })
    {
      const b = bb(m.pts),
        hx = b.x + b.w / 2
      s += `<line x1="${hx}" y1="${b.y - 6 * u}" x2="${hx}" y2="${b.y - 36 * u}" stroke="var(--acc)" stroke-width="${2 * u}" stroke-dasharray="${4 * u} ${3 * u}"/><circle data-h="rrot" cx="${hx}" cy="${b.y - 44 * u}" r="${9 * u}" fill="var(--acc)" stroke="#fff" stroke-width="${2 * u}"><title>Drag to rotate the room</title></circle>`
      if (drag && drag.m === 'rrot' && drag.ang != null)
        s += `<text x="${hx}" y="${b.y - 62 * u}" text-anchor="middle" font-size="${fs}" font-weight="700" fill="var(--acc)">${drag.ang}°</text>`
    }
    m.pts.forEach((p, i) => {
      s += `<circle data-h="v${i}" cx="${p[0]}" cy="${p[1]}" r="${8 * u}" fill="${ui.vsel === i ? 'var(--acc)' : '#ffffff'}" stroke="var(--acc)" stroke-width="${2.5 * u}"><title>Drag to move this corner, double-click to remove it</title></circle>`
    })
    // Each dividing line: grabbed anywhere along it to move it, above the furniture since it
    // crosses the floor, and a handle on a stem from its middle, into the selected part, to turn it
    myChords.forEach(({ X, Y }, i) => {
      if (!ui.mode)
        s += `<line data-h="c${i}" x1="${X[0]}" y1="${X[1]}" x2="${Y[0]}" y2="${Y[1]}" stroke="transparent" stroke-width="${16 * u}" pointer-events="stroke" style="cursor:${wallCursor(X, Y)}"><title>Drag to move the dividing line</title></line>`
      const [mx, my] = [(X[0] + Y[0]) / 2, (X[1] + Y[1]) / 2],
        L = Math.hypot(Y[0] - X[0], Y[1] - X[1]) || 1
      let n = [-(Y[1] - X[1]) / L, (Y[0] - X[0]) / L]
      if (!pip(mx + n[0] * 3, my + n[1] * 3, so.pts)) n = [-n[0], -n[1]]
      const at = (r) => [mx + n[0] * r * u, my + n[1] * r * u],
        [ax, ay] = at(6),
        [bx, by] = at(32),
        [hx, hy] = at(40)
      if (drag?.m === 'cmove' && drag.i === i)
        s += `<line x1="${X[0]}" y1="${X[1]}" x2="${Y[0]}" y2="${Y[1]}" stroke="var(--acc)" stroke-width="${3 * u}" stroke-linecap="round" stroke-dasharray="0 ${6 * u}" pointer-events="none"/>`
      s += `<line x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}" stroke="var(--acc)" stroke-width="${2 * u}" stroke-dasharray="${4 * u} ${3 * u}" pointer-events="none"/><circle data-h="k${i}" cx="${hx}" cy="${hy}" r="${8 * u}" fill="var(--acc)" stroke="#fff" stroke-width="${2 * u}"><title>Drag to turn the dividing line</title></circle>`
      if (drag?.m === 'cturn' && drag.i === i && drag.ang != null) {
        const [tx, ty] = at(60)
        s += `<text x="${tx}" y="${ty}" text-anchor="middle" dominant-baseline="middle" font-size="${fs}" font-weight="700" fill="var(--acc)" stroke="var(--bg)" stroke-width="${4 * u}" paint-order="stroke">${drag.ang}°</text>`
      }
    })
  }
  if (so && sel.k === 'item') {
    const i = so
    s += `<g transform="translate(${i.x} ${i.y}) rotate(${i.r || 0} ${i.w / 2} ${i.d / 2})"><rect x="${-4 * u}" y="${-4 * u}" width="${i.w + 8 * u}" height="${i.d + 8 * u}" fill="none" stroke="var(--acc)" stroke-width="${2 * u}" stroke-dasharray="${6 * u} ${4 * u}" pointer-events="none"/><line x1="${i.w / 2}" y1="${-4 * u}" x2="${i.w / 2}" y2="${-24 * u}" stroke="var(--acc)" stroke-width="${2 * u}"/><circle data-h="rot" cx="${i.w / 2}" cy="${-30 * u}" r="${8 * u}" fill="var(--acc)" stroke="#fff" stroke-width="${2 * u}"><title>Drag to rotate</title></circle></g>`
  }
  if (ui.mode === 'split' && ui.cut) {
    const { X, Y, dim, lp, label } = ui.cut
    s += `<line x1="${X[0]}" y1="${X[1]}" x2="${Y[0]}" y2="${Y[1]}" stroke="var(--acc)" stroke-width="${4 * u}" stroke-linecap="round"${ui.splitOpen ? ` stroke-dasharray="${8 * u} ${7 * u}"` : ''} pointer-events="none"/>`
    if (dim)
      s += `<line x1="${dim[0][0]}" y1="${dim[0][1]}" x2="${dim[1][0]}" y2="${dim[1][1]}" stroke="var(--acc)" stroke-width="${1.5 * u}" stroke-dasharray="${3 * u} ${3 * u}" pointer-events="none"/>`
    s += `<text x="${lp[0]}" y="${lp[1]}" text-anchor="middle" dominant-baseline="middle" font-size="${fs}" font-weight="700" fill="var(--acc)" stroke="var(--bg)" stroke-width="${4 * u}" paint-order="stroke">${label}</text>`
  }
  svg.innerHTML = s
  svg.classList.toggle('cutting', ui.mode === 'split')
  $('#t-split').classList.toggle('on', ui.mode === 'split')
  const mh = $('#mhint'),
    mt =
      ui.mode === 'split'
        ? `<div class="mbox"><span>Click in a room where it should split, or drag to draw the line. R turns it.</span><div class="chips" role="group" aria-label="Turn the line"><button data-turn="-1" title="Turn the line 15° left (Shift+R)" aria-label="Turn the line left">⟲</button><button data-turn="1" title="Turn the line 15° right (R)" aria-label="Turn the line right">⟳</button>${ui.cutAng != null ? '<button data-turn="0" title="Lie the line along the nearest wall again">Along walls</button>' : ''}</div><div class="chips" role="group" aria-label="Between the parts"><button data-sopen="0" class="${ui.splitOpen ? '' : 'on'}" aria-pressed="${!ui.splitOpen}" title="A real wall: two rooms">Wall</button><button data-sopen="1" class="${ui.splitOpen ? 'on' : ''}" aria-pressed="${ui.splitOpen}" title="Only a dotted line: one room, in two parts with their own names">Open</button></div><button data-act="split">Cancel</button></div>`
        : ''
  if (mh._t !== mt) mh.innerHTML = mh._t = mt
  mh.hidden = !mt
  const m = [
    [50, '50 cm'],
    [100, '1 m'],
    [200, '2 m'],
    [500, '5 m'],
  ].find(([c]) => c * k >= 60) || [1000, '10 m']
  $('#scale').innerHTML = `<i style="width:${m[0] * k}px"></i>${m[1]}`
  $('#t-snap').classList.toggle('on', ui.snap)
  $('#t-lab').classList.toggle('on', ui.labels)
  $('#snote').hidden = !S.sample
  $('#ehint').hidden = !!(S.rooms.length || S.items.length)
}

const sw = (c, n, tg) =>
  `<button data-tg="${tg}" data-col="${okHex(c)}" title="${esc(n)}" aria-label="${esc(n)}" style="background:${okHex(c)}"></button>`
const palCols = () => S.pals.flatMap((p) => p.cols)
function renderInsp() {
  const el = $('#insp'),
    o = selObj()
  if (!o) {
    const tot = S.rooms.reduce((a, m) => a + area(m), 0),
      mx = Math.max(1, ...S.rooms.map(area))
    const pl = S.shop.reduce((a, s) => a + s.price * s.qty, 0),
      tb = S.shop
        .filter((s) => s.status === 'Idea' || s.status === 'Want')
        .reduce((a, s) => a + s.price * s.qty, 0)
    el.innerHTML = `<div class="lbl">Overview</div><h2>${esc(S.name)}</h2><p class="big">${fa(tot)} m²</p><p class="mut" style="margin:0">${S.rooms.length} rooms · ${S.items.length} pieces on the plan</p>
  ${
    S.rooms.length
      ? `<div class="lbl" style="margin-top:18px">Rooms by size</div>${[...S.rooms]
          .sort((a, b) => area(b) - area(a))
          .map(
            (m) =>
              `<button class="rb" data-selroom="${esc(m.id)}"><span>${esc(m.name)}</span><b>${fa(area(m))} m²</b><i style="width:${(area(m) / mx) * 100}%;background:${okHex(m.floor)}"></i></button>`,
          )
          .join('')}`
      : ''
  }
  <div class="lbl" style="margin-top:18px">Shopping</div><p style="margin:4px 0"><b>${money(tb)}</b> still to buy of ${money(pl)} planned. <a href="#shopping" style="color:var(--acc)">Open list</a></p>
  <div class="keys">Drag rooms and furniture to move them; a room brings its furniture along. Select a room to reshape it by its walls and corners, and double-click a room to see it in 3D. Split room parts a room in two, with a wall or only a dotted line (R turns the line); Connect rooms slides rooms together until their walls meet. Drag the orange dot to rotate furniture, or press R; M mirrors it. Doors and windows settle into the wall you drag them onto. Delete removes, Ctrl+Z undoes, arrow keys nudge. Scroll to pan, Ctrl+scroll or pinch to zoom.</div>`
    return
  }
  if (ui.sel.k === 'room') {
    const m = o,
      sh = shellOf(m),
      g = geo(m),
      others = sh
        ? S.rooms
            .filter((r) => r.shell === sh.id && r !== m)
            .map((r) => esc(r.name))
            .join(', ')
        : '',
      jn = joinOf(m),
      inside = S.items.filter((i) => inRoom(i, m)),
      p = pal(m.pal),
      b = bb(g.pts),
      n = g.pts.length,
      rect =
        n === 4 && g.pts.every(([x, y]) => (x === b.x || x === b.x + b.w) && (y === b.y || y === b.y + b.h))
    const wc = okHex(m.wall || p?.cols[0]?.h || '#f2efea'),
      whole = sh ? ' the whole room' : ' the room'
    el.innerHTML = `<div class="lbl">${sh ? 'Part of an open room' : 'Room'}</div>
  <button class="pri" data-act="3d" style="width:100%;margin:6px 0 8px">View in 3D</button>
  <div class="row"><button data-act="rot" title="Rotate${whole} 90° (R)">Rotate</button><button data-act="dup" title="Duplicate${whole}">Duplicate</button><button data-act="del" title="Delete${whole} and its furniture (Delete)">Delete</button></div>
  <div class="fld"><label for="i-name">Name</label><input id="i-name" data-f="name" value="${esc(m.name)}"></div>
  ${sh ? '' : `<div class="row"><div class="fld"><label for="i-w">${rect ? 'Width' : 'Overall width'}, cm</label><input id="i-w" type="number" inputmode="numeric" data-f="w" value="${Math.round(b.w)}"></div><div class="fld"><label for="i-h">${rect ? 'Length' : 'Overall length'}, cm</label><input id="i-h" type="number" inputmode="numeric" data-f="h" value="${Math.round(b.h)}"></div></div>`}
  <p class="big">${fa(area(m))} m²</p>
  ${sh ? `<p class="mut" style="font-size:14px;margin:4px 0 8px">One room with ${others}, parted only by a dotted line. Drag the line to move it, or the orange dot beside it to turn it. Rotate, Duplicate and Delete act on the whole room.</p>${jn ? `<button data-act="join" style="width:100%;margin-bottom:6px" title="Remove the dotted line between them">Join with ${esc(jn.sib.name)}</button>` : '<p class="mut" style="font-size:14px;margin:0 0 8px">To join this part, first join the parts on the other side of its line.</p>'}` : ''}
  <details class="wl"${rect ? '' : ' open'}><summary>Walls and corners${sh ? ' of the whole room' : ''} (${n})</summary>
  <div class="walls">${edges(g.pts)
    .map(
      ([a, c], i) =>
        `<div class="fld"><label for="i-e${i}">Wall ${i + 1}, cm</label><input id="i-e${i}" type="number" inputmode="numeric" data-e="${i}" value="${Math.round(Math.hypot(c[0] - a[0], c[1] - a[1]))}"></div>`,
    )
    .join('')}</div>
  <p class="mut" style="font-size:14px;margin:4px 0">On the plan: drag a wall to push it out or pull it in, drag a corner to move it, drag a small dot on a wall to add a corner, double-click a corner to remove it. Hold Shift for 15° angles.</p>
  ${ui.vsel != null && ui.vsel < n && n > 3 ? `<button data-act="rmv" style="width:100%">Remove corner ${ui.vsel + 1}</button>` : ''}</details>
  <div class="fld"><span class="lbl">Floor</span><div class="sw">${FLOORS.map(([nm, c]) => sw(c, nm, 'floor')).join('')}<input type="color" aria-label="Custom floor colour" data-f="floor" value="${okHex(m.floor)}"></div></div>
  <div class="fld"><span class="lbl">Walls</span><div class="sw">${[...WALLS, ...palCols().map((c) => [c.n, c.h])].map(([nm, c]) => sw(c, nm, 'wall')).join('')}<input type="color" aria-label="Custom wall colour" data-f="wall" value="${wc}"></div></div>
  <div class="fld"><label for="i-pal">Colour palette for this room</label><select id="i-pal" data-f="pal"><option value="">None</option>${S.pals.map((q) => `<option value="${esc(q.id)}"${q.id === m.pal ? ' selected' : ''}>${esc(q.name)}</option>`).join('')}</select></div>
  ${p ? `<div class="mini">${p.cols.map((c) => `<i style="background:${okHex(c.h)}" title="${esc(c.n)}"></i>`).join('')}</div>` : ''}
  <div class="lbl" style="margin-top:14px">In this room (${inside.length})</div><p style="margin:2px 0 14px">${inside.map((i) => esc(i.n)).join(', ') || 'Nothing yet'}</p>
  <p class="mut" style="font-size:14px">Rotating, moving or deleting a room takes its furniture along. Drag the orange dot above the room to turn it freely. Split room, above the plan, parts a room in two, with a wall or only a dotted line.</p>`
    return
  }
  const i = o,
    s = shopBy(i.shop),
    rm = roomOf(i)
  el.innerHTML = `<div class="lbl">${esc(kindName(i.t))}${rm ? ' in ' + esc(rm.name) : ''}</div>
 <div class="fld"><label for="i-n">Name</label><input id="i-n" data-f="n" value="${esc(i.n)}"></div>
 <div class="row"><div class="fld"><label for="i-w">Width, cm</label><input id="i-w" type="number" inputmode="numeric" data-f="w" value="${Math.round(i.w)}"></div><div class="fld"><label for="i-d">Depth, cm</label><input id="i-d" type="number" inputmode="numeric" data-f="d" value="${Math.round(i.d)}"></div><div class="fld"><label for="i-r">Turn, °</label><input id="i-r" type="number" step="15" data-f="r" value="${Math.round(i.r || 0)}"></div></div>
 ${
   i.t !== 'wall'
     ? `<div class="fld"><span class="lbl">Colour</span><div class="sw">${palCols()
         .map((c) => sw(c.h, c.n, 'c'))
         .join(
           '',
         )}<input type="color" aria-label="Custom colour" data-f="c" value="${okHex(i.c)}"></div></div>`
     : ''
 }
 <div class="fld"><label for="i-shop">On the shopping list as</label><select id="i-shop" data-f="shop"><option value="">Not linked</option>${S.shop.map((x) => `<option value="${esc(x.id)}"${x.id === i.shop ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>
 ${s ? `<p style="margin:2px 0">${money(s.price * s.qty)} · ${esc(s.status)} · <button class="lnk" data-act="openshop">Edit item</button></p>` : `<button data-act="toshop" style="width:100%">Add to shopping list</button>`}
 <div class="row" style="margin-top:16px"><button data-act="rot">Rotate 90°</button><button data-act="mirror" title="${i.t === 'door' ? 'Hinge it at the other end (M)' : 'Flip it left to right (M)'}">Mirror</button><button data-act="dup">Duplicate</button></div>
 ${i.t === 'door' ? `<button data-act="swing" style="width:100%;margin-top:8px" title="Open into the room on the other side of the wall, hinged at the same end">Swing to the other side</button><p class="mut" style="font-size:14px;margin:6px 0 0">Drag a door onto a wall and it settles into it (hold Alt to place it freely). In 3D, click a door to open or close it.</p>` : i.t === 'window' ? '<p class="mut" style="font-size:14px;margin:6px 0 0">Drag a window onto a wall and it settles into it (hold Alt to place it freely).</p>' : ''}
 <div class="row" style="margin-top:8px"><button data-act="back">Send back</button><button data-act="del">Delete</button></div>
 ${rm ? `<button data-act="3d" style="width:100%;margin-top:8px">View ${esc(rm.name)} in 3D</button>` : ''}`
}

function viewCenter() {
  const r = svg.getBoundingClientRect(),
    v = ui.view
  return { x: v.x + r.width / v.k / 2, y: v.y + r.height / v.k / 2 }
}
function addPreset(p) {
  const c = viewCenter(),
    it = {
      id: uid(),
      t: p.t,
      n: p.n,
      x: sn(c.x - p.w / 2),
      y: sn(c.y - p.d / 2),
      w: p.w,
      d: p.d,
      r: 0,
      c: p.c,
      shop: '',
    }
  change(() => {
    S.items.push(it)
    ui.sel = { k: 'item', id: it.id }
  })
}
function addRoom(si = 0) {
  const c = viewCenter(),
    src = RSH[si][1],
    b = bb(src),
    dx = sn(c.x - b.w / 2),
    dy = sn(c.y - b.h / 2),
    m = {
      id: uid(),
      name: 'Room ' + (S.rooms.length + 1),
      pts: src.map(([x, y]) => [x + dx, y + dy]),
      floor: '#e8dcc8',
      wall: '',
      pal: '',
    }
  change(() => {
    S.rooms.push(m)
    ui.sel = { k: 'room', id: m.id }
  })
}
function rotPts(pts, cx, cy, deg) {
  const a = (deg * Math.PI) / 180,
    c = Math.cos(a),
    s = Math.sin(a)
  const r1 = (v) => Math.round(v * 10) / 10
  return pts.map(([x, y]) => [r1(cx + (x - cx) * c - (y - cy) * s), r1(cy + (x - cx) * s + (y - cy) * c)])
}
/* What moves when a room moves or turns: the room, or for a part of an open room the
   whole open room (its outline, lines and every part), with the furniture in it. space()
   remembers where it all started; placeSpace puts it where f maps those points. */
function space(o) {
  const g = geo(o),
    zs = g === o ? [o] : S.rooms.filter((r) => r.shell === g.id)
  return {
    g,
    zs,
    o: JSON.parse(JSON.stringify({ g, zs })),
    kids: S.items.filter((i) => zs.some((z) => inRoom(i, z))).map((i) => ({ i, x: i.x, y: i.y, r: i.r || 0 })),
  }
}
function placeSpace(sp, f, deg = 0) {
  const a = (deg * Math.PI) / 180,
    cs = Math.cos(a),
    si = Math.sin(a),
    q = (v) => Math.round(v * 1e9) / 1e9
  sp.zs.forEach((z, k) => (z.pts = sp.o.zs[k].pts.map(f)))
  if (sp.g.cuts) {
    sp.g.pts = sp.o.g.pts.map(f)
    sp.g.cuts.forEach((c, k) => {
      const o = sp.o.g.cuts[k]
      c.p = f(o.p)
      c.d = [q(o.d[0] * cs - o.d[1] * si), q(o.d[0] * si + o.d[1] * cs)]
    })
    applyShell(sp.g)
  }
  for (const k of sp.kids) {
    const [x, y] = f([k.x + k.i.w / 2, k.y + k.i.d / 2])
    k.i.x = r1(x - k.i.w / 2)
    k.i.y = r1(y - k.i.d / 2)
    if (deg) k.i.r = (((k.r + deg) % 360) + 360) % 360
  }
}
const slideSpace = (sp, dx, dy) => placeSpace(sp, ([x, y]) => [r1(x + dx), r1(y + dy)])
function turnSpace(sp, deg) {
  const b = bb(sp.o.g.pts)
  placeSpace(sp, (p) => rotPts([p], b.x + b.w / 2, b.y + b.h / 2, deg)[0], deg)
}
// A copy of the room, or of the whole open room, beside it. Gives the copy of o.
function dupSpace(o) {
  const g = geo(o),
    d = ([x, y]) => [x + 30, y + 30],
    copy = (z, extra) => ({ ...z, id: uid(), name: z.name + ' copy', pts: z.pts.map(d), ...extra })
  if (g === o) {
    const c = copy(o)
    S.rooms.push(c)
    return c
  }
  const ids = new Map(g.cuts.map((c) => [c.id, uid()])),
    sh = { id: uid(), pts: g.pts.map(d), cuts: g.cuts.map((c) => ({ id: ids.get(c.id), p: d(c.p), d: [...c.d] })) }
  S.shells.push(sh)
  let mine = null
  for (const z of S.rooms.filter((r) => r.shell === g.id)) {
    const c = copy(z, { shell: sh.id, sig: Object.fromEntries(Object.entries(z.sig).map(([k, v]) => [ids.get(k), v])) })
    S.rooms.push(c)
    if (z === o) mine = c
  }
  return mine
}
// The part across the last line that parts o from exactly one other part: removing that
// line joins the two. null when o's lines all border more than one part.
function joinOf(o) {
  const g = shellOf(o)
  if (!g) return null
  for (let k = g.cuts.length - 1; k >= 0; k--) {
    const cid = g.cuts[k].id
    if (!o.sig[cid]) continue
    const want = sigKey({ ...o.sig, [cid]: -o.sig[cid] }),
      sib = S.rooms.find((r) => r.shell === g.id && sigKey(r.sig) === want)
    if (sib) return { g, cid, sib }
    return null
  }
  return null
}
// Removes that line. The bigger part keeps its name and the other's shopping list
// entries move to it; with one part left it is an ordinary room again.
function joinParts(o) {
  const j = joinOf(o)
  if (!j) return toast('Join the parts beyond the other dotted line first')
  const { g, cid, sib } = j,
    [keep, gone] = parea(o.pts) >= parea(sib.pts) ? [o, sib] : [sib, o]
  change(() => {
    g.cuts = g.cuts.filter((c) => c.id !== cid)
    delete keep.sig[cid]
    S.rooms = S.rooms.filter((r) => r !== gone)
    for (const s of S.shop) if (s.room === gone.id) s.room = keep.id
    if (S.rooms.filter((r) => r.shell === g.id).length < 2) {
      keep.pts = g.pts.map((p) => [...p])
      delete keep.shell
      delete keep.sig
      S.shells = S.shells.filter((h) => h !== g)
    } else applyShell(g)
    ui.sel = { k: 'room', id: keep.id }
    ui.vsel = null
  })
  toast(`Joined ${gone.name} into ${keep.name}`, true)
}
// Sets the outline of o's walls (the open room's, for a part of one). False, changing
// nothing, if a dotted line would no longer fit.
function setOutline(o, pts) {
  const g = geo(o)
  if (!g.cuts) {
    g.pts = pts
    return true
  }
  const was = g.pts
  g.pts = pts
  if (applyShell(g)) return true
  g.pts = was
  return false
}
function rmVertex(i) {
  const o = selObj()
  if (ui.sel?.k !== 'room' || !o || i == null) return
  const g = geo(o)
  if (g.pts.length <= 3) return toast('A room needs at least three corners')
  const snap = JSON.stringify(S)
  if (!setOutline(o, g.pts.filter((_, j) => j !== i)))
    return toast('Without that corner a dotted line would no longer fit. Move the line first.')
  ui.vsel = null
  commit(snap)
}
// Moving a whole wall: it slides along its normal, and each wall beside it keeps its
// direction and gets longer or shorter to meet it. A neighbour that runs in line with
// the wall gets a new corner instead, so the wall steps out from it. Doors and windows
// on the wall come along. wallDrag works out the plan when the drag starts; wallPts
// gives the corners for a move of d cm.
const MINW = 5
function wallDrag(o, i) {
  const pts = o.pts.map((p) => [...p]),
    n = pts.length,
    dot = (p, q) => p[0] * q[0] + p[1] * q[1],
    A = pts[i],
    B = pts[(i + 1) % n],
    L = Math.hypot(B[0] - A[0], B[1] - A[1]),
    e = [(B[0] - A[0]) / L, (B[1] - A[1]) / L],
    nv = [-e[1], e[0]]
  // far: the other end of the neighbouring wall; q: the corner it shares with this one.
  // null means the neighbour runs (nearly) in line, so it gets a step instead.
  const side = (far, q) => {
    const l = Math.hypot(q[0] - far[0], q[1] - far[1])
    if (!l) return null
    const u = [(q[0] - far[0]) / l, (q[1] - far[1]) / l],
      c = dot(u, nv)
    return Math.abs(c) > 0.17 ? { l, u, c } : null
  }
  const sa = side(pts[(i - 1 + n) % n], A),
    sb = side(pts[(i + 2) % n], B)
  // Each wall that changes stays at least MINW long: a + b·d ≥ MINW.
  let lo = -Infinity,
    hi = Infinity
  const keep = (a, b) => {
    if (b > 1e-9) lo = Math.max(lo, (MINW - a) / b)
    else if (b < -1e-9) hi = Math.min(hi, (MINW - a) / b)
  }
  if (sa) keep(sa.l, 1 / sa.c)
  if (sb) keep(sb.l, 1 / sb.c)
  keep(L, (sb ? dot(sb.u, e) / sb.c : 0) - (sa ? dot(sa.u, e) / sa.c : 0))
  const near = [i - 1, i, i + 1, i + 2].map((j) => (j + n) % n)
  return {
    i,
    pts,
    nv,
    sa,
    sb,
    lo: Math.min(lo, 0),
    hi: Math.max(hi, 0),
    // A wall along the grid snaps to grid lines and to the corners of other walls.
    ax: A[0] === B[0] || A[1] === B[1],
    w0: dot(A, nv),
    lines: outlines().flatMap((m) => m.pts.filter((_, j) => m !== o || !near.includes(j)).map((q) => dot(q, nv))),
    kids: S.items.filter((it) => onWallItem(it, A, e, L)).map((it) => ({ i: it, x: it.x, y: it.y })),
  }
}
function wallPts(g, d) {
  const n = g.pts.length,
    mv = (q, s) => {
      const [x, y] = s ? [(s.u[0] * d) / s.c, (s.u[1] * d) / s.c] : [g.nv[0] * d, g.nv[1] * d]
      return [r1(q[0] + x), r1(q[1] + y)]
    }
  if (!d) return { pts: g.pts.map((p) => [...p]), hw: g.i }
  const pts = []
  let hw = g.i
  g.pts.forEach((p, j) => {
    if (j === g.i) {
      if (!g.sa) pts.push([...p])
      hw = pts.length
      pts.push(mv(p, g.sa))
    } else if (j === (g.i + 1) % n) {
      pts.push(mv(p, g.sb))
      if (!g.sb) pts.push([...p])
    } else pts.push([...p])
  })
  return { pts, hw }
}
/* Splitting a room. A click splits along a straight line through that point, parallel to
   the nearest wall; a drag draws the line yourself. Either way the line runs from wall to
   wall through the part of the room you pointed at. */
// Drops repeated corners, corners in the middle of a straight wall and the tips of
// zero-width spikes (where a cut ran along an existing wall).
function cleanPts(pts) {
  const p = pts.map(([x, y]) => [r1(x), r1(y)])
  for (let k = 0; k < p.length && p.length > 3; ) {
    const a = p[(k - 1 + p.length) % p.length],
      b = p[k],
      c = p[(k + 1) % p.length],
      u = [b[0] - a[0], b[1] - a[1]],
      v = [c[0] - b[0], c[1] - b[1]],
      lu = Math.hypot(...u),
      lv = Math.hypot(...v)
    if (lu < 0.5 || Math.abs(u[0] * v[1] - u[1] * v[0]) < 1e-3 * lu * lv) {
      p.splice(k, 1)
      k = 0
    } else k++
  }
  return p
}
// Cuts pts along the line through q running dir, at the stretch of it that holds q.
// Gives the cut's ends X and Y and the two new outlines, or null.
function splitPts(pts, q, dir) {
  const n = pts.length
  let lo = null,
    hi = null
  for (let i = 0; i < n; i++) {
    const a = pts[i],
      b = pts[(i + 1) % n],
      e = [b[0] - a[0], b[1] - a[1]],
      den = dir[0] * e[1] - dir[1] * e[0]
    if (Math.abs(den) < 1e-9) continue
    const w = [a[0] - q[0], a[1] - q[1]],
      t = (w[0] * e[1] - w[1] * e[0]) / den,
      u = (w[0] * dir[1] - w[1] * dir[0]) / den
    if (u < -1e-9 || u > 1 + 1e-9) continue
    if (t > 1e-6 && (!hi || t < hi.t)) hi = { t, i }
    if (t < -1e-6 && (!lo || t > lo.t)) lo = { t, i }
  }
  if (!lo || !hi || lo.i === hi.i) return null
  const at = (t) => [r1(q[0] + dir[0] * t), r1(q[1] + dir[1] * t)],
    X = at(lo.t),
    Y = at(hi.t),
    A = [X],
    B = [Y]
  for (let k = (lo.i + 1) % n; ; k = (k + 1) % n) {
    A.push(pts[k])
    if (k === hi.i) break
  }
  A.push(Y)
  for (let k = (hi.i + 1) % n; ; k = (k + 1) % n) {
    B.push(pts[k])
    if (k === lo.i) break
  }
  B.push(X)
  const a = cleanPts(A),
    b = cleanPts(B)
  // each part keeps at least 0.2 m²
  if (a.length < 3 || b.length < 3 || parea(a) < 2000 || parea(b) < 2000) return null
  return { X, Y, A: a, B: b }
}
// The room under point q: the selected one if it is there, else the one drawn on top.
function roomAt(q) {
  const s = selObj()
  if (ui.sel?.k === 'room' && s && pip(q.x, q.y, s.pts)) return s
  return [...S.rooms].reverse().find((m) => pip(q.x, q.y, m.pts)) || null
}
// Click: split through q. Along the nearest wall, at a snapped distance from it, or at the
// angle the line was turned to (ui.cutAng, degrees) through the snapped point.
function cutAt(q) {
  const m = roomAt(q)
  if (!m) return null
  if (ui.cutAng != null) {
    const a = (ui.cutAng * Math.PI) / 180,
      dir = [Math.round(Math.cos(a) * 1e9) / 1e9, Math.round(Math.sin(a) * 1e9) / 1e9],
      p = [sn(q.x), sn(q.y)]
    if (!pip(p[0], p[1], m.pts) || edges(m.pts).some(([u, v]) => dseg(p[0], p[1], u, v) < 5)) return null
    const c = splitPts(m.pts, p, dir)
    if (!c) return null
    return { ...c, id: m.id, q: p, dir, lp: [(c.X[0] + c.Y[0]) / 2, (c.X[1] + c.Y[1]) / 2], label: `${Math.round(ui.cutAng)}°` }
  }
  let w = null,
    best = Infinity
  for (const x of roomWalls(m.pts)) {
    const dd = dseg(q.x, q.y, x.a, x.b)
    if (dd < best) {
      best = dd
      w = x
    }
  }
  if (!w) return null
  const ax = Math.abs(w.d[0]) < 1e-9 || Math.abs(w.d[1]) < 1e-9
  let p = [q.x, q.y],
    off = (w.a[0] - q.x) * w.n[0] + (w.a[1] - q.y) * w.n[1]
  if (ax) {
    p = Math.abs(w.d[0]) > 0.5 ? [q.x, sn(q.y)] : [sn(q.x), q.y]
    off = (w.a[0] - p[0]) * w.n[0] + (w.a[1] - p[1]) * w.n[1]
  } else {
    const o = sn(off)
    p = [q.x + (off - o) * w.n[0], q.y + (off - o) * w.n[1]]
    off = o
  }
  if (off < 10 || !pip(p[0], p[1], m.pts)) return null
  const c = splitPts(m.pts, p, w.d)
  if (!c) return null
  const foot = [p[0] + w.n[0] * off, p[1] + w.n[1] * off]
  return {
    ...c,
    id: m.id,
    q: p,
    dir: w.d,
    dim: [foot, p],
    lp: [(foot[0] + p[0]) / 2, (foot[1] + p[1]) / 2],
    label: `${(off / 100).toFixed(2)} m`,
  }
}
// Drag from p0 to p1: the line through p0 towards p1, square to the room's walls when
// close to that, else in 15° steps.
function cutLine(p0, p1) {
  const mid = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 },
    m = roomAt(mid)
  if (!m || Math.hypot(p1.x - p0.x, p1.y - p0.y) < 1) return null
  let ang = Math.atan2(p1.y - p0.y, p1.x - p0.x),
    best = (8 * Math.PI) / 180,
    pick = null
  for (const w of roomWalls(m.pts)) {
    const a = Math.atan2(w.d[1], w.d[0])
    for (const c of [a, a + Math.PI / 2]) {
      const t = (((ang - c) % Math.PI) + Math.PI) % Math.PI,
        diff = Math.min(t, Math.PI - t)
      if (diff < best) {
        best = diff
        pick = c
      }
    }
  }
  ang = pick ?? Math.round(ang / (Math.PI / 12)) * (Math.PI / 12)
  const dir = [Math.round(Math.cos(ang) * 1e9) / 1e9, Math.round(Math.sin(ang) * 1e9) / 1e9],
    s = [sn(p0.x), sn(p0.y)],
    t = (mid.x - s[0]) * dir[0] + (mid.y - s[1]) * dir[1],
    q = [r1(s[0] + dir[0] * t), r1(s[1] + dir[1] * t)]
  if (!pip(q[0], q[1], m.pts)) return null
  const c = splitPts(m.pts, q, dir)
  if (!c) return null
  return {
    ...c,
    id: m.id,
    q,
    dir,
    lp: [(c.X[0] + c.Y[0]) / 2, (c.X[1] + c.Y[1]) / 2],
    label: `${(Math.hypot(c.Y[0] - c.X[0], c.Y[1] - c.X[1]) / 100).toFixed(2)} m`,
  }
}
function setMode(m) {
  ui.mode = m
  ui.cut = null
  if (m) ui.cutAng = null
  renderPlan()
}
// Turns the split line 15° (s = 1 clockwise, -1 back), or lays it along the walls again (0).
function turnCut(s) {
  if (ui.mode !== 'split') return
  if (!s) ui.cutAng = null
  else {
    const d = (ui.cut || (ui.hover && ui.cutAng == null ? cutAt(ui.hover) : null))?.dir,
      base = ui.cutAng ?? (d ? (Math.atan2(d[1], d[0]) * 180) / Math.PI : 0)
    ui.cutAng = Math.round(((((base + s * 15) % 180) + 180) % 180) * 10) / 10
  }
  if (ui.hover) ui.cut = cutAt(ui.hover)
  renderPlan()
}
// With a wall, the bigger part keeps the room (its id, name and shopping list links) and
// the other part becomes a new room with the same colours, selected so it can be named
// straight away. Open, the room keeps its walls and only gains a dotted line: see openSplit.
function doSplit(cut) {
  const m = S.rooms.find((r) => r.id === cut.id)
  if (!m) return
  if (ui.splitOpen) return openSplit(m, cut)
  if (m.shell)
    return toast(`${m.name} is part of an open room, so it can only be parted with a dotted line. Choose Open.`)
  const [keep, part] = parea(cut.A) >= parea(cut.B) ? [cut.A, cut.B] : [cut.B, cut.A],
    nr = { id: uid(), name: 'Room ' + (S.rooms.length + 1), pts: part, floor: m.floor, wall: m.wall, pal: m.pal }
  change(() => {
    m.pts = keep
    S.rooms.splice(S.rooms.indexOf(m) + 1, 0, nr)
    ui.sel = { k: 'room', id: nr.id }
    ui.vsel = null
    ui.mode = null
    ui.cut = null
  })
  toast(`Split ${m.name} with a wall. Name the new part on the right.`, true)
}
// An open split adds a line to the room's outline (making it an open room if it was not
// one yet). The part on the bigger side keeps the room; the other is a new part.
function openSplit(m, cut) {
  const sh = shellOf(m),
    c = { id: uid(), p: [r1(cut.q[0]), r1(cut.q[1])], d: cut.dir },
    cv = carve({ pts: sh ? sh.pts : m.pts, cuts: [...(sh ? sh.cuts : []), c] }),
    two = cv?.pieces.filter((p) => p.sig[c.id]) || []
  if (two.length !== 2) return toast('That line does not part the room cleanly. Try a little further from the walls.')
  const [keep, part] = parea(two[0].pts) >= parea(two[1].pts) ? two : [two[1], two[0]],
    nr = { id: uid(), name: 'Room ' + (S.rooms.length + 1), pts: part.pts, floor: m.floor, wall: m.wall, pal: m.pal }
  change(() => {
    let g = sh
    if (!g) {
      g = { id: uid(), pts: m.pts.map((p) => [...p]), cuts: [] }
      S.shells.push(g)
    }
    g.cuts.push(c)
    m.shell = nr.shell = g.id
    m.sig = keep.sig
    nr.sig = part.sig
    S.rooms.splice(S.rooms.indexOf(m) + 1, 0, nr)
    applyShell(g)
    ui.sel = { k: 'room', id: nr.id }
    ui.vsel = null
    ui.mode = null
    ui.cut = null
  })
  toast(`Parted ${m.name} with a dotted line. It is still one room. Name the new part on the right.`, true)
}

/* Connecting rooms. First whole rooms slide, with their furniture, until facing walls meet
   and walls along the same side line up, so every room keeps its size. Rooms whose walls
   already meet move as one, and the biggest such group stays put. Then walls that still
   miss a little, because the sizes don't quite add up, are moved to meet; a wall that
   already meets another room stays where it is. Walls further apart than REACH are left. */
const REACH = 75,
  ALIGN = 20
function wallLinks(rooms) {
  const E = rooms.flatMap((m, ri) => roomWalls(m.pts).map((w) => ({ ...w, ri }))),
    links = []
  for (let i = 0; i < E.length; i++)
    for (let j = i + 1; j < E.length; j++) {
      if (E[i].ri === E[j].ri) continue
      const r = wallPair(E[i], E[j])
      if (r && (r.facing ? r.gap <= REACH && r.ov >= 20 : r.gap <= ALIGN && r.ov >= -REACH)) links.push({ i, j, ...r })
    }
  return { E, links: links.sort((a, b) => a.gap - b.gap) }
}
// The move that best puts each wall in cons (normal n) on its target (d along n).
// Facing walls decide. Walls that should line up only count in a direction nothing else
// fixes, and then only the one nearest to lining up already: a room that is wider than
// its neighbours lines up with one end and sticks out at the other.
function slideFor(cons) {
  const use = cons.filter((c) => c.facing),
    dot = (a, b) => a.n[0] * b.n[0] + a.n[1] * b.n[1]
  for (const c of cons.filter((c) => !c.facing).sort((a, b) => Math.abs(a.d) - Math.abs(b.d)))
    if (!use.length || (use.every((u) => Math.abs(dot(u, use[0])) > 0.99) && Math.abs(dot(c, use[0])) < 0.1))
      use.push(c)
  let a = 0,
    b = 0,
    c = 0,
    u = 0,
    v = 0
  for (const k of use) {
    const [x, y] = k.n
    a += k.w * x * x
    b += k.w * x * y
    c += k.w * y * y
    u += k.w * k.d * x
    v += k.w * k.d * y
  }
  const det = a * c - b * b
  if (det > 1e-6 * (a + c) ** 2) return [(c * u - b * v) / det, (a * v - b * u) / det]
  const m = use[0].n,
    s = use.reduce((s, k) => s + k.w * k.d * Math.sign(k.n[0] * m[0] + k.n[1] * m[1]), 0) / use.reduce((s, k) => s + k.w, 0)
  return [m[0] * s, m[1] * s]
}
function slideRooms(rooms, items) {
  const { E, links } = wallLinks(rooms),
    g = rooms.map((_, i) => i),
    gf = (i) => (g[i] === i ? i : (g[i] = gf(g[i])))
  for (const l of links) if (l.facing && l.gap < 0.5) g[gf(E[l.i].ri)] = gf(E[l.j].ri)
  const gOf = (e) => gf(E[e].ri),
    size = new Map()
  rooms.forEach((m, i) => size.set(gf(i), (size.get(gf(i)) || 0) + parea(m.pts)))
  // furniture goes with its room, doors and windows with their wall
  const carry = items.map((it) => {
    const w = E.find((w) => onWallItem(it, w.a, w.d, w.L)),
      ri = w ? w.ri : rooms.findIndex((m) => inRoom(it, m))
    return ri < 0 ? -1 : gf(ri)
  })
  const between = (l) => gOf(l.i) !== gOf(l.j),
    off = new Map(),
    placed = new Set()
  let moved = 0
  for (;;) {
    let best = null
    for (const root of size.keys()) {
      if (placed.has(root)) continue
      const ls = links.filter(
        (l) => between(l) && ((gOf(l.i) === root && placed.has(gOf(l.j))) || (gOf(l.j) === root && placed.has(gOf(l.i)))),
      )
      const w = ls.reduce((s, l) => s + (l.facing ? l.ov : 1), 0)
      if (ls.length && (!best || w > best.w)) best = { root, ls, w }
    }
    if (!best) {
      // nothing left touches what is placed: start again from the biggest group with neighbours
      const rest = [...size.keys()].filter(
        (r) => !placed.has(r) && links.some((l) => between(l) && (gOf(l.i) === r || gOf(l.j) === r)),
      )
      if (!rest.length) break
      placed.add(rest.sort((a, b) => size.get(b) - size.get(a))[0])
      continue
    }
    const t = slideFor(
      best.ls.map((l) => {
        const [me, ot] = gOf(l.i) === best.root ? [E[l.i], E[l.j]] : [E[l.j], E[l.i]],
          o = off.get(gf(ot.ri)) || [0, 0]
        return {
          n: me.n,
          d: (ot.c[0] + o[0] - me.c[0]) * me.n[0] + (ot.c[1] + o[1] - me.c[1]) * me.n[1],
          w: l.facing ? l.ov : 1,
          facing: l.facing,
        }
      }),
    ).map(Math.round)
    placed.add(best.root)
    if (Math.hypot(...t) < 0.05) continue
    off.set(best.root, t)
    rooms.forEach((m, i) => {
      if (gf(i) !== best.root) return
      m.pts = m.pts.map(([x, y]) => [r1(x + t[0]), r1(y + t[1])])
      for (const c of m.cuts || []) c.p = [r1(c.p[0] + t[0]), r1(c.p[1] + t[1])]
      moved++
    })
    items.forEach((it, k) => {
      if (carry[k] !== best.root) return
      it.x = r1(it.x + t[0])
      it.y = r1(it.y + t[1])
    })
  }
  return moved
}
// Moves walls (index in E → shift) and lets the corners follow: each corner goes where its
// two walls' new lines cross. Refuses, changing nothing, if a wall would flip or shrink
// below MINW.
function shiftWalls(rooms, E, sh) {
  const byRoom = new Map()
  for (const [e, s] of sh) {
    const { ri, k } = E[e]
    if (!byRoom.has(ri)) byRoom.set(ri, new Map())
    byRoom.get(ri).set(k, s)
  }
  const next = []
  for (const [ri, ks] of byRoom) {
    const pts = rooms[ri].pts,
      n = pts.length
    const np = pts.map((v, k) => {
      const sp = ks.get((k - 1 + n) % n),
        sq = ks.get(k)
      if (!sp && !sq) return v
      const a = pts[(k - 1 + n) % n],
        b = pts[(k + 1) % n],
        dp = [v[0] - a[0], v[1] - a[1]],
        dq = [b[0] - v[0], b[1] - v[1]],
        cr = dp[0] * dq[1] - dp[1] * dq[0],
        s1 = sp || [0, 0],
        s2 = sq || [0, 0]
      if (Math.abs(cr) < 0.17 * Math.hypot(...dp) * Math.hypot(...dq) || !cr) {
        const s = sp || sq
        return [r1(v[0] + s[0]), r1(v[1] + s[1])]
      }
      const r = [s2[0] - s1[0], s2[1] - s1[1]],
        t = (r[0] * dq[1] - r[1] * dq[0]) / cr
      return [r1(v[0] + s1[0] + t * dp[0]), r1(v[1] + s1[1] + t * dp[1])]
    })
    const ok =
      Math.sign(sarea(np)) === Math.sign(sarea(pts)) &&
      np.every((p, k) => {
        const q = np[(k + 1) % n],
          o = [pts[(k + 1) % n][0] - pts[k][0], pts[(k + 1) % n][1] - pts[k][1]],
          w = [q[0] - p[0], q[1] - p[1]],
          ol = Math.hypot(...o)
        return ol < 1 || (w[0] * o[0] + w[1] * o[1] > 0 && Math.hypot(...w) >= Math.min(MINW, ol))
      })
    if (!ok) return false
    next.push([ri, np])
  }
  for (const [ri, np] of next) rooms[ri].pts = np
  return true
}
function meetWalls(rooms, items) {
  const { E, links } = wallLinks(rooms),
    par = E.map((_, i) => i),
    mem = E.map((_, i) => [i]),
    find = (i) => (par[i] === i ? i : (par[i] = find(par[i]))),
    fixed = new Set()
  for (const l of links) if (l.facing && l.gap < 0.5) fixed.add(l.i).add(l.j)
  const unite = (i, j) => {
    const a = find(i),
      b = find(j)
    if (a === b) return
    const nr = E[i].n,
      co = (e) => E[e].c[0] * nr[0] + E[e].c[1] * nr[1]
    // never two walls of one room, or two walls that already meet rooms, on different lines
    for (const x of mem[a])
      for (const y of mem[b])
        if (Math.abs(co(x) - co(y)) >= 0.5 && (E[x].ri === E[y].ri || (fixed.has(x) && fixed.has(y)))) return
    par[b] = a
    mem[a] = mem[a].concat(mem[b])
  }
  // a room's walls that carry on in a straight line move together
  const same = (u, v) => Math.abs(u[0] - v[0]) < 0.01 && Math.abs(u[1] - v[1]) < 0.01
  E.forEach((p, i) =>
    E.forEach((q, j) => {
      if (j > i && p.ri === q.ri && (same(p.b, q.a) || same(q.b, p.a)) && wallPair(p, q)?.gap < 0.5) unite(i, j)
    }),
  )
  // only facing walls: walls along the same side that miss a little don't leave a gap
  for (const l of links) if (l.facing) unite(l.i, l.j)
  const plans = []
  E.forEach((_, i) => {
    const ms = mem[i]
    if (find(i) !== i || new Set(ms.map((e) => E[e].ri)).size < 2) return
    const nr = E[i].n,
      co = (e) => E[e].c[0] * nr[0] + E[e].c[1] * nr[1],
      fx = ms.find((e) => fixed.has(e)),
      to =
        fx !== undefined
          ? co(fx)
          : Math.round(ms.reduce((s, e) => s + E[e].L * co(e), 0) / ms.reduce((s, e) => s + E[e].L, 0)),
      sh = new Map()
    for (const e of ms) {
      const dl = to - co(e)
      if (Math.abs(dl) >= 0.05) sh.set(e, [nr[0] * dl, nr[1] * dl])
    }
    if (sh.size) plans.push({ sh, far: Math.max(...[...sh.values()].map((s) => Math.hypot(...s))) })
  })
  const done = new Set()
  let walls = 0
  for (const { sh } of plans.sort((a, b) => a.far - b.far)) {
    if (!shiftWalls(rooms, E, sh)) continue
    walls += sh.size
    for (const [e, s] of sh)
      for (const it of items)
        if (!done.has(it) && onWallItem(it, E[e].a, E[e].d, E[e].L)) {
          it.x = r1(it.x + s[0])
          it.y = r1(it.y + s[1])
          done.add(it)
        }
  }
  return walls
}
// Works on copies, so nothing changes unless it all works out. An open room moves and
// meets its neighbours as one room; its parts follow its outline afterwards.
function connectRooms() {
  if (outlines().length < 2) return toast('Add at least two rooms first')
  const rooms = JSON.parse(JSON.stringify(S.rooms)),
    shells = JSON.parse(JSON.stringify(S.shells)),
    items = JSON.parse(JSON.stringify(S.items)),
    phys = outlines(rooms, shells),
    moved = slideRooms(phys, items),
    walls = meetWalls(phys, items)
  if (!moved && !walls)
    return toast(`Nothing to connect. Rooms connect when their walls are less than ${REACH} cm apart.`)
  if (!shells.every((sh) => applyShell(sh, rooms)))
    return toast('Connecting would move a wall past a dotted line, so nothing was changed')
  change(() => {
    S.rooms = rooms
    S.shells = shells
    S.items = items
  })
  const n = (k, w) => `${k} ${w}${k > 1 ? 's' : ''}`
  toast(
    (moved ? `Moved ${n(moved, 'room')}${walls ? ` and ${n(walls, 'wall')}` : ''}` : `Moved ${n(walls, 'wall')}`) +
      ' so the walls meet',
    true,
  )
}

// Resize cursor pointing across the wall from a to b.
function wallCursor(a, b) {
  const g = ((((Math.atan2(b[0] - a[0], a[1] - b[1]) * 180) / Math.PI) % 180) + 180) % 180
  return g < 22.5 || g >= 157.5 ? 'ew-resize' : g < 67.5 ? 'nwse-resize' : g < 112.5 ? 'ns-resize' : 'nesw-resize'
}
function act(a) {
  const o = selObj(),
    k = ui.sel?.k
  switch (a) {
    case 'undo':
      return undo()
    case 'redo':
      return redo()
    case 'zin':
    case 'zout': {
      const r = svg.getBoundingClientRect()
      zoomAt(r.left + r.width / 2, r.top + r.height / 2, a === 'zin' ? 1.25 : 0.8)
      renderPlan()
      return persist()
    }
    case 'fit':
      ui.view = null
      renderPlan()
      return persist()
    case 'snap':
      ui.snap = !ui.snap
      renderPlan()
      return persist()
    case 'labels':
      ui.labels = !ui.labels
      renderPlan()
      return persist()
    case 'empty':
      return (
        change(() => {
          S = blank(S.name, S.cur)
          ui.sel = null
          ui.view = null
          ui.board = null
        }),
        toast('Cleared. Your sample is one undo away.', true)
      )
    case 'keep':
      return change(() => {
        S.sample = false
      })
    case '3d':
      return open3D(k === 'room' ? o.id : k === 'item' ? roomOf(o)?.id || 'all' : 'all')
    case 'split':
      return setMode(ui.mode === 'split' ? null : 'split')
    case 'connect':
      return connectRooms()
  }
  if (!o) return
  if (a === 'del') {
    // a part of an open room goes with the whole room
    const sp = k === 'room' ? space(o) : null,
      kd = sp ? sp.kids.map((c) => c.i) : []
    change(() => {
      if (sp) {
        S.rooms = S.rooms.filter((x) => !sp.zs.includes(x))
        S.shells = S.shells.filter((h) => h !== sp.g)
        S.items = S.items.filter((i) => !kd.includes(i))
      } else S.items = S.items.filter((x) => x !== o)
      ui.sel = null
    })
    const what = sp && sp.zs.length > 1 ? sp.zs.map((z) => z.name).join(' and ') : o.name || o.n
    toast(`Deleted ${what}${kd.length ? ` and the ${kd.length} pieces in it` : ''}`, true)
  } else if (a === 'rmv') rmVertex(ui.vsel)
  else if (a === 'dup')
    change(() => {
      const c = k === 'room' ? dupSpace(o) : { ...o, id: uid(), x: o.x + 30, y: o.y + 30 }
      if (k === 'item') S.items.push(c)
      ui.sel = { k, id: c.id }
      ui.vsel = null
    })
  else if (a === 'rot' && k === 'item')
    change(() => {
      o.r = ((o.r || 0) + 90) % 360
    })
  else if (a === 'mirror' && k === 'item')
    change(() => {
      if (o.fx) delete o.fx
      else o.fx = true
    })
  else if (a === 'swing' && k === 'item')
    // into the room on the other side of the wall, still hinged at the same end: turn it
    // round its wall line and mirror it
    change(() => {
      const th = ((o.r || 0) * Math.PI) / 180
      o.x = r1(o.x - o.d * Math.sin(th))
      o.y = r1(o.y + o.d * Math.cos(th))
      o.r = ((o.r || 0) + 180) % 360
      if (o.fx) delete o.fx
      else o.fx = true
    })
  else if (a === 'rot' && k === 'room') {
    const sp = space(o)
    change(() => turnSpace(sp, 90))
  } else if (a === 'join' && k === 'room') joinParts(o)
  else if (a === 'back' && k === 'item')
    change(() => {
      S.items = [o, ...S.items.filter((x) => x !== o)]
    })
  else if (a === 'toshop' && k === 'item') {
    const rm = roomOf(o)
    openShop(
      null,
      { name: o.n, room: rm?.id || '', color: o.c, shape: String(PALL.findIndex((p) => p.t === o.t)) },
      o.id,
    )
  } else if (a === 'openshop' && o.shop) openShop(o.shop)
}
$('#lib').addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (!b) return
  if (b.dataset.room !== undefined) addRoom(+b.dataset.room)
  else if (b.dataset.p) addPreset(PALL[+b.dataset.p])
})
$('#stage').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act]'),
    so = e.target.closest('button[data-sopen]'),
    tu = e.target.closest('button[data-turn]')
  if (b) act(b.dataset.act)
  else if (so) {
    ui.splitOpen = so.dataset.sopen === '1'
    renderPlan()
  } else if (tu) turnCut(+tu.dataset.turn)
})
const insp = $('#insp')
insp.addEventListener('change', (e) => {
  const t = e.target,
    o = selObj()
  if (!o) return
  if (t.dataset.e !== undefined) {
    const v = parseFloat(t.value)
    if (!(v >= 5)) return renderInsp()
    const g = geo(o),
      i = +t.dataset.e,
      n = g.pts.length,
      a = g.pts[i],
      b = g.pts[(i + 1) % n],
      L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1,
      np = g.pts.map((q) => [...q]),
      snap = JSON.stringify(S)
    np[(i + 1) % n] = [Math.round(a[0] + ((b[0] - a[0]) / L) * v), Math.round(a[1] + ((b[1] - a[1]) / L) * v)]
    if (!setOutline(o, np)) {
      toast('At that length a dotted line would no longer fit. Move the line first.')
      return renderInsp()
    }
    return commit(snap)
  }
  const f = t.dataset.f
  if (!f) return
  let v = t.value
  if (['w', 'h', 'd', 'r'].includes(f)) {
    v = parseFloat(v)
    if (!isFinite(v)) return renderInsp()
    if (f !== 'r') v = clamp(v, 5, 5000)
  }
  if (ui.sel.k === 'room' && (f === 'w' || f === 'h')) {
    const b = bb(o.pts),
      q = v / ((f === 'w' ? b.w : b.h) || 1)
    return change(() => {
      o.pts = o.pts.map(([x, y]) =>
        f === 'w' ? [Math.round(b.x + (x - b.x) * q), y] : [x, Math.round(b.y + (y - b.y) * q)],
      )
    })
  }
  change(() => {
    if (f === 'r') o.r = ((v % 360) + 360) % 360
    else o[f] = v
  })
})
insp.addEventListener('focusin', (e) => {
  if (e.target.dataset.e !== undefined) {
    ui.hwall = +e.target.dataset.e
    renderPlan()
  }
})
insp.addEventListener('focusout', (e) => {
  if (e.target.dataset.e !== undefined) {
    ui.hwall = null
    renderPlan()
  }
})
insp.addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (!b) return
  if (b.dataset.col) {
    const o = selObj(),
      tg = b.dataset.tg || (ui.sel.k === 'room' ? 'floor' : 'c')
    change(() => {
      o[tg] = b.dataset.col
    })
  } else if (b.dataset.selroom) {
    ui.sel = { k: 'room', id: b.dataset.selroom }
    renderPlan()
    renderInsp()
  } else if (b.dataset.act) act(b.dataset.act)
})

const pt = (e) => {
  const r = svg.getBoundingClientRect(),
    v = ui.view
  return { x: v.x + (e.clientX - r.left) / v.k, y: v.y + (e.clientY - r.top) / v.k }
}
let drag = null,
  lastCut = 0
const pts = new Map()
svg.addEventListener('pointerdown', (e) => {
  if (e.button === 2 || !ui.view) return
  pts.set(e.pointerId, [e.clientX, e.clientY])
  try {
    svg.setPointerCapture(e.pointerId)
  } catch (x) {}
  if (pts.size === 2) {
    if (drag?.moved && drag.snap) {
      hist.push(drag.snap)
      fut = []
    }
    const [a, b] = [...pts.values()]
    drag = { m: 'pinch', d0: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, k0: ui.view.k }
    return
  }
  if (pts.size > 2) return
  const p = pt(e),
    h = e.target.closest('[data-h]'),
    t = e.target.closest('[data-k]')
  if (e.button === 1) {
    drag = { m: 'pan', cx: e.clientX, cy: e.clientY, v: { ...ui.view } }
    return
  }
  if (ui.mode === 'split') {
    drag = { m: 'cut', p, moved: false }
    ui.cut = cutAt(p)
    sched()
    return
  }
  if (h && selObj()) {
    // a room's handles work on its walls: the whole open room's, for a part of one
    const o = selObj(),
      g = ui.sel.k === 'room' ? geo(o) : null,
      hn = h.dataset.h,
      snap = JSON.stringify(S)
    if (hn[0] === 'm') {
      const i = +hn.slice(1),
        a = g.pts[i],
        b = g.pts[(i + 1) % g.pts.length],
        np = g.pts.map((q) => [...q])
      np.splice(i + 1, 0, [sn((a[0] + b[0]) / 2), sn((a[1] + b[1]) / 2)])
      if (!setOutline(o, np)) return
      ui.vsel = i + 1
      drag = { m: 'v', vi: i + 1, p, snap, moved: true }
      renderPlan()
      return
    }
    if (hn[0] === 'v') {
      ui.vsel = +hn.slice(1)
      drag = { m: 'v', vi: ui.vsel, p, snap, moved: false }
      renderPlan()
      renderInsp()
      return
    }
    if (hn[0] === 'w') {
      const i = +hn.slice(1)
      ui.vsel = null
      drag = { m: 'w', g: wallDrag(g, i), hw: i, p, snap, moved: false }
      renderPlan()
      renderInsp()
      return
    }
    if (hn[0] === 'c' || hn[0] === 'k') {
      // a dotted line: move it across (c) or turn it about its middle (k)
      const i = +hn.slice(1),
        c = g.cuts[i]
      if (!c) return
      ui.vsel = null
      drag = {
        m: hn[0] === 'c' ? 'cmove' : 'cturn',
        i,
        c,
        p0: [...c.p],
        d0: [...c.d],
        // the turn handle's angle from the line, so the line turns with the handle
        off: Math.atan2(c.d[1], c.d[0]) - Math.atan2(p.y - c.p[1], p.x - c.p[0]),
        p,
        snap,
        moved: false,
      }
      renderPlan()
      return
    }
    drag = {
      m: hn,
      p,
      o: JSON.parse(JSON.stringify(o)),
      sp: hn === 'rrot' ? space(o) : null,
      snap,
      moved: false,
    }
    return
  }
  if (t) {
    const same = ui.sel && ui.sel.id === t.dataset.id
    ui.sel = { k: t.dataset.k, id: t.dataset.id }
    if (!same) ui.vsel = null
    const o = selObj()
    drag = {
      m: 'move',
      p,
      o: JSON.parse(JSON.stringify(o)),
      sp: ui.sel.k === 'room' ? space(o) : null,
      snap: JSON.stringify(S),
      moved: false,
    }
    renderPlan()
    renderInsp()
    return
  }
  const had = !!ui.sel
  ui.sel = null
  drag = { m: 'pan', cx: e.clientX, cy: e.clientY, v: { ...ui.view } }
  if (had) {
    renderPlan()
    renderInsp()
  }
})
svg.addEventListener('pointermove', (e) => {
  if (pts.has(e.pointerId)) pts.set(e.pointerId, [e.clientX, e.clientY])
  if (!drag) {
    // show where a click would split
    if (ui.mode === 'split' && ui.view && e.pointerType !== 'touch') {
      ui.hover = pt(e)
      ui.cut = cutAt(ui.hover)
      sched()
    }
    return
  }
  if (drag.m === 'cut') {
    const p = pt(e)
    ui.hover = p
    if (!drag.moved && Math.hypot(p.x - drag.p.x, p.y - drag.p.y) * ui.view.k < 6) return
    drag.moved = true
    ui.cut = cutLine(drag.p, p)
    return sched()
  }
  if (drag.m === 'pinch') {
    if (pts.size < 2) return
    const [a, b] = [...pts.values()]
    zoomAt(
      (a[0] + b[0]) / 2,
      (a[1] + b[1]) / 2,
      (drag.k0 * Math.hypot(a[0] - b[0], a[1] - b[1])) / drag.d0 / ui.view.k,
    )
    return sched()
  }
  if (drag.m === 'pan') {
    ui.view.x = drag.v.x - (e.clientX - drag.cx) / ui.view.k
    ui.view.y = drag.v.y - (e.clientY - drag.cy) / ui.view.k
    drag.moved = true
    return sched()
  }
  const o = selObj()
  if (!o) return
  const p = pt(e),
    dx = p.x - drag.p.x,
    dy = p.y - drag.p.y,
    a = drag.o
  if (!drag.moved && Math.hypot(dx, dy) * ui.view.k < 3) return
  drag.moved = true
  if (drag.m === 'move') {
    if (drag.sp) {
      const f = drag.sp.o.g.pts[0]
      slideSpace(drag.sp, sn(f[0] + dx) - f[0], sn(f[1] + dy) - f[1])
    } else {
      o.x = sn(a.x + dx)
      o.y = sn(a.y + dy)
      o.r = a.r
      // doors and windows settle into a wall near them (hold Alt to place them freely)
      const f = (o.t === 'door' || o.t === 'window') && !e.altKey && wallFit(o)
      if (f) Object.assign(o, f)
    }
  } else if (drag.m === 'rrot') {
    const b = bb(drag.sp.o.g.pts),
      ang = (Math.atan2(p.y - (b.y + b.h / 2), p.x - (b.x + b.w / 2)) * 180) / Math.PI + 90
    let g = e.altKey ? Math.round(ang) : Math.round(ang / 15) * 15
    g = ((g % 360) + 360) % 360
    if (g > 180) g -= 360
    drag.ang = g
    turnSpace(drag.sp, g)
  } else if (drag.m === 'cmove') {
    // across the line, snapped: a line along the grid lands on grid lines
    const { c, p0, d0 } = drag,
      L = Math.hypot(...d0) || 1,
      n = [-d0[1] / L, d0[0] / L]
    let q
    if (Math.abs(d0[1]) < 1e-9) q = [p0[0], sn(p0[1] + dy)]
    else if (Math.abs(d0[0]) < 1e-9) q = [sn(p0[0] + dx), p0[1]]
    else {
      const t = sn(dx * n[0] + dy * n[1])
      q = [r1(p0[0] + n[0] * t), r1(p0[1] + n[1] * t)]
    }
    const was = c.p
    c.p = q
    if (!applyShell(geo(o))) c.p = was
  } else if (drag.m === 'cturn') {
    // turns with the handle; snaps along or square to the room's walls, else 15° steps (Alt: free)
    const { c, p0 } = drag,
      raw = Math.atan2(p.y - p0[1], p.x - p0[0]) + drag.off,
      deg = (raw * 180) / Math.PI
    let to = e.altKey ? Math.round(deg) : Math.round(deg / 15) * 15
    if (!e.altKey) {
      let best = 5
      for (const w of roomWalls(geo(o).pts)) {
        const wa = (Math.atan2(w.d[1], w.d[0]) * 180) / Math.PI,
          df = ((((deg - wa) % 90) + 135) % 90) - 45
        if (Math.abs(df) < best) {
          best = Math.abs(df)
          to = deg - df
        }
      }
    }
    const r = (to * Math.PI) / 180,
      was = [c.p, c.d]
    c.p = [...p0]
    c.d = [Math.round(Math.cos(r) * 1e9) / 1e9, Math.round(Math.sin(r) * 1e9) / 1e9]
    if (applyShell(geo(o))) drag.ang = Math.round((((to % 180) + 180) % 180) * 10) / 10
    else [c.p, c.d] = was
  } else if (drag.m === 'v') {
    const G = geo(o),
      n = G.pts.length,
      vi = drag.vi,
      pr = G.pts[(vi - 1 + n) % n],
      nx = G.pts[(vi + 1) % n]
    let x = sn(p.x),
      y = sn(p.y)
    if (e.shiftKey) {
      const ex = p.x - pr[0],
        ey = p.y - pr[1],
        L = Math.hypot(ex, ey),
        an = Math.round(Math.atan2(ey, ex) / (Math.PI / 12)) * (Math.PI / 12)
      x = Math.round(pr[0] + L * Math.cos(an))
      y = Math.round(pr[1] + L * Math.sin(an))
    } else {
      const tl = 9 / ui.view.k
      for (const q of [pr, nx]) {
        if (Math.abs(x - q[0]) < tl) x = q[0]
        if (Math.abs(y - q[1]) < tl) y = q[1]
      }
    }
    const np = G.pts.map((q) => [...q])
    np[vi] = [x, y]
    setOutline(o, np)
  } else if (drag.m === 'w') {
    const g = drag.g,
      raw = dx * g.nv[0] + dy * g.nv[1]
    let d = sn(raw)
    if (g.ax) {
      const w = g.w0 + raw
      let best = 9 / ui.view.k
      d = sn(w) - g.w0
      for (const c of g.lines)
        if (Math.abs(w - c) < best) {
          best = Math.abs(w - c)
          d = c - g.w0
        }
    }
    d = clamp(d, g.lo, g.hi)
    const r = wallPts(g, d)
    // past a dotted line the wall stops where it last fitted
    if (!setOutline(o, r.pts)) return
    drag.hw = r.hw
    for (const c of g.kids) {
      c.i.x = r1(c.x + g.nv[0] * d)
      c.i.y = r1(c.y + g.nv[1] * d)
    }
  } else if (drag.m === 'rot') {
    const ang = (Math.atan2(p.y - (a.y + a.d / 2), p.x - (a.x + a.w / 2)) * 180) / Math.PI + 90
    o.r = (((e.altKey ? Math.round(ang) : Math.round(ang / 15) * 15) % 360) + 360) % 360
  }
  sched()
})
const endDrag = (e) => {
  pts.delete(e.pointerId)
  if (!drag) return
  if (drag.m === 'pinch') {
    if (pts.size < 2) {
      drag = null
      persist()
    }
    return
  }
  if (drag.m === 'cut') {
    const c = e.type === 'pointerup' && ui.cut
    drag = null
    if (c) {
      lastCut = Date.now()
      doSplit(c)
    } else {
      if (e.type === 'pointerup') toast('Point inside a room, away from its walls, to split it')
      sched()
    }
    return
  }
  if (drag.moved && drag.snap) {
    hist.push(drag.snap)
    if (hist.length > 120) hist.shift()
    fut = []
    renderInsp()
  }
  if (drag.moved) persist()
  const redraw = drag.m !== 'pan'
  drag = null
  if (redraw) sched()
}
svg.addEventListener('pointerleave', () => {
  if (ui.mode && !drag && ui.cut) {
    ui.cut = null
    sched()
  }
})
svg.addEventListener('dblclick', (e) => {
  // a quick second click after a split is not a request for 3D
  if (ui.mode || Date.now() - lastCut < 600) return
  const h = e.target.closest('[data-h]')
  if (h) {
    if (h.dataset.h[0] === 'v') rmVertex(+h.dataset.h.slice(1))
    return
  }
  const t = e.target.closest('[data-k]')
  if (!t) return
  const o = (t.dataset.k === 'room' ? S.rooms : S.items).find((x) => x.id === t.dataset.id)
  if (!o) return
  open3D(t.dataset.k === 'room' ? o.id : roomOf(o)?.id || 'all')
})
svg.addEventListener('pointerup', endDrag)
svg.addEventListener('pointercancel', endDrag)
svg.addEventListener(
  'wheel',
  (e) => {
    if (!ui.view) return
    e.preventDefault()
    if (e.ctrlKey || e.metaKey) zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.01))
    else {
      ui.view.x += e.deltaX / ui.view.k
      ui.view.y += e.deltaY / ui.view.k
    }
    sched()
    clearTimeout(svg._w)
    svg._w = setTimeout(persist, 400)
  },
  { passive: false },
)
const sro = new ResizeObserver(() => renderPlan())
sro.observe($('#stage'))

/* ---------- shopping ---------- */
const sv = $('#v-shopping')
function renderShop() {
  const sum = (f) => S.shop.filter(f).reduce((a, s) => a + (+s.price || 0) * (+s.qty || 1), 0)
  const pl = sum(() => true),
    bo = sum((s) => s.status === 'Ordered' || s.status === 'Owned'),
    tb = pl - bo,
    left = S.budget - pl,
    max = Math.max(S.budget, pl, 1)
  const rid = (s) => (S.rooms.some((r) => r.id === s.room) ? s.room : '')
  const rs = [...S.rooms.map((r) => ({ id: r.id, name: r.name })), { id: '', name: 'Whole home' }]
      .map((r) => ({ ...r, t: sum((s) => rid(s) === r.id) }))
      .filter((r) => r.t > 0)
      .sort((a, b) => b.t - a.t),
    rmx = Math.max(1, ...rs.map((r) => r.t))
  sv.innerHTML = `<div class="band">
 <div class="shead"><div><h2 class="h">Shopping list</h2><p class="mut">Everything you want for ${esc(S.name)}, what's bought and what's left.</p></div><button class="pri" data-sa="add">+ Add item</button></div>
 <div class="figs"><div class="fig"><b>${money(tb)}</b><span><i class="dot b2"></i>Still to buy</span></div><div class="fig"><b>${money(bo)}</b><span><i class="dot b1"></i>Bought or ordered</span></div><div class="fig"><b>${money(pl)}</b><span>Planned in total, ${S.shop.length} items</span></div><div class="fig${left < 0 ? ' neg' : ''}"><b>${S.budget ? money(Math.abs(left)) : 'No budget'}</b><span>${!S.budget ? 'Set one below' : left < 0 ? 'Over budget' : 'Left in budget'}</span></div></div>
 <div class="sgrid"><div><div class="bud" aria-label="Spending against budget"><i class="b1" style="width:${(bo / max) * 100}%"></i><i class="b2" style="width:${(tb / max) * 100}%"></i>${S.budget ? `<s style="left:calc(${(S.budget / max) * 100}% - 1px)"></s>` : ''}</div>
  <div class="sset"><div class="fld"><label for="s-bud">Budget</label><input id="s-bud" type="number" inputmode="numeric" min="0" value="${S.budget || ''}" placeholder="0"></div><div class="fld"><label for="s-cur">Currency</label><select id="s-cur">${['kr', '€', '$', '£'].map((c) => `<option${c === S.cur ? ' selected' : ''}>${c}</option>`).join('')}</select></div></div></div>
  <div class="rbars">${rs.length ? `<h3>By room</h3>${rs.map((r) => `<div class="rbar"><span>${esc(r.name)}</span><div><i style="width:${(r.t / rmx) * 100}%"></i></div><b>${money(r.t)}</b></div>`).join('')}` : ''}</div></div>
 <div class="filt"><input id="s-q" type="search" placeholder="Search items" aria-label="Search items" value="${esc(ui.q)}">
  <div class="chips">${['', ...ST].map((x) => `<button data-fs="${x}" class="${ui.fs === x ? 'on' : ''}">${x || 'All'} <small>${x ? S.shop.filter((s) => s.status === x).length : S.shop.length}</small></button>`).join('')}</div>
  <select id="s-room" aria-label="Room"><option value="all">All rooms</option>${S.rooms.map((r) => `<option value="${esc(r.id)}"${ui.fr === r.id ? ' selected' : ''}>${esc(r.name)}</option>`).join('')}<option value=""${ui.fr === '' ? ' selected' : ''}>Whole home</option></select>
  <select id="s-sort" aria-label="Sort">${[
    ['room', 'By room'],
    ['price', 'Most expensive'],
    ['status', 'By status'],
    ['name', 'A to Z'],
  ]
    .map(([v, n]) => `<option value="${v}"${ui.so === v ? ' selected' : ''}>${n}</option>`)
    .join('')}</select></div>
 <table class="stack"><thead><tr><th>Item</th><th>Room</th><th>Status</th><th class="num">Qty</th><th class="num">Price</th><th class="num">Total</th></tr></thead><tbody id="s-body"></tbody></table></div>`
  renderShopRows()
}
function renderShopRows() {
  const b = $('#s-body')
  if (!b) return
  const q = ui.q.toLowerCase(),
    ri = (id) => {
      const i = S.rooms.findIndex((r) => r.id === id)
      return i < 0 ? 999 : i
    }
  const l = S.shop.filter(
    (s) =>
      (!ui.fs || s.status === ui.fs) &&
      (ui.fr === 'all' || (S.rooms.some((r) => r.id === s.room) ? s.room : '') === ui.fr) &&
      (!q || [s.name, s.cat, s.store, s.notes, roomName(s.room)].join(' ').toLowerCase().includes(q)),
  )
  l.sort(
    ui.so === 'price'
      ? (a, b) => b.price * b.qty - a.price * a.qty
      : ui.so === 'status'
        ? (a, b) => ST.indexOf(a.status) - ST.indexOf(b.status)
        : ui.so === 'name'
          ? (a, b) => a.name.localeCompare(b.name)
          : (a, b) => ri(a.room) - ri(b.room) || (a.prio === 'Must' ? 0 : 1) - (b.prio === 'Must' ? 0 : 1),
  )
  b.innerHTML = l.length
    ? l
        .map((s) => {
          const on = S.items.some((i) => i.shop === s.id),
            lk = /^https?:\/\//i.test(s.link || '') ? s.link : '',
            sh = (s.shape ?? '') !== '' && PALL[+s.shape]
          return `<tr class="it" data-id="${esc(s.id)}" tabindex="0"><td><div class="nm"><i style="background:${okHex(s.color)}"></i>${esc(s.name)}</div><div class="sub">${esc(s.cat)}${s.prio === 'Must' ? ' · <em>Must have</em>' : ''}${s.store ? ' · ' + esc(s.store) : ''}${lk ? ` · <a href="${esc(lk)}" target="_blank" rel="noopener">Link</a>` : ''}${on ? ' · On plan' : sh ? ` · <button class="lnk" data-place="${esc(s.id)}">Place on plan</button>` : ''}</div></td><td>${esc(roomName(s.room))}</td><td><select class="sts s-${s.status}" data-st="${esc(s.id)}" aria-label="Status of ${esc(s.name)}">${ST.map((x) => `<option${x === s.status ? ' selected' : ''}>${x}</option>`).join('')}</select></td><td class="num">${s.qty}</td><td class="num">${money(s.price)}</td><td class="num"><b>${money(s.price * s.qty)}</b></td></tr>`
        })
        .join('')
    : `<tr><td colspan="6" class="empty">${S.shop.length ? 'No items match.' : 'Nothing on the list yet. Add the first thing you want for your home.'}</td></tr>`
}
function placeOnPlan(s) {
  const p = PALL[+s.shape]
  if (!p) return
  const m = S.rooms.find((r) => r.id === s.room)
  ui.tab = 'plan'
  location.hash = '#plan'
  const lp = m && labelPt(m.pts),
    c = m ? { x: lp[0], y: lp[1] } : ui.view ? viewCenter() : { x: 200, y: 200 }
  const it = {
    id: uid(),
    t: p.t,
    n: s.name,
    x: sn(c.x - p.w / 2),
    y: sn(c.y - p.d / 2),
    w: p.w,
    d: p.d,
    r: 0,
    c: okHex(s.color),
    shop: s.id,
  }
  change(() => {
    S.items.push(it)
    ui.sel = { k: 'item', id: it.id }
  })
  toast('Placed on the plan, drag it into position')
}
sv.addEventListener('input', (e) => {
  if (e.target.id === 's-q') {
    ui.q = e.target.value
    renderShopRows()
  }
})
sv.addEventListener('change', (e) => {
  const t = e.target
  if (t.id === 's-bud') {
    const n = parseFloat(t.value)
    change(() => {
      S.budget = isFinite(n) ? Math.max(0, n) : 0
    })
  } else if (t.id === 's-cur')
    change(() => {
      S.cur = t.value
    })
  else if (t.id === 's-room') {
    ui.fr = t.value
    renderShopRows()
  } else if (t.id === 's-sort') {
    ui.so = t.value
    renderShopRows()
  } else if (t.dataset.st) {
    const s = shopBy(t.dataset.st)
    if (s)
      change(() => {
        s.status = t.value
      })
  }
})
sv.addEventListener('click', (e) => {
  const t = e.target
  if (t.closest('select,a,input')) return
  const b = t.closest('button')
  if (b) {
    if (b.dataset.sa === 'add') openShop()
    else if (b.dataset.fs !== undefined) {
      ui.fs = b.dataset.fs
      renderShop()
    } else if (b.dataset.place) placeOnPlan(shopBy(b.dataset.place))
    return
  }
  const tr = t.closest('tr.it')
  if (tr) openShop(tr.dataset.id)
})
sv.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('tr.it')) openShop(e.target.dataset.id)
})

/* ---------- dialog ---------- */
const dlg = $('#dlg'),
  df = $('#dform')
let pendingLink = null
const opts = (arr, cur) =>
  arr
    .map(
      ([v, n]) =>
        `<option value="${esc(v)}"${String(v) === String(cur) ? ' selected' : ''}>${esc(n)}</option>`,
    )
    .join('')
function openShop(id, pre = {}, link = null) {
  const s = id
    ? shopBy(id)
    : {
        name: '',
        cat: 'Furniture',
        room: '',
        status: 'Want',
        prio: 'Nice',
        qty: 1,
        price: '',
        store: '',
        link: '',
        color: '#cfc6ba',
        shape: '',
        notes: '',
        ...pre,
      }
  if (!s) return
  pendingLink = link
  df.dataset.mode = 'shop'
  df.dataset.id = id || ''
  df.innerHTML = `<h2>${id ? 'Edit item' : 'Add to shopping list'}</h2>
 <div class="fld"><label for="d-name">Name</label><input id="d-name" required value="${esc(s.name)}" placeholder="e.g. Linen curtains"></div>
 <div class="g2"><div class="fld"><label for="d-cat">Category</label><select id="d-cat">${opts(
   CATS.map((c) => [c, c]),
   s.cat,
 )}</select></div>
 <div class="fld"><label for="d-room">Room</label><select id="d-room">${opts([['', 'Whole home'], ...S.rooms.map((r) => [r.id, r.name])], s.room)}</select></div>
 <div class="fld"><label for="d-st">Status</label><select id="d-st">${opts(
   ST.map((x) => [x, x]),
   s.status,
 )}</select></div>
 <div class="fld"><label for="d-prio">Priority</label><select id="d-prio">${opts(
   [
     ['Must', 'Must have'],
     ['Nice', 'Nice to have'],
   ],
   s.prio,
 )}</select></div>
 <div class="fld"><label for="d-qty">Quantity</label><input id="d-qty" type="number" min="1" inputmode="numeric" value="${esc(s.qty)}"></div>
 <div class="fld"><label for="d-price">Price each, ${esc(S.cur)}</label><input id="d-price" type="number" min="0" step="any" inputmode="decimal" value="${esc(s.price)}"></div>
 <div class="fld"><label for="d-store">Store</label><input id="d-store" value="${esc(s.store)}"></div>
 <div class="fld"><label for="d-link">Link</label><input id="d-link" type="url" placeholder="https://" value="${esc(s.link)}"></div>
 <div class="fld"><label for="d-shape">Shape on the floor plan</label><select id="d-shape">${opts([['', 'None'], ...PALL.map((p, i) => [String(i), `${p.n}, ${p.w} × ${p.d} cm`])], s.shape ?? '')}</select></div>
 <div class="fld"><label for="d-color">Colour</label><input id="d-color" type="color" value="${okHex(s.color)}"></div></div>
 <div class="fld"><label for="d-notes">Notes</label><textarea id="d-notes" rows="3">${esc(s.notes)}</textarea></div>
 <div class="dfoot">${id ? '<button type="button" data-d="del">Delete</button>' : ''}<span></span><button type="button" data-d="cancel">Cancel</button><button class="pri" type="submit">Save</button></div>`
  dlg.showModal()
}
function openBackup() {
  df.dataset.mode = 'bk'
  df.innerHTML = `<h2>Your data</h2><p class="mut">${hosted ? 'Everything is saved in this browser only, on this device. Copy it as text here to keep it safe or move it to another device or browser.' : 'Everything is saved in the saved-data folder of this project, with older copies in saved-data/backups. You can also copy everything as text here, to move it or keep it elsewhere.'}</p>
 <button type="button" class="pri" data-d="copy">Copy backup</button>
 <div class="fld" style="margin-top:16px"><label for="d-rest">Restore from a backup</label><textarea id="d-rest" rows="4" placeholder="Paste a copied backup here"></textarea></div>
 <button type="button" data-d="restore">Restore</button>
 <h3>Start over</h3><p class="mut" style="margin:4px 0 10px">Either can be undone with Ctrl+Z.</p>
 <div class="row"><button type="button" data-d="empty">Start empty</button><button type="button" data-d="sample">Load the sample apartment</button></div>
 <div class="dfoot"><span></span><button type="button" data-d="cancel">Close</button></div>`
  dlg.showModal()
}
$('#bk').addEventListener('click', openBackup)
df.addEventListener('submit', (e) => {
  e.preventDefault()
  if (df.dataset.mode !== 'shop') return
  const g = (id) => df.querySelector('#' + id).value,
    id = df.dataset.id
  const d = {
    name: g('d-name').trim() || 'Untitled',
    cat: g('d-cat'),
    room: g('d-room'),
    status: g('d-st'),
    prio: g('d-prio'),
    qty: Math.max(1, parseInt(g('d-qty')) || 1),
    price: Math.max(0, parseFloat(g('d-price')) || 0),
    store: g('d-store').trim(),
    link: g('d-link').trim(),
    color: okHex(g('d-color')),
    shape: g('d-shape'),
    notes: g('d-notes'),
  }
  const lk = pendingLink
  change(() => {
    if (id) Object.assign(shopBy(id), d)
    else {
      const s = { id: uid(), ...d }
      S.shop.push(s)
      const it = lk && S.items.find((i) => i.id === lk)
      if (it) it.shop = s.id
    }
  })
  dlg.close()
  toast(id ? 'Saved' : 'Added to the shopping list')
})
df.addEventListener('click', (e) => {
  const b = e.target.closest('[data-d]')
  if (!b) return
  const a = b.dataset.d
  if (a === 'cancel') return dlg.close()
  if (a === 'del') {
    const id = df.dataset.id,
      s = shopBy(id)
    change(() => {
      S.shop = S.shop.filter((x) => x.id !== id)
      S.items.forEach((i) => {
        if (i.shop === id) i.shop = ''
      })
    })
    dlg.close()
    return toast(`Deleted ${s?.name || 'item'}`, true)
  }
  if (a === 'copy') {
    const txt = JSON.stringify({ app: 'apartment-planner', v: 1, data: S, imgs: imgCache })
    navigator.clipboard
      .writeText(txt)
      .then(() => toast('Backup copied. Paste it somewhere safe.'))
      .catch(() => {
        const t = $('#d-rest')
        t.value = txt
        t.select()
        toast('Copying was blocked. The backup is in the box, select it and copy.')
      })
    return
  }
  if (a === 'restore') {
    let o
    try {
      o = JSON.parse($('#d-rest').value)
    } catch (x) {
      return toast('That doesn’t look like a backup')
    }
    const d = o?.data
    if (!d || !Array.isArray(d.rooms) || !Array.isArray(d.shop))
      return toast('That doesn’t look like a backup')
    const im = o.imgs && typeof o.imgs === 'object' ? o.imgs : {}
    for (const [k, v] of Object.entries(im))
      if (typeof v === 'string' && v.startsWith('data:image/')) imgCache[k] = v
    saveImages()
    change(() => {
      S = normS({ ...blank(), ...d })
      ui.sel = null
      ui.view = null
      ui.board = null
    })
    dlg.close()
    return toast('Backup restored', true)
  }
  if (a === 'empty') {
    change(() => {
      S = blank(S.name, S.cur)
      ui.sel = null
      ui.view = null
      ui.board = null
    })
    dlg.close()
    return toast('Started empty', true)
  }
  if (a === 'sample') {
    change(() => {
      S = sample()
      ui.sel = null
      ui.view = null
      ui.board = null
    })
    dlg.close()
    return toast('Sample apartment loaded', true)
  }
})

/* ---------- palettes ---------- */
const pv = $('#v-palettes')
function h2hsl(hex) {
  hex = okHex(hex)
  let [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.substr(i, 2), 16) / 255)
  const mx = Math.max(r, g, b),
    mn = Math.min(r, g, b),
    l = (mx + mn) / 2
  let h = 0,
    s = 0
  if (mx !== mn) {
    const d = mx - mn
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn)
    h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4
    h *= 60
  }
  return [h, s, l]
}
function hsl2h(h, s, l) {
  h = ((h % 360) + 360) % 360
  s = clamp(s, 0, 1)
  l = clamp(l, 0, 1)
  const k = (n) => (n + h / 30) % 12,
    a = s * Math.min(l, 1 - l),
    f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))
  return (
    '#' +
    [f(0), f(8), f(4)]
      .map((x) =>
        Math.round(x * 255)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  )
}
const HARM = {
  analogous: ['Analogous', [-26, -12, 0, 12, 26]],
  complementary: ['Complementary', [0, 0, 0, 180, 180]],
  split: ['Split complementary', [0, 150, 0, 210, 0]],
  triadic: ['Triadic', [0, 120, 0, 240, 0]],
  mono: ['Monochrome', [0, 0, 0, 0, 0]],
  neutral: ['Soft neutrals', [20, 10, 0, -10, 30]],
}
function genPal() {
  const [h, s, l] = h2hsl(ui.gbase),
    off = HARM[ui.gh][1],
    sd = ui.gseed
  let x = sd * 9301 + 49297
  const rnd = () => (sd ? (x = (x * 9301 + 49297) % 233280) / 233280 - 0.5 : 0)
  const L = [0.95, 0.82, l, 0.42, 0.2],
    F = [0.3, 0.55, 1, 0.8, 0.35],
    m = ui.gh === 'neutral' ? 0.35 : 1
  ui.gen = off.map((o, i) =>
    i === 2 && !sd
      ? okHex(ui.gbase)
      : hsl2h(h + o + rnd() * 20, s * F[i] * m + rnd() * 0.12, i === 2 ? l : L[i] + rnd() * 0.08),
  )
}
const NAMES = ['Light', 'Soft', 'Base', 'Deep', 'Dark']
function stripHTML() {
  return (ui.gen || []).map((c, i) => `<div style="background:${c};color:${ct(c)}">${c}</div>`).join('')
}
function renderPals() {
  if (!ui.gen) genPal()
  const used = (id) => S.rooms.filter((r) => r.pal === id)
  pv.innerHTML = `<div class="band"><div class="shead"><div><h2 class="h">Colour palettes</h2><p class="mut">Start from one colour you love or pull a scheme out of a photo, then give it to a room.</p></div><button data-pa="new">+ Empty palette</button></div>
 <div class="gen"><div>
  <div class="row" style="align-items:end"><div class="fld" style="flex:0 0 auto"><label for="g-base">Start from</label><input type="color" id="g-base" value="${okHex(ui.gbase)}" style="width:72px"></div><div class="fld"><label for="g-h">Harmony</label><select id="g-h">${Object.entries(
    HARM,
  )
    .map(([k, [n]]) => `<option value="${k}"${k === ui.gh ? ' selected' : ''}>${n}</option>`)
    .join('')}</select></div></div>
  <div class="row" style="margin-top:6px"><button data-pa="shuf">Shuffle</button><label class="btn">From a photo<input type="file" accept="image/*" id="g-photo" aria-label="Pick colours from a photo"></label></div>
  <button class="pri" data-pa="save" style="width:100%;margin-top:10px">Save as palette</button></div>
  <div class="strip" id="strip">${stripHTML()}</div></div>
 <div class="pals">${
   S.pals.length
     ? S.pals
         .map(
           (
             p,
           ) => `<article class="pal" data-pid="${esc(p.id)}"><div class="ph"><input data-pf="name" value="${esc(p.name)}" aria-label="Palette name"><button data-pa="dupp">Copy</button><button data-pa="del">Delete</button></div>
  <div class="sws">${p.cols.map((c, i) => `<div class="swc" style="background:${okHex(c.h)};color:${ct(c.h)}"><label class="pick" title="Change colour"><input type="color" data-ci="${i}" value="${okHex(c.h)}" aria-label="Change ${esc(c.n)}"></label><button class="x" data-cx="${i}" aria-label="Remove ${esc(c.n)}">×</button><div class="cap"><input data-cn="${i}" value="${esc(c.n)}" aria-label="Colour name"><button data-copy="${okHex(c.h)}" title="Copy hex code">${okHex(c.h)}</button></div></div>`).join('')}<div class="swc add">+<label class="pick" title="Add a colour"><input type="color" data-cadd="1" value="#cccccc" aria-label="Add a colour"></label></div></div>
  <div class="pr"><span class="lbl">Used in</span>${
    used(p.id)
      .map((r) => `<span class="tag">${esc(r.name)}</span>`)
      .join('') || '<span class="mut">No room yet. Pick it for a room on the floor plan.</span>'
  }</div></article>`,
         )
         .join('')
     : '<p class="mut">No palettes yet. Generate one above and save it.</p>'
 }</div></div>`
}
function loadImg(file) {
  return new Promise((res, rej) => {
    const u = URL.createObjectURL(file),
      im = new Image()
    im.onload = () => res(im)
    im.onerror = rej
    im.src = u
  })
}
async function fromPhoto(file) {
  try {
    const im = await loadImg(file),
      c = document.createElement('canvas')
    c.width = c.height = 56
    const x = c.getContext('2d')
    x.drawImage(im, 0, 0, 56, 56)
    const d = x.getImageData(0, 0, 56, 56).data,
      b = new Map()
    for (let i = 0; i < d.length; i += 4) {
      const k = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4),
        v = b.get(k) || [0, 0, 0, 0]
      v[0]++
      v[1] += d[i]
      v[2] += d[i + 1]
      v[3] += d[i + 2]
      b.set(k, v)
    }
    const cs = [...b.values()]
        .sort((a, c) => c[0] - a[0])
        .map((v) => [v[1] / v[0], v[2] / v[0], v[3] / v[0]]),
      pick = []
    for (const c of cs) {
      if (pick.every((p) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) > 52)) pick.push(c)
      if (pick.length === 5) break
    }
    for (const c of cs) {
      if (pick.length >= 5) break
      if (!pick.includes(c)) pick.push(c)
    }
    ui.gen = pick
      .map((c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join(''))
      .sort((a, c) => lum(c) - lum(a))
    renderPals()
    toast('Colours picked from your photo')
  } catch (e) {
    toast('Couldn’t read that image')
  }
}
pv.addEventListener('input', (e) => {
  if (e.target.id === 'g-base') {
    ui.gbase = e.target.value
    ui.gseed = 0
    genPal()
    $('#strip').innerHTML = stripHTML()
  }
})
pv.addEventListener('change', (e) => {
  const t = e.target,
    card = t.closest('[data-pid]'),
    p = card && pal(card.dataset.pid)
  if (t.id === 'g-h') {
    ui.gh = t.value
    ui.gseed = 0
    genPal()
    $('#strip').innerHTML = stripHTML()
    persist()
  } else if (t.id === 'g-base') persist()
  else if (t.id === 'g-photo' && t.files[0]) fromPhoto(t.files[0])
  else if (!p) return
  else if (t.dataset.pf === 'name')
    change(() => {
      p.name = t.value.trim() || 'Palette'
    })
  else if (t.dataset.ci)
    change(() => {
      p.cols[+t.dataset.ci].h = okHex(t.value)
    })
  else if (t.dataset.cn)
    change(() => {
      p.cols[+t.dataset.cn].n = t.value
    })
  else if (t.dataset.cadd)
    change(() => {
      p.cols.push({ h: okHex(t.value), n: 'Colour' })
    })
})
pv.addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (!b) return
  const card = b.closest('[data-pid]'),
    p = card && pal(card.dataset.pid)
  if (b.dataset.copy) {
    navigator.clipboard
      .writeText(b.dataset.copy)
      .then(() => toast(`Copied ${b.dataset.copy}`))
      .catch(() => toast(b.dataset.copy))
    return
  }
  if (b.dataset.cx && p)
    return change(() => {
      p.cols.splice(+b.dataset.cx, 1)
    })
  const a = b.dataset.pa
  if (a === 'shuf') {
    ui.gseed = (ui.gseed % 997) + 1
    genPal()
    $('#strip').innerHTML = stripHTML()
  } else if (a === 'save')
    (change(() => {
      S.pals.push({
        id: uid(),
        name: `${HARM[ui.gh][0]} ${okHex(ui.gbase)}`,
        cols: ui.gen.map((h, i) => ({ h, n: NAMES[i] })),
      })
    }),
      toast('Palette saved'))
  else if (a === 'new')
    change(() => {
      S.pals.push({ id: uid(), name: 'New palette', cols: [{ h: '#f4efe6', n: 'Walls' }] })
    })
  else if (a === 'dupp' && p)
    change(() => {
      S.pals.push({ ...JSON.parse(JSON.stringify(p)), id: uid(), name: p.name + ' copy' })
    })
  else if (a === 'del' && p) {
    change(() => {
      S.pals = S.pals.filter((x) => x !== p)
      S.rooms.forEach((r) => {
        if (r.pal === p.id) r.pal = ''
      })
    })
    toast(`Deleted ${p.name}`, true)
  }
})

/* ---------- mood boards ---------- */
const bv = $('#v-boards'),
  BW = 1200,
  BH = 760
let bsel = null,
  bs = 1,
  bdrag = null,
  noteSnap = null
const bro = new ResizeObserver(() => {
  const b = $('#board')
  if (b) {
    bs = b.clientWidth / BW
    $('#bc').style.transform = `scale(${bs})`
  }
})
const curBoard = () => S.boards.find((b) => b.id === ui.board) || S.boards[0]
function tileHTML(t) {
  let inner = ''
  if (t.type === 'img') inner = `<img alt="" draggable="false" src="${esc(imgCache[t.img] || '')}">`
  else if (t.type === 'color')
    inner = `<div class="cl" style="background:${okHex(t.color)};color:${ct(t.color)}"><span>${esc(t.text || '')}</span><b>${okHex(t.color)}</b></div>`
  else if (t.type === 'note')
    inner = `<textarea data-note="${esc(t.id)}" aria-label="Note">${esc(t.text)}</textarea>`
  else {
    const s = shopBy(t.shop)
    inner = s
      ? `<div class="pc"><i style="background:${okHex(s.color)}"></i><b>${esc(s.name)}</b><span>${money(s.price * s.qty)} · ${esc(s.status)}</span><span>${esc(roomName(s.room))}</span></div>`
      : '<div class="pc"><span>Removed from the shopping list</span></div>'
  }
  return `<div class="tile ${t.type}${t.id === bsel ? ' sel' : ''}" data-tid="${esc(t.id)}" style="left:${t.x}px;top:${t.y}px;width:${t.w}px;height:${t.h}px;z-index:${t.z | 0}">${inner}<span class="rz" data-rz="1"></span></div>`
}
function renderBoards() {
  const b = curBoard()
  if (b) ui.board = b.id
  const cols = S.pals.flatMap((p) => p.cols.map((c) => [c.h, `${p.name}: ${c.n}`]))
  bv.innerHTML = `<div class="bwrap"><div class="shead" style="margin:0"><div><h2 class="h">Mood boards</h2><p class="mut">Collect photos, colours, notes and things from your list in one place.</p></div></div>
 <div class="btabs">${S.boards.map((x) => `<button class="${x.id === b?.id ? 'on' : ''}" data-bid="${esc(x.id)}">${esc(x.name)}</button>`).join('')}<button data-ba="new">+ New board</button></div>
 ${
   b
     ? `<div class="btool"><input id="b-name" value="${esc(b.name)}" aria-label="Board name">
  <label class="btn">Add photos<input type="file" accept="image/*" multiple id="b-files" aria-label="Add photos"></label>
  <button data-ba="note">Add note</button>
  ${cols.length ? `<select id="b-col" aria-label="Add a palette colour"><option value="">Add palette colour…</option>${cols.map(([h, n]) => `<option value="${okHex(h)}">${esc(n)}</option>`).join('')}</select>` : ''}
  <span class="grp"><input type="color" id="b-cc" value="#c4876b" aria-label="Pick a colour"><button data-ba="color">Add colour</button></span>
  ${S.shop.length ? `<select id="b-prod" aria-label="Add an item from the shopping list"><option value="">Add from shopping list…</option>${S.shop.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select>` : ''}
  <span class="grp"><span class="lbl">Background</span><input type="color" id="b-bg" value="${okHex(b.bg)}" aria-label="Board background"></span></div>
  <div class="board" id="board"><div class="bc" id="bc" style="background:${okHex(b.bg)};transform:scale(${bs})">${[...b.tiles].map(tileHTML).join('')}</div></div>
  <div class="btool"><span class="lbl" style="flex:1">Drop or paste photos onto the board. Drag to arrange, pull the orange corner to resize.</span><button data-ba="front" class="selb">Bring forward</button><button data-ba="back" class="selb">Send back</button><button data-ba="tdel" class="selb">Remove</button><button data-ba="delb">Delete board</button></div>`
     : `<div class="bempty"><p style="font-size:24px;font-weight:700;margin:0">No boards yet</p><p class="mut">Make one for each room, or one for the whole home.</p><button class="pri" data-ba="new">+ New board</button></div>`
 }</div>`
  bro.disconnect()
  const bd = $('#board')
  if (bd) {
    bro.observe(bd)
    bs = bd.clientWidth / BW || bs
    $('#bc').style.transform = `scale(${bs})`
  }
  selUI()
}
function selUI() {
  for (const el of bv.querySelectorAll('.tile')) el.classList.toggle('sel', el.dataset.tid === bsel)
  for (const el of bv.querySelectorAll('.selb')) el.disabled = !bsel
}
function addTiles(list) {
  const b = curBoard()
  if (!b) return
  let z = Math.max(0, ...b.tiles.map((t) => t.z | 0))
  const n = b.tiles.length
  change(() => {
    list.forEach((t, i) => {
      const id = uid()
      b.tiles.push({
        id,
        x: clamp(t.x ?? 60 + (((n + i) * 36) % 480), 0, BW - 60),
        y: clamp(t.y ?? 60 + (((n + i) * 28) % 300), 0, BH - 60),
        z: ++z,
        ...t,
        id,
      })
      bsel = id
    })
  })
}
async function addImages(files, at) {
  const fl = [...files].filter((f) => f.type.startsWith('image/'))
  if (!fl.length) return
  const list = []
  for (const [i, f] of fl.entries()) {
    try {
      const im = await loadImg(f),
        sc = Math.min(1, 1000 / Math.max(im.width, im.height)),
        c = document.createElement('canvas')
      c.width = Math.round(im.width * sc)
      c.height = Math.round(im.height * sc)
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height)
      const url = c.toDataURL('image/jpeg', 0.84),
        id = uid()
      imgCache[id] = url
      const w = 300,
        h = Math.round((w * c.height) / c.width)
      list.push({
        type: 'img',
        img: id,
        w,
        h: Math.min(h, 520),
        ...(at ? { x: at.x - w / 2 + i * 24, y: at.y - h / 2 + i * 24 } : {}),
      })
    } catch (e) {
      toast('Couldn’t read one of the images')
    }
  }
  if (list.length) {
    saveImages()
    addTiles(list)
  }
}
const bpt = (e) => {
  const r = $('#bc').getBoundingClientRect()
  return { x: (e.clientX - r.left) / bs, y: (e.clientY - r.top) / bs }
}
bv.addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (!b) return
  const bd = curBoard()
  if (b.dataset.bid) {
    ui.board = b.dataset.bid
    bsel = null
    renderBoards()
    return persist()
  }
  const a = b.dataset.ba,
    t = bd?.tiles.find((x) => x.id === bsel)
  if (a === 'new') {
    const nb = { id: uid(), name: 'Board ' + (S.boards.length + 1), bg: '#efe9e1', tiles: [] }
    change(() => {
      S.boards.push(nb)
      ui.board = nb.id
    })
  } else if (a === 'note') addTiles([{ type: 'note', text: '', w: 260, h: 170 }])
  else if (a === 'color') {
    const c = $('#b-cc').value
    addTiles([{ type: 'color', color: okHex(c), text: '', w: 140, h: 190 }])
  } else if (a === 'delb' && bd) {
    change(() => {
      S.boards = S.boards.filter((x) => x !== bd)
      ui.board = null
    })
    toast(`Deleted ${bd.name}`, true)
  } else if (t && a === 'tdel') {
    change(() => {
      bd.tiles = bd.tiles.filter((x) => x !== t)
      bsel = null
    })
    toast('Removed from the board', true)
  } else if (t && a === 'front')
    change(() => {
      t.z = Math.max(...bd.tiles.map((x) => x.z | 0)) + 1
    })
  else if (t && a === 'back')
    change(() => {
      const m = Math.min(...bd.tiles.map((x) => x.z | 0))
      bd.tiles.forEach((x) => {
        x.z = (x.z | 0) - m + 1
      })
      t.z = 0
    })
})
bv.addEventListener('change', (e) => {
  const t = e.target,
    bd = curBoard()
  if (!bd) return
  if (t.id === 'b-files') {
    addImages(t.files)
    t.value = ''
  } else if (t.id === 'b-name')
    change(() => {
      bd.name = t.value.trim() || 'Board'
    })
  else if (t.id === 'b-bg')
    change(() => {
      bd.bg = okHex(t.value)
    })
  else if (t.id === 'b-col' && t.value) {
    const o = t.selectedOptions[0].textContent.split(': ').pop()
    addTiles([{ type: 'color', color: okHex(t.value), text: o, w: 140, h: 190 }])
  } else if (t.id === 'b-prod' && t.value) addTiles([{ type: 'prod', shop: t.value, w: 300, h: 190 }])
  else if (t.dataset.note && noteSnap) {
    const tl = bd.tiles.find((x) => x.id === t.dataset.note)
    if (tl) {
      hist.push(noteSnap)
      fut = []
      noteSnap = null
      persist()
    }
  }
})
bv.addEventListener('input', (e) => {
  const t = e.target
  if (!t.dataset.note) return
  const tl = curBoard()?.tiles.find((x) => x.id === t.dataset.note)
  if (tl) {
    tl.text = t.value
    persist()
  }
})
bv.addEventListener('focusin', (e) => {
  if (e.target.dataset?.note) {
    noteSnap = JSON.stringify(S)
    bsel = e.target.dataset.note
    selUI()
  }
})
bv.addEventListener('pointerdown', (e) => {
  const bc = e.target.closest('#bc')
  if (!bc) return
  const tl = e.target.closest('[data-tid]')
  if (!tl) {
    bsel = null
    return selUI()
  }
  bsel = tl.dataset.tid
  selUI()
  if (e.target.matches('textarea')) return
  const t = curBoard().tiles.find((x) => x.id === bsel)
  if (!t) return
  bdrag = {
    m: e.target.dataset.rz ? 'rz' : 'mv',
    sx: e.clientX,
    sy: e.clientY,
    o: { ...t },
    t,
    el: tl,
    snap: JSON.stringify(S),
    moved: false,
  }
  try {
    bv.setPointerCapture(e.pointerId)
  } catch (x) {}
  e.preventDefault()
})
bv.addEventListener('pointermove', (e) => {
  const d = bdrag
  if (!d) return
  const dx = (e.clientX - d.sx) / bs,
    dy = (e.clientY - d.sy) / bs
  if (!d.moved && Math.hypot(dx, dy) * bs < 3) return
  d.moved = true
  const t = d.t,
    o = d.o
  if (d.m === 'mv') {
    t.x = Math.round(clamp(o.x + dx, 40 - o.w, BW - 40))
    t.y = Math.round(clamp(o.y + dy, 40 - o.h, BH - 40))
  } else {
    t.w = Math.round(clamp(o.w + dx, 60, BW))
    t.h = Math.round(t.type === 'img' && !e.shiftKey ? (t.w * o.h) / o.w : clamp(o.h + dy, 50, BH))
  }
  Object.assign(d.el.style, { left: t.x + 'px', top: t.y + 'px', width: t.w + 'px', height: t.h + 'px' })
})
const bend = () => {
  if (bdrag?.moved) {
    hist.push(bdrag.snap)
    fut = []
    persist()
  }
  bdrag = null
}
bv.addEventListener('pointerup', bend)
bv.addEventListener('pointercancel', bend)
bv.addEventListener('dragover', (e) => {
  if (e.target.closest('#board')) {
    e.preventDefault()
    $('#board').classList.add('drop')
  }
})
bv.addEventListener('dragleave', (e) => {
  if (e.target.id === 'board') $('#board').classList.remove('drop')
})
bv.addEventListener('drop', (e) => {
  const bd = e.target.closest('#board')
  if (!bd) return
  e.preventDefault()
  bd.classList.remove('drop')
  addImages(e.dataTransfer.files, bpt(e))
})
addEventListener('paste', (e) => {
  if (ui.tab !== 'boards' || e.target.matches?.('input,textarea')) return
  const f = [...(e.clipboardData?.files || [])]
  if (f.length) {
    e.preventDefault()
    addImages(f)
  }
})

/* ---------- 3D ---------- */
const v3 = $('#v3'),
  c3 = $('#v3c')
let T3 = null,
  v3room = 'all',
  cut = true,
  mode3 = 'orbit'
const cam3 = { th: 0.7, ph: 0.95, r: 900, t: [0, 60, 0], dirty: true }
const dk = (c, f) =>
  '#' +
  [1, 3, 5]
    .map((k) =>
      clamp(Math.round(parseInt(okHex(c).substr(k, 2), 16) * f), 0, 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')
const BOOK = ['#7c4a3a', '#c4876b', '#3a5a6b', '#d9b45a', '#2f3436', '#8a8b6a', '#e8dcc8']
let THREE = null
async function loadThree() {
  if (!THREE) THREE = await import('three')
}
async function open3D(id) {
  v3room = id && (id === 'all' || S.rooms.some((r) => r.id === id)) ? id : 'all'
  v3.hidden = false
  $('#v3room').innerHTML = opts([['all', 'Whole apartment'], ...S.rooms.map((r) => [r.id, r.name])], v3room)
  $('#v3h').value = S.ceil || 250
  $('#v3walls').classList.toggle('on', cut)
  const msg = $('#v3msg')
  msg.hidden = false
  msg.textContent = 'Loading 3D…'
  try {
    await loadThree()
  } catch (e) {
    msg.textContent = 'Couldn’t load the 3D viewer.'
    return
  }
  if (v3.hidden) return
  if (!T3 && !init3()) return
  msg.hidden = true
  size3()
  build3()
  preset3(mode3 === 'eye' && v3room === 'all' ? 'orbit' : mode3)
  loop3()
}
function close3D() {
  v3.hidden = true
  if (T3) cancelAnimationFrame(T3.raf)
}
function init3() {
  let r
  try {
    r = new THREE.WebGLRenderer({ canvas: c3, antialias: true })
    if (!r.getContext()) throw 0
  } catch (e) {
    $('#v3msg').hidden = false
    $('#v3msg').textContent = 'The 3D view needs WebGL, which is turned off in this browser.'
    return false
  }
  r.setPixelRatio(Math.min(2, devicePixelRatio || 1))
  r.shadowMap.enabled = true
  r.shadowMap.type = THREE.PCFShadowMap
  const scene = new THREE.Scene(),
    camera = new THREE.PerspectiveCamera(50, 1, 5, 30000)
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb3a594, 1.5))
  scene.add(new THREE.AmbientLight(0xffffff, 0.8))
  const sun = new THREE.DirectionalLight(0xfff3e3, 1.6)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.bias = -0.0006
  scene.add(sun)
  scene.add(sun.target)
  T3 = { r, scene, camera, sun, raf: 0, walls: [], doors: [], g: null, mats: {} }
  const ro3 = new ResizeObserver(size3)
  ro3.observe($('#v3stage'))
  return true
}
function size3() {
  const st = $('#v3stage'),
    w = st.clientWidth,
    hh = st.clientHeight
  if (!T3 || !w || !hh) return
  T3.r.setSize(w, hh, false)
  T3.camera.aspect = w / hh
  T3.camera.updateProjectionMatrix()
  cam3.dirty = true
}
function build3() {
  const { scene } = T3,
    H = clamp(S.ceil || 250, 150, 600)
  if (T3.g) {
    scene.remove(T3.g)
    T3.g.traverse((o) => o.geometry && o.geometry.dispose())
  }
  const g = new THREE.Group()
  T3.g = g
  scene.add(g)
  T3.walls = []
  T3.doors = []
  scene.background = new THREE.Color(getComputedStyle($('#v3stage')).backgroundColor || '#fbf9f6')
  const GL = { transparent: true, opacity: 0.28, roughness: 0.1 }
  const M = (c, o) => {
    const k = okHex(c) + (o ? JSON.stringify(Object.keys(o)) : '')
    return (
      T3.mats[k] ||
      (T3.mats[k] = new THREE.MeshStandardMaterial(
        Object.assign({ color: new THREE.Color(okHex(c)), roughness: 0.82, metalness: 0 }, o || {}),
      ))
    )
  }
  const add = (geo, mat, x, y, z, par) => {
    const m = new THREE.Mesh(geo, mat)
    m.position.set(x, y, z)
    m.castShadow = !mat.transparent
    m.receiveShadow = true
    par.add(m)
    return m
  }
  // one part of an open room shows the whole room, looking from that part
  const pick = S.rooms.find((m) => m.id === v3room),
    rooms = !pick ? S.rooms : pick.shell ? S.rooms.filter((m) => m.shell === pick.shell) : [pick]
  const allp = rooms.flatMap((m) => m.pts),
    b = allp.length ? bb(allp) : S.items.length ? bounds() : { x: 0, y: 0, w: 400, h: 400 }
  Object.assign(T3, {
    bb: b,
    cx: b.x + b.w / 2,
    cz: b.y + b.h / 2,
    R: Math.max(b.w, b.h) / 2,
    lp: pick ? labelPt(pick.pts) : rooms.length === 1 ? labelPt(rooms[0].pts) : [b.x + b.w / 2, b.y + b.h / 2],
  })
  const R0 = T3.R + 300,
    sun = T3.sun
  sun.position.set(T3.cx + T3.R * 0.5 + 200, T3.R * 1.6 + 500, T3.cz + T3.R * 1.1 + 400)
  sun.target.position.set(T3.cx, 0, T3.cz)
  const sc = sun.shadow.camera
  sc.left = sc.bottom = -R0
  sc.right = sc.top = R0
  sc.near = 10
  sc.far = T3.R * 8 + 3000
  sc.updateProjectionMatrix()
  const gr = new THREE.Mesh(
    new THREE.PlaneGeometry(b.w + 4000, b.h + 4000),
    new THREE.MeshStandardMaterial({ color: scene.background.clone().multiplyScalar(0.96), roughness: 1 }),
  )
  gr.rotation.x = -Math.PI / 2
  gr.position.set(T3.cx, -0.8, T3.cz)
  gr.receiveShadow = true
  g.add(gr)
  for (const m of rooms) {
    const sh = new THREE.Shape(m.pts.map(([x, y]) => new THREE.Vector2(x, y)))
    const f = new THREE.Mesh(new THREE.ShapeGeometry(sh), M(m.floor, { side: THREE.DoubleSide }))
    f.rotation.x = Math.PI / 2
    f.receiveShadow = true
    g.add(f)
  }
  const its = S.items.filter((i) => {
    const cx = i.x + i.w / 2,
      cy = i.y + i.d / 2
    return (
      !rooms.length ||
      rooms.some(
        (m) =>
          pip(cx, cy, m.pts) ||
          ((i.t === 'door' || i.t === 'window') &&
            edges(m.pts).some(([a, c]) => dseg(cx, cy, a, c) < Math.max(i.w, i.d) / 2 + 6)),
      )
    )
  })
  const ops = its
    .filter((i) => i.t === 'door' || i.t === 'window')
    .map((i) => {
      const th = ((i.r || 0) * Math.PI) / 180,
        oy = i.t === 'door' ? i.d / 2 : 0
      return {
        px: i.x + i.w / 2 - oy * Math.sin(th),
        py: i.y + i.d / 2 + oy * Math.cos(th),
        ux: Math.cos(th),
        uy: Math.sin(th),
        half: i.w / 2,
        y0: i.t === 'door' ? 0 : Math.min(90, H - 40),
        y1: i.t === 'door' ? Math.min(210, H - 10) : Math.min(210, H - 10),
      }
    })
  // the dotted lines of open rooms: no wall there
  const seen = new Set(),
    chords = S.shells.flatMap((sh) => carve(sh)?.chords || []),
    onChord = (a, c) => chords.some(({ X, Y }) => dseg(a[0], a[1], X, Y) < 1 && dseg(c[0], c[1], X, Y) < 1)
  for (const m of rooms) {
    const wc = okHex(m.wall || pal(m.pal)?.cols[0]?.h || '#f2efea'),
      mat = M(wc)
    for (const [a, c] of edges(m.pts)) {
      const key = [a, c]
        .map((q) => q.map(Math.round).join(','))
        .sort()
        .join('|')
      if (seen.has(key) || onChord(a, c)) continue
      seen.add(key)
      const dx = c[0] - a[0],
        dz = c[1] - a[1],
        L = Math.hypot(dx, dz)
      if (L < 1) continue
      const ex = dx / L,
        ez = dz / L
      const sp = ops
        .filter(
          (o) =>
            Math.abs(o.ux * ez - o.uy * ex) < 0.06 && Math.abs((o.px - a[0]) * ez - (o.py - a[1]) * ex) < 12,
        )
        .map((o) => {
          const t = (o.px - a[0]) * ex + (o.py - a[1]) * ez
          return [clamp(t - o.half, 0, L), clamp(t + o.half, 0, L), o.y0, o.y1]
        })
        .filter((s) => s[1] - s[0] > 5)
        .sort((p, q) => p[0] - q[0])
      const wg = new THREE.Group()
      wg.position.set(a[0], 0, a[1])
      wg.rotation.y = -Math.atan2(dz, dx)
      g.add(wg)
      const piece = (s, e, y0, y1) => {
        if (e - s > 0.5 && y1 - y0 > 0.5)
          add(new THREE.BoxGeometry(e - s, y1 - y0, 10), mat, (s + e) / 2, (y0 + y1) / 2, 0, wg)
      }
      let cur = -5
      for (let [s, e, y0, y1] of sp) {
        if (e <= cur) continue
        s = Math.max(s, cur)
        piece(cur, s, 0, H)
        piece(s, e, 0, y0)
        piece(s, e, y1, H)
        cur = e
      }
      piece(cur, L + 5, 0, H)
      T3.walls.push({ o: wg, mx: (a[0] + c[0]) / 2, mz: (a[1] + c[1]) / 2, H })
    }
  }
  for (const i of its) {
    const o = new THREE.Group()
    o.position.set(i.x + i.w / 2, 0, i.y + i.d / 2)
    o.rotation.y = (-(i.r || 0) * Math.PI) / 180
    if (i.fx) o.scale.x = -1
    g.add(o)
    const q = new THREE.Group()
    q.position.set(-i.w / 2, 0, -i.d / 2)
    o.add(q)
    const w = i.w,
      d = i.d,
      c = okHex(i.c),
      cd = dk(c, 0.84),
      mn = Math.min(w, d)
    const B = (x, y, z, bw, bh, bd, col, mo) => {
      if (bw > 0 && bh > 0 && bd > 0)
        add(new THREE.BoxGeometry(bw, bh, bd), M(col, mo), x + bw / 2, y + bh / 2, z + bd / 2, q)
    }
    const Cy = (x, y, z, r1, ch, col, r2 = r1, sz = 1, mo) => {
      const m = add(new THREE.CylinderGeometry(r2, r1, ch, 32), M(col, mo), x, y + ch / 2, z, q)
      m.scale.z = sz
      return m
    }
    const Sp = (x, y, z, r, col) => add(new THREE.SphereGeometry(r, 20, 14), M(col), x, y, z, q)
    const legs = (hh, col, s = 4) => {
      for (const [x, z] of [
        [3, 3],
        [w - 3 - s, 3],
        [3, d - 3 - s],
        [w - 3 - s, d - 3 - s],
      ])
        B(x, 0, z, s, hh, s, col)
    }
    switch (i.t) {
      case 'sofa':
      case 'armchair': {
        const bk = Math.min(24, d * 0.26),
          a = Math.min(20, w * 0.14)
        B(0, 8, 0, w, 12, d, cd)
        B(a, 20, bk, w - 2 * a, 22, d - bk, c)
        B(0, 20, 0, w, 60, bk, cd)
        B(0, 20, 0, a, 40, d, cd)
        B(w - a, 20, 0, a, 40, d, cd)
        legs(8, '#3a3632')
        break
      }
      case 'bed': {
        const pn = w >= 120 ? 2 : 1,
          pw = (w - 12 - (pn - 1) * 6) / pn
        B(0, 0, 0, w, 32, d, '#8a6a4c')
        B(0, 0, 0, w, 105, 8, '#8a6a4c')
        B(3, 32, 8, w - 6, 20, d - 11, '#ffffff')
        for (let k = 0; k < pn; k++) B(6 + k * (pw + 6), 52, 15, pw, 12, Math.min(40, d * 0.2), '#fbfaf7')
        B(2, 52, d * 0.36, w - 4, 5, d * 0.64 - 3, cd)
        break
      }
      case 'coffee':
      case 'table':
      case 'desk': {
        const hh = i.t === 'coffee' ? 42 : 75
        B(0, hh - 4, 0, w, 4, d, c)
        legs(hh - 4, cd, 5)
        break
      }
      case 'night':
        B(0, 0, 0, w, 55, d, c)
        break
      case 'dresser':
        B(0, 0, 0, w, 85, d, c)
        break
      case 'round':
        Cy(w / 2, 72, d / 2, w / 2, 3, c, w / 2, d / w)
        Cy(w / 2, 0, d / 2, 4, 72, cd)
        Cy(w / 2, 0, d / 2, mn * 0.22, 3, cd)
        break
      case 'chair':
        B(2, 43, d * 0.28, w - 4, 4, d * 0.72, c)
        B(2, 43, d * 0.28 - 4, w - 4, 48, 4, c)
        legs(43, cd, 3)
        break
      case 'ochair':
        Cy(w / 2, 40, d / 2 + 3, mn / 2 - 6, 8, c)
        B(w * 0.15, 48, d * 0.15, w * 0.7, 42, 5, c)
        Cy(w / 2, 5, d / 2, 3, 35, '#555555')
        Cy(w / 2, 0, d / 2, mn / 2 - 6, 5, '#555555')
        break
      case 'rug':
        B(0, 0, 0, w, 1.2, d, c)
        break
      case 'tv': {
        B(0, 0, 0, w, 48, d, c)
        B(w * 0.45, 48, d * 0.4, w * 0.1, 6, 6, '#222222')
        const sw2 = w * 0.72
        B((w - sw2) / 2, 54, d * 0.45, sw2, sw2 * 0.56, 3, '#141414')
        break
      }
      case 'shelf': {
        B(0, 0, 0, w, 200, 2, c)
        B(0, 0, 0, 2, 200, d, c)
        B(w - 2, 0, 0, 2, 200, d, c)
        for (let y = 0; y <= 198; y += 40) {
          B(0, y, 0, w, 2, d, c)
          if (y < 190) {
            let x = 4,
              k = 0
            while (x < w - 10) {
              const bw = 3 + ((x * 7 + y) % 5),
                bh = 20 + ((x * 13 + y) % 14)
              B(x, y + 2, 3, bw, bh, d * 0.72, BOOK[(x + y + k++) % BOOK.length])
              x += bw + 0.6
            }
          }
        }
        break
      }
      case 'wardrobe':
        B(0, 0, 0, w, 210, d, c)
        B(w / 2 - 0.5, 6, d, 1, 198, 0.6, cd)
        break
      case 'counter':
        B(0, 0, 0, w, 86, d, c)
        B(0, 86, 0, w, 4, d, '#bdb6ac')
        break
      case 'sink':
        B(0, 0, 0, w, 86, d, '#e7e2da')
        B(0, 86, 0, w, 4, d, '#bdb6ac')
        B(w * 0.15, 89, d * 0.18, w * 0.7, 1.5, d * 0.64, '#8f9a9e')
        Cy(w / 2, 90, d * 0.1, 1.5, 26, '#b8b8b8')
        break
      case 'stove':
        B(0, 0, 0, w, 86, d, '#e7e2da')
        B(0, 86, 0, w, 4, d, '#2b2622')
        break
      case 'fridge':
        B(0, 0, 0, w, 185, d, c)
        B(w - 9, 80, d, 3, 60, 2, '#999999')
        break
      case 'washer':
        B(0, 0, 0, w, 85, d, c)
        break
      case 'bath':
        B(0, 0, 0, w, 56, d, c)
        B(8, 49, 8, w - 16, 8, d - 16, '#bfd5dc')
        break
      case 'shower':
        B(0, 0, 0, w, 6, d, c)
        B(0, 6, d - 2, w, 195, 2, '#cfe3ea', GL)
        B(w - 2, 6, 0, 2, 195, d, '#cfe3ea', GL)
        break
      case 'toilet':
        B(w * 0.08, 0, 0, w * 0.84, 78, d * 0.3, c)
        Cy(w / 2, 0, d * 0.64, w / 2 - 1, 40, c, w / 2 - 1, (d * 0.35) / (w / 2 - 1))
        break
      case 'basin':
        B(2, 0, 2, w - 4, 78, d - 4, '#d8cfc2')
        B(0, 78, 0, w, 7, d, c)
        break
      case 'plant':
        Cy(w / 2, 0, d / 2, mn * 0.26, 38, '#b8876b', mn * 0.32)
        Sp(w / 2, 38 + mn * 0.45, d / 2, mn * 0.5, c)
        Sp(w / 2 + mn * 0.15, 38 + mn * 0.9, d / 2 - mn * 0.1, mn * 0.34, dk(c, 1.15))
        break
      case 'lamp':
        Cy(w / 2, 0, d / 2, mn * 0.35, 3, '#3a3632')
        Cy(w / 2, 3, d / 2, 1.5, 140, '#3a3632')
        Cy(w / 2, 135, d / 2, mn * 0.5, 32, c, mn * 0.32, 1, {
          emissive: new THREE.Color(c),
          emissiveIntensity: 0.45,
        })
        break
      case 'door': {
        const hh = Math.min(210, H - 10)
        B(-2, 0, d - 7, 4, hh, 14, '#ffffff')
        B(w - 2, 0, d - 7, 4, hh, 14, '#ffffff')
        B(-2, hh - 4, d - 7, w + 4, 4, 14, '#ffffff')
        // the leaf turns on its hinge at the wall: shut it fills the opening, open it
        // stands square to the wall, swung into the room
        const hp = new THREE.Group()
        hp.position.set(2, 0, d)
        q.add(hp)
        const dr = { i, hp, cur: i.shut ? 0 : Math.PI / 2 },
          parts = [add(new THREE.BoxGeometry(w - 4, hh - 4, 4), M('#f0ebe3'), (w - 4) / 2, (hh - 4) / 2, 0, hp)]
        for (const z of [-4, 4]) parts.push(add(new THREE.SphereGeometry(2.5, 12, 8), M('#a39a8c'), w - 14, 100, z, hp))
        for (const m of parts) m.userData.door = dr
        hp.rotation.y = dr.cur
        T3.doors.push(dr)
        break
      }
      case 'window': {
        const y0 = Math.min(90, H - 40),
          y1 = Math.min(210, H - 10)
        B(-3, y0 - 4, d / 2 - 10, w + 6, 4, 20, '#ffffff')
        B(0, y0, d / 2 - 1, w, y1 - y0, 2, '#cfe6f0', GL)
        B(0, y1, d / 2 - 6, w, 3, 12, '#ffffff')
        B(0, y0, d / 2 - 6, 3, y1 - y0, 12, '#ffffff')
        B(w - 3, y0, d / 2 - 6, 3, y1 - y0, 12, '#ffffff')
        B(w / 2 - 1.5, y0, d / 2 - 3, 3, y1 - y0, 6, '#ffffff')
        break
      }
      case 'wall':
        B(0, 0, 0, w, H, d, '#e9e4dc')
        break
      default:
        B(0, 0, 0, w, 60, d, c)
    }
    if (i.t === 'door' || i.t === 'window')
      T3.walls.push({ o, mx: i.x + i.w / 2, mz: i.y + i.d / 2, open: true })
  }
  cam3.dirty = true
}
function preset3(m) {
  mode3 = m
  const b = T3.bb,
    Rm = Math.max(b.w, b.h)
  for (const el of v3.querySelectorAll('.grp [data-v3]')) el.classList.toggle('on', el.dataset.v3 === m)
  if (m === 'eye') {
    cam3.t = [T3.lp[0], 140, T3.lp[1]]
    Object.assign(cam3, { ph: Math.PI / 2 - 0.06, r: clamp(Math.min(b.w, b.h) * 0.42, 40, 600) })
  } else {
    cam3.t = [T3.cx, m === 'top' ? 0 : 50, T3.cz]
    Object.assign(cam3, m === 'top' ? { ph: 0.03, r: Rm * 1.25 + 250 } : { ph: 0.92, r: Rm * 1.3 + 260 })
  }
  cam3.dirty = true
}
function upd3() {
  const { camera } = T3,
    c = cam3,
    t = c.t
  camera.position.set(
    t[0] + c.r * Math.sin(c.ph) * Math.sin(c.th),
    t[1] + c.r * Math.cos(c.ph),
    t[2] + c.r * Math.sin(c.ph) * Math.cos(c.th),
  )
  camera.lookAt(t[0], t[1], t[2])
  const dx = camera.position.x - T3.cx,
    dz = camera.position.z - T3.cz,
    L = Math.hypot(dx, dz) || 1,
    ux = dx / L,
    uz = dz / L,
    inside = mode3 === 'eye'
  for (const w of T3.walls) {
    const ct3 = cut && !inside && c.ph > 0.12 && (w.mx - T3.cx) * ux + (w.mz - T3.cz) * uz > T3.R * 0.15
    if (w.open) w.o.visible = !ct3
    else w.o.scale.y = ct3 ? 12 / w.H : 1
  }
}
function loop3() {
  cancelAnimationFrame(T3.raf)
  const f = () => {
    if (v3.hidden) return
    // doors swing to where they should be
    for (const dr of T3.doors) {
      const to = dr.i.shut ? 0 : Math.PI / 2
      if (dr.cur !== to) {
        dr.cur = Math.abs(to - dr.cur) < 0.1 ? to : dr.cur + Math.sign(to - dr.cur) * 0.1
        dr.hp.rotation.y = dr.cur
        cam3.dirty = true
      }
    }
    if (cam3.dirty) {
      cam3.dirty = false
      upd3()
      T3.r.render(T3.scene, T3.camera)
    }
    T3.raf = requestAnimationFrame(f)
  }
  f()
}
const p3 = new Map()
let d3 = null
const pd = () => {
  const [a, b] = [...p3.values()]
  return Math.hypot(a[0] - b[0], a[1] - b[1]) || 1
}
c3.addEventListener('contextmenu', (e) => e.preventDefault())
c3.addEventListener('pointerdown', (e) => {
  try {
    c3.setPointerCapture(e.pointerId)
  } catch (x) {}
  p3.set(e.pointerId, [e.clientX, e.clientY])
  d3 = { pan: e.button === 2 || e.shiftKey, d0: p3.size === 2 ? pd() : 0, r0: cam3.r, x0: e.clientX, y0: e.clientY }
  c3.style.cursor = 'grabbing'
})
// The door under the pointer, if nothing visible stands in front of it.
function door3At(e) {
  if (!T3?.doors.length || !THREE) return null
  const r = c3.getBoundingClientRect(),
    rc = T3.rc || (T3.rc = new THREE.Raycaster()),
    seen = (o) => {
      for (; o; o = o.parent) if (!o.visible) return false
      return true
    }
  rc.setFromCamera(
    new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1),
    T3.camera,
  )
  const hit = rc.intersectObject(T3.g, true).find((h) => !h.object.material.transparent && seen(h.object))
  return hit?.object.userData.door || null
}
c3.addEventListener('pointermove', (e) => {
  if (!d3) {
    if (e.pointerType === 'mouse') c3.style.cursor = door3At(e) ? 'pointer' : ''
    return
  }
  if (!p3.has(e.pointerId)) return
  const pr = p3.get(e.pointerId)
  p3.set(e.pointerId, [e.clientX, e.clientY])
  if (p3.size === 2) {
    if (!d3.d0) {
      d3.d0 = pd()
      d3.r0 = cam3.r
    }
    cam3.r = clamp((d3.r0 * d3.d0) / pd(), 20, 9000)
    cam3.dirty = true
    return
  }
  const dx = e.clientX - pr[0],
    dy = e.clientY - pr[1]
  if (d3.pan) {
    const s = cam3.r * 0.0016,
      th = cam3.th,
      t = cam3.t
    t[0] += -Math.cos(th) * dx * s - Math.sin(th) * dy * s
    t[2] += Math.sin(th) * dx * s - Math.cos(th) * dy * s
  } else {
    cam3.th -= dx * 0.008
    cam3.ph = clamp(cam3.ph - dy * 0.006, 0.02, mode3 === 'eye' ? 2.2 : 1.55)
  }
  cam3.dirty = true
})
const up3 = (e) => {
  p3.delete(e.pointerId)
  // a click, not a drag: open or shut the door under it
  if (e.type === 'pointerup' && d3 && !p3.size && !d3.d0 && Math.hypot(e.clientX - d3.x0, e.clientY - d3.y0) < 5) {
    const dr = door3At(e)
    if (dr) {
      if (dr.i.shut) delete dr.i.shut
      else dr.i.shut = true
      persist()
    }
  }
  if (!p3.size) {
    d3 = null
    c3.style.cursor = ''
  } else if (d3) d3.d0 = 0
}
c3.addEventListener('pointerup', up3)
c3.addEventListener('pointercancel', up3)
c3.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault()
    cam3.r = clamp(cam3.r * Math.exp(e.deltaY * 0.0012), 20, 9000)
    cam3.dirty = true
  },
  { passive: false },
)
v3.addEventListener('click', (e) => {
  const b = e.target.closest('[data-v3]')
  if (!b) return
  const a = b.dataset.v3
  if (a === 'close') close3D()
  else if (!T3) return
  else if (a === 'walls') {
    cut = !cut
    b.classList.toggle('on', cut)
    cam3.dirty = true
  } else preset3(a)
})
$('#v3room').addEventListener('change', (e) => {
  v3room = e.target.value
  if (!T3) return
  build3()
  preset3(mode3 === 'eye' && v3room === 'all' ? 'orbit' : mode3)
})
$('#v3h').addEventListener('change', (e) => {
  const v = parseFloat(e.target.value)
  if (v >= 150 && v <= 600) {
    S.ceil = Math.round(v)
    persist()
    if (T3) build3()
  } else e.target.value = S.ceil || 250
})

/* ---------- app ---------- */
function render() {
  for (const a of document.querySelectorAll('.tabs a'))
    a.getAttribute('href') === '#' + ui.tab
      ? a.setAttribute('aria-current', 'page')
      : a.removeAttribute('aria-current')
  for (const t of TABS) $('#v-' + t).classList.toggle('on', t === ui.tab)
  if (document.activeElement !== $('#pname')) $('#pname').value = S.name
  if (ui.tab === 'plan') {
    renderPlan()
    renderInsp()
  } else if (ui.tab === 'shopping') renderShop()
  else if (ui.tab === 'palettes') renderPals()
  else renderBoards()
}
function route() {
  const h = location.hash.slice(1)
  if (TABS.includes(h) && h !== ui.tab) {
    ui.tab = h
    ui.mode = null
    ui.cut = null
    render()
    persist()
  }
}
addEventListener('hashchange', route)
$('#pname').addEventListener('change', (e) =>
  change(() => {
    S.name = e.target.value.trim() || 'My apartment'
  }),
)
addEventListener('keydown', (e) => {
  const tg = e.target,
    typing = /^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName) || tg.isContentEditable,
    mod = e.ctrlKey || e.metaKey,
    k = e.key.toLowerCase()
  if (dlg.open) return
  if (!v3.hidden) {
    if (e.key === 'Escape') close3D()
    return
  }
  if (mod && !typing && (k === 'z' || k === 'y')) {
    e.preventDefault()
    k === 'y' || e.shiftKey ? redo() : undo()
    return
  }
  if (typing) return
  if (ui.mode && e.key === 'Escape') return setMode(null)
  if (ui.mode === 'split' && k === 'r' && !mod) return turnCut(e.shiftKey ? -1 : 1)
  if (ui.tab === 'plan' && ui.sel) {
    const o = selObj()
    if (!o) return
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault()
      act('del')
    } else if (k === 'r' && !mod && ui.sel.k === 'item')
      change(() => {
        o.r = ((((o.r || 0) + (e.shiftKey ? -90 : 90)) % 360) + 360) % 360
      })
    else if (k === 'm' && !mod && ui.sel.k === 'item') act('mirror')
    else if (k === 'r' && !mod && ui.sel.k === 'room') {
      const sp = space(o)
      change(() => turnSpace(sp, e.shiftKey ? -90 : 90))
    } else if (mod && k === 'd') {
      e.preventDefault()
      act('dup')
    } else if (e.key === 'Escape') {
      ui.sel = null
      renderPlan()
      renderInsp()
    } else if (e.key.startsWith('Arrow')) {
      e.preventDefault()
      const s = e.shiftKey ? 50 : 5,
        dx = e.key === 'ArrowLeft' ? -s : e.key === 'ArrowRight' ? s : 0,
        dy = e.key === 'ArrowUp' ? -s : e.key === 'ArrowDown' ? s : 0
      const sp = ui.sel.k === 'room' ? space(o) : null
      change(() => {
        if (sp) slideSpace(sp, dx, dy)
        else {
          o.x += dx
          o.y += dy
        }
      })
    }
  }
  if (ui.tab === 'boards' && bsel && (e.key === 'Delete' || e.key === 'Backspace')) {
    e.preventDefault()
    bv.querySelector('[data-ba="tdel"]')?.click()
  }
})

function boot() {
  const st = load('plan', null),
    u = load('ui', null)
  if (st && Array.isArray(st.rooms)) S = normS({ ...blank(), ...st })
  if (u)
    Object.assign(ui, {
      tab: u.tab,
      view: u.view,
      snap: u.snap ?? true,
      labels: u.labels ?? true,
      board: u.board,
      gbase: u.gbase || ui.gbase,
      gh: HARM[u.gh] ? u.gh : ui.gh,
    })
  imgCache = load('images', {}) || {}
  const h = location.hash.slice(1)
  if (TABS.includes(h)) ui.tab = h
  if (!TABS.includes(ui.tab)) ui.tab = 'plan'
  if (hosted)
    $('#warn').textContent =
      "This browser's storage is full, so recent changes aren't kept. Remove some photos from the mood boards, or use Backup to keep a copy."
  watchSaveProblem((p) => {
    $('#warn').hidden = !p
    $('#saved').textContent = hosted
      ? p
        ? 'Not saved'
        : 'Saved in this browser'
      : p
        ? 'Only in this browser'
        : 'Saved to disk'
  })
  render()
  if (!st) persist()
}
boot()
