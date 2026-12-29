// Window frames in a picture of the whole screen – for "Bildschirmfreigabe light": the
// presenter shares the whole screen and picks one window of it; viewers only get that part.
//
// Browsers do not tell a page where windows are, so they are looked for in the picture: long
// straight edges (rows or columns where the brightness jumps), joined where a horizontal and a
// vertical edge meet in a corner, and each rectangle scored by how much of its four sides really
// are edges. A window partly covered by another one keeps most of its sides.

const T = 10 // brightness jump (0..255) that counts as an edge
const GAP = 2 // pixels an edge may be interrupted
const CORNER = 5 // pixels between the ends of two edges that still make a corner (rounded corners)

/**
 * @param {{width, height, px: Float32Array}} g the screen in grayscale (about 640 px wide is enough)
 * @returns {{x, y, w, h, score}[]} rectangles, 0..1 of the picture, largest first
 */
export function detectWindows(g) {
  const { width: W, height: H, px } = g
  const at = (x, y) => px[y * W + x]
  // edge strength across a row boundary (horizontal edges) and a column boundary (vertical ones)
  const hEdge = (x, y) => (y > 0 && y < H ? Math.abs(at(x, y) - at(x, y - 1)) : 0)
  const vEdge = (x, y) => (x > 0 && x < W ? Math.abs(at(x, y) - at(x - 1, y)) : 0)
  const minLen = Math.max(20, Math.round(W * 0.035))

  const runs = (length, count, edge) => {
    const out = []
    for (let i = 1; i < count; i++) {
      let start = -1
      let gap = 0
      for (let j = 0; j <= length; j++) {
        const on = j < length && edge(i, j) > T
        if (on) {
          if (start < 0) start = j
          gap = 0
        } else if (start >= 0 && ++gap > GAP) {
          const end = j - gap
          if (end - start + 1 >= minLen) out.push({ at: i, from: start, to: end })
          start = -1
          gap = 0
        }
      }
    }
    return out
  }
  // horizontal: at = y, from/to = x; vertical: at = x, from/to = y
  const horizontal = runs(W, H, (y, x) => hEdge(x, y))
  const vertical = runs(H, W, (x, y) => vEdge(x, y))

  // how much of a side really is an edge (±1 px: a border can lie on either side of the line)
  const sideH = (y, x0, x1) => {
    let on = 0
    for (let x = x0; x <= x1; x++) if (hEdge(x, y) > T || hEdge(x, y - 1) > T || hEdge(x, y + 1) > T) on++
    return on / Math.max(1, x1 - x0 + 1)
  }
  const sideV = (x, y0, y1) => {
    let on = 0
    for (let y = y0; y <= y1; y++) if (vEdge(x, y) > T || vEdge(x - 1, y) > T || vEdge(x + 1, y) > T) on++
    return on / Math.max(1, y1 - y0 + 1)
  }
  const near = (a, b) => Math.abs(a - b) <= CORNER

  // corners: a horizontal and a vertical edge meeting at their ends
  const candidates = []
  const consider = (x0, y0, x1, y1) => {
    if (x1 - x0 < W * 0.08 || y1 - y0 < H * 0.08) return
    if (x1 - x0 > W * 0.97 && y1 - y0 > H * 0.9) return // the screen itself
    const sides = [sideH(y0, x0, x1), sideH(y1, x0, x1), sideV(x0, y0, y1), sideV(x1, y0, y1)]
    sides.sort((a, b) => b - a)
    // three sides well, the fourth at least partly (covered by another window)
    const score = (sides[0] + sides[1] + sides[2]) / 3
    if (score >= 0.6 && sides[3] >= 0.25) candidates.push({ x0, y0, x1, y1, score })
  }
  for (const h of horizontal) {
    for (const v of vertical) {
      // top left: both edges start there
      if (near(h.from, v.at) && near(h.at, v.from)) consider(v.at, h.at, h.to, v.to)
      // bottom right: both edges end there
      if (near(h.to, v.at) && near(h.at, v.to)) consider(h.from, v.from, v.at, h.at)
      // top right and bottom left: a window whose other corners are covered
      if (near(h.to, v.at) && near(h.at, v.from)) consider(h.from, h.at, v.at, v.to)
      if (near(h.from, v.at) && near(h.at, v.to)) consider(v.at, v.from, h.to, h.at)
    }
  }

  // the same window found from several corners: the best of each
  candidates.sort((a, b) => b.score - a.score)
  const kept = []
  const iou = (a, b) => {
    const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0))
    const iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0))
    const inter = ix * iy
    return inter / ((a.x1 - a.x0) * (a.y1 - a.y0) + (b.x1 - b.x0) * (b.y1 - b.y0) - inter)
  }
  for (const c of candidates) if (!kept.some((k) => iou(k, c) > 0.8)) kept.push(c)
  return kept
    .map((c) => ({ x: c.x0 / W, y: c.y0 / H, w: (c.x1 - c.x0) / W, h: (c.y1 - c.y0) / H, score: +c.score.toFixed(3) }))
    .sort((a, b) => b.w * b.h - a.w * a.h)
}

// ---------------------------------------------------------------- the title bar's buttons of a window known

/**
 * The three round buttons at the start of a window's title bar – in colour or grey (inactive),
 * on a light or dark bar – near the top left corner of `rect` (pixels of `g`, the screen in
 * grayscale at full size). scale: pixels per point. Their shape is compared, not their colour
 * (normalized cross-correlation, either sign: darker or lighter than the bar).
 * @returns {{x, y, gap, score} | null} x: the first button's centre, y: their centre line
 */
export function titleButtons(g, rect, scale = 1) {
  // (sizes differ between macOS versions – newer ones draw them larger, further apart, as rings –
  // and the pixels per point may not be known for sure: several sizes, around the expected one)
  let top = null
  const seen = new Set()
  for (const k of [scale, 1, 2]) {
    for (const [d, gap] of [[12, 20], [14, 22], [16, 24], [17, 26]]) {
      const key = `${Math.round(d * k)},${Math.round(gap * k)}`
      if (seen.has(key)) continue
      seen.add(key)
      const b = buttonsOfSize(g, rect, d * k, gap * k, k)
      if (b && (!top || b.score > top.score)) top = { ...b, k }
    }
  }
  // (on a real screen: the grey buttons of an inactive window about 0.65–0.7, elsewhere at most 0.4)
  return top && top.score >= 0.5 ? top : null
}

function buttonsOfSize(g, rect, d, gap, scale) {
  const tw = Math.round(2 * gap + d + 4 * scale)
  const th = Math.round(d + 4 * scale)
  // the three buttons on the bar, as templates without their mean: filled discs, and rings (a
  // darker edge around a light fill, as newer macOS draws inactive ones)
  const r = d / 2
  const template = (ring) => {
    const tpl = new Float32Array(tw * th)
    for (let y = 0; y < th; y++) {
      for (let x = 0; x < tw; x++) {
        let v = 0
        for (let i = 0; i < 3; i++) {
          const dist = Math.hypot(x + 0.5 - (2 * scale + r + i * gap), y + 0.5 - th / 2)
          v = Math.max(v, ring ? Math.max(0, 1 - Math.abs(dist - r + 0.5)) : Math.min(1, Math.max(0, r + 0.5 - dist)))
        }
        tpl[y * tw + x] = v
      }
    }
    let mean = 0
    for (const v of tpl) mean += v
    mean /= tpl.length
    let vt = 0
    for (let i = 0; i < tpl.length; i++) {
      tpl[i] -= mean
      vt += tpl[i] * tpl[i]
    }
    return { tpl, vt }
  }
  const disc = template(false)
  const ring = template(true)
  const { width: W, height: H, px } = g
  // (a little above and left of the frame, too: with large rounded corners the frame found may
  // start a few pixels inside the window)
  const x0 = Math.max(0, Math.round(rect.x - 6 * scale))
  const x1 = Math.min(W - tw, Math.round(rect.x + 30 * scale))
  const y0 = Math.max(0, Math.round(rect.y - 12 * scale))
  const y1 = Math.min(H - th, Math.round(rect.y + 46 * scale))
  let top = null
  const n = tw * th
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      let s = 0
      let ss = 0
      let c1 = 0
      let c2 = 0
      for (let ty = 0; ty < th; ty++) {
        let i = (y + ty) * W + x
        let k = ty * tw
        for (let tx = 0; tx < tw; tx++, i++, k++) {
          const v = px[i]
          s += v
          ss += v * v
          c1 += v * disc.tpl[k]
          c2 += v * ring.tpl[k]
        }
      }
      const vi = ss - (s * s) / n
      // (a plain bar: nothing round on it)
      if (vi < n * 2) continue
      const score = Math.max(Math.abs(c1) / Math.sqrt(vi * disc.vt), Math.abs(c2) / Math.sqrt(vi * ring.vt))
      if (!top || score > top.score) top = { x: x + 2 * scale + r, y: y + th / 2, gap, score }
    }
  }
  return top
}

/**
 * The close button of a Windows, GNOME or KDE title bar: an "✕" near the top right corner of
 * `rect` (in a circle or not, either sign). Same method as titleButtons.
 * @returns {{x, y, size, score} | null} its centre
 */
export function closeButton(g, rect, scale = 1) {
  const { width: W, height: H, px } = g
  let top = null
  for (const size of [10, 14]) {
    const s = Math.max(6, Math.round(size * scale))
    const t = s + Math.round(6 * scale)
    const tpl = new Float32Array(t * t)
    const c = (t - 1) / 2
    const half = s / 2
    const line = Math.max(1, 0.8 * scale)
    for (let y = 0; y < t; y++) {
      for (let x = 0; x < t; x++) {
        const dx = x - c
        const dy = y - c
        if (Math.abs(dx) > half || Math.abs(dy) > half) continue
        // distance to either diagonal
        const d = Math.min(Math.abs(dx - dy), Math.abs(dx + dy)) / Math.SQRT2
        tpl[y * t + x] = Math.max(0, Math.min(1, line + 0.5 - d))
      }
    }
    let mean = 0
    for (const v of tpl) mean += v
    mean /= tpl.length
    let vt = 0
    for (let i = 0; i < tpl.length; i++) {
      tpl[i] -= mean
      vt += tpl[i] * tpl[i]
    }
    const n = t * t
    const x0 = Math.max(0, Math.round(rect.x + rect.width - 64 * scale))
    const x1 = Math.min(W - t, Math.round(rect.x + rect.width - t))
    const y0 = Math.max(0, Math.round(rect.y + 1 * scale))
    const y1 = Math.min(H - t, Math.round(rect.y + 46 * scale))
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        let sum = 0
        let ss = 0
        let cov = 0
        for (let ty = 0; ty < t; ty++) {
          let i = (y + ty) * W + x
          let k = ty * t
          for (let tx = 0; tx < t; tx++, i++, k++) {
            const v = px[i]
            sum += v
            ss += v * v
            cov += v * tpl[k]
          }
        }
        const vi = ss - (sum * sum) / n
        if (vi < n * 4) continue
        const score = Math.abs(cov) / Math.sqrt(vi * vt)
        if (!top || score > top.score) top = { x: x + c, y: y + c, size: s, score }
      }
    }
  }
  return top && top.score >= 0.6 ? top : null
}

/**
 * The line of a window's title, to read – and whether it has a title bar at all: beside the three
 * buttons of a Mac (left), else left of the close button (Windows: the title at the left, after
 * minimize and maximize; GNOME, KDE: in the middle). null: no title bar found.
 * @param {'mac' | 'windows' | 'linux'} platform
 * @returns {{y, x0, x1} | null} pixels of g
 */
export function titleLine(g, rect, scale = 1, platform = 'mac') {
  // (the Mac's buttons first, wherever: a Mac shared from another computer's browser looks the same)
  const b = titleButtons(g, rect, scale)
  // (measured by the buttons themselves: their size says the pixels per point)
  if (b) return { y: b.y, x0: b.x + 2.7 * b.gap, x1: rect.x + rect.width - 0.6 * b.gap, k: b.gap / 20 }
  const c = closeButton(g, rect, scale)
  if (!c) return null
  // (Windows: minimize and maximize, 46 points each, left of it)
  const buttons = platform === 'windows' ? 2 * 46 * scale + 24 * scale : 3 * 26 * scale
  return { y: c.y, x0: rect.x + 8 * scale, x1: c.x - buttons, k: scale }
}

/** The platform as the browser says (for titleLine). */
export function platformOf(nav = typeof navigator !== 'undefined' ? navigator : {}) {
  const p = nav.userAgentData?.platform ?? nav.platform ?? ''
  return /mac/i.test(p) ? 'mac' : /win/i.test(p) ? 'windows' : 'linux'
}

// ---------------------------------------------------------------- windows by their title bar's buttons
// The surest sign of a window is its title bar: on a Mac three round buttons at its top left (in
// colour on the active window, grey or as rings on the others), elsewhere "─ □ ✕" at its top right.
// They are looked for on the whole picture – small marks that stand out from their surroundings,
// in the right shape and arrangement – and each window is followed from them: its top border and
// its side border, as far as they go. A part of the screen without such buttons (a panel, the
// content of a window) is no window of its own. On Linux an "✕" alone will do (GNOME has no other
// button), with borders on all four sides.

const MARK = 7 // brightness difference from the surroundings that makes a pixel part of a mark
const AROUND = 7 // … the surroundings: (2·7+1)² pixels

/**
 * The windows on a picture of the screen (RGBA at full size), found by their title bars, largest first.
 * @param {'mac' | 'windows' | 'linux'} platform
 * @returns {{x, y, width, height, kind: 'mac' | 'windows', active: boolean, front: boolean, ink: number, line: {y, x0, x1, k}}[]}
 *   pixels; line: where its title is (light-title.js titleBar); active: coloured buttons (Mac);
 *   front: over all the windows it overlaps; ink: how much its buttons stand out (greyed out: less)
 */
export function findWindows({ width: W, height: H, data }, platform = platformOf()) {
  const n = W * H
  const g = new Float32Array(n)
  for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2]
  // the surroundings' mean brightness, from an integral image
  const iw = W + 1
  const sum = new Float64Array(iw * (H + 1))
  for (let y = 0; y < H; y++) {
    let row = 0
    for (let x = 0; x < W; x++) {
      row += g[y * W + x]
      sum[(y + 1) * iw + x + 1] = sum[y * iw + x + 1] + row
    }
  }
  const mean = (x, y) => {
    const x0 = Math.max(0, x - AROUND)
    const y0 = Math.max(0, y - AROUND)
    const x1 = Math.min(W, x + AROUND + 1)
    const y1 = Math.min(H, y + AROUND + 1)
    return (sum[y1 * iw + x1] - sum[y0 * iw + x1] - sum[y1 * iw + x0] + sum[y0 * iw + x0]) / ((x1 - x0) * (y1 - y0))
  }
  // marks: darker (1) or lighter (2) than their surroundings
  const mark = new Uint8Array(n)
  const contrast = new Float32Array(n)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const d = (contrast[y * W + x] = g[y * W + x] - mean(x, y))
      if (d < -MARK) mark[y * W + x] = 1
      else if (d > MARK) mark[y * W + x] = 2
    }
  }
  // the marks as connected parts, small ones only (buttons, glyphs)
  const parts = []
  const seen = new Uint8Array(n)
  const stack = []
  for (let i = 0; i < n; i++) {
    if (!mark[i] || seen[i]) continue
    const kind = mark[i]
    let x0 = W
    let y0 = H
    let x1 = 0
    let y1 = 0
    let count = 0
    let r = 0
    let gr = 0
    let b = 0
    let ink = 0
    const pixels = []
    stack.push(i)
    seen[i] = 1
    while (stack.length) {
      const p = stack.pop()
      const x = p % W
      const y = (p - x) / W
      count++
      if (count <= 2000) pixels.push(p)
      r += data[p * 4]
      gr += data[p * 4 + 1]
      b += data[p * 4 + 2]
      ink = Math.max(ink, Math.abs(contrast[p]))
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const q = p + dy * W + dx
          if (q < 0 || q >= n || seen[q] || mark[q] !== kind || Math.abs((q % W) - x) > 1) continue
          seen[q] = 1
          stack.push(q)
        }
      }
    }
    const w = x1 - x0 + 1
    const h = y1 - y0 + 1
    if (w > 48 || h > 48 || w < 5 || h < 5) continue
    parts.push({ x0, y0, w, h, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, count, kind, ink, pixels, width: W, colour: [r / count, gr / count, b / count] })
  }

  const windows = []
  const add = (r, k, least, more) => {
    if (r && r.width >= least[0] * Math.max(1, k) && r.height >= least[1] * Math.max(1, k)) windows.push({ ...r, ...more(r) })
  }
  const left = edgeTools(g, W, H)
  if (platform === 'mac') {
    const buttons = macButtons(parts)
    for (const a of buttons) {
      const k = a.gap / 20
      add(left.frame(a, k, { up: 48, others: buttons, dock: 140 }), k, [150, 100], (r) => ({ kind: 'mac', active: a.coloured, ink: a.ink, line: { y: a.y, x0: a.x + 2.7 * a.gap, x1: r.x + r.width - 0.6 * a.gap, k } }))
    }
  } else {
    // (their buttons are at the right: the same on the mirrored picture)
    const right = edgeTools(g, W, H, true)
    const buttons = windowsButtons(parts, g, W, platform === 'linux').map((c) => ({ ...c, x: W - 1 - c.x, k: c.size / 10 }))
    for (const c of buttons) {
      const { k } = c
      const r = right.frame(c, k, { up: 30, others: buttons, dock: 64 })
      if (!r || (c.alone && !right.closed(r))) continue
      const x = W - r.x - r.width
      const beside = c.alone ? 78 * k : 104 * k // (minimize and maximize, left of it)
      add({ ...r, x }, k, [200, 120], () => ({ kind: 'windows', active: false, ink: c.ink, line: { y: c.y, x0: x + 8 * k, x1: W - 1 - c.x - beside, k } }))
    }
  }
  // one each (a window's buttons found twice; what fills a window from side to side down to its
  // bottom, below a toolbar with marks like buttons, is a part of it)
  const kept = []
  const near = (a, b) => Math.abs(a - b) < 8
  for (const w of windows.sort((a, b) => b.width * b.height - a.width * a.height)) {
    if (!kept.some((k) => near(k.x, w.x) && (near(k.y, w.y) || (near(k.width, w.width) && near(k.y + k.height, w.y + w.height))))) kept.push(w)
  }
  for (const w of kept) w.front = !kept.some((o) => o !== w && left.over(o, w))
  return kept
}

/**
 * The window the presenter just worked in (clicked into). On a Mac its buttons are coloured. Elsewhere:
 * of the windows in front the one that just came there – new, covered before, or its title bar no
 * longer greyed out –, else the one picked already, else the one whose title bar stands out, or the largest.
 * @param {{x, y, w, h, active, front, ink, kind}[]} windows findWindows', 0..1 of the picture, largest first
 * @param {typeof windows} before … on the picture before
 * @param {{x, y, w, h} | null} picked
 */
export function workedIn(windows, before = [], picked = null) {
  const coloured = windows.find((w) => w.active)
  if (coloured) return coloured
  const same = (a, b) => ['x', 'y', 'w', 'h'].every((v) => Math.abs(a[v] - b[v]) < 0.01)
  const was = (w) => before.find((b) => same(b, w))
  const front = windows.filter((w) => w.kind !== 'mac' && w.front)
  const came = before.length ? front.filter((w) => !was(w)?.front || w.ink > was(w).ink * CLEAR) : []
  if (came.length) return came[0]
  // (another one clicked into: this one's title bar just turned grey)
  const stayed = front.filter((w) => !was(w) || w.ink * CLEAR > was(w).ink)
  return stayed.find((w) => picked && same(w, picked)) ?? (stayed.length ? stayed : front).reduce((a, b) => (!a || b.ink > a.ink * CLEAR ? b : a), null)
}
const CLEAR = 1.25 // a title bar stands out this much more than a greyed out one

// three round marks in a row, equally far apart, of one size – the Mac's buttons
function macButtons(parts) {
  const round = parts.filter((p) => {
    const fill = p.count / (p.w * p.h)
    if (p.w < 7 || p.w > 34 || Math.abs(p.w - p.h) > Math.max(2, p.w * 0.25) || fill < 0.2 || fill > 0.95) return false
    // really round – a disc or a ring, not an arrow or a letter: nothing outside the circle, and
    // something in each quarter of it
    const r = Math.max(p.w, p.h) / 2
    const W = p.width
    let outside = 0
    const quarter = [0, 0, 0, 0]
    for (const q of p.pixels) {
      const x = (q % W) + 0.5 - (p.cx + 0.5)
      const y = Math.floor(q / W) + 0.5 - (p.cy + 0.5)
      if (Math.hypot(x, y) > r + 0.75) outside++
      quarter[(x < 0 ? 0 : 1) + (y < 0 ? 0 : 2)]++
    }
    const total = p.pixels.length
    return outside / total < 0.1 && quarter.every((c) => c / total > 0.15)
  })
  round.sort((a, b) => a.cy - b.cy || a.cx - b.cx)
  const found = []
  const near = (p, x, y, d) => round.find((q) => q !== p && Math.abs(q.cx - x) <= Math.max(2, d * 0.2) && Math.abs(q.cy - y) <= Math.max(2, d * 0.2) && Math.abs(q.w - d) <= Math.max(2, d * 0.3))
  for (const a of round) {
    const d = a.w
    for (const b of round) {
      if (b === a || Math.abs(b.cy - a.cy) > Math.max(2, d * 0.15) || Math.abs(b.w - d) > Math.max(2, d * 0.3)) continue
      const gap = b.cx - a.cx
      if (gap < 1.3 * d || gap > 2.4 * d) continue
      if (!near(a, b.cx + gap, a.cy, d)) continue
      // (a longer row of dots – colours to pick, a page indicator – is no title bar; nor are round
      // letters, with others between them)
      if (near(a, a.cx - gap, a.cy, d) || near(a, b.cx + 2 * gap, a.cy, d)) continue
      if (parts.some((p) => Math.abs(p.cy - a.cy) < d && [a.cx, b.cx].some((x) => p.cx > x + d * 0.6 && p.cx < x + gap - d * 0.6))) continue
      const coloured = a.colour[0] - a.colour[1] > 60 && a.colour[0] > 150
      found.push({ x: a.cx, y: (a.cy + b.cy) / 2, gap, ink: a.ink, coloured })
    }
  }
  return found
}

// an "✕" with a "□" (KDE: "⌃") to its left, two to seven times its size away – the buttons of a
// Windows title bar (alone: also an "✕" without one)
function windowsButtons(parts, g, W, alone) {
  const glyph = parts.filter((p) => p.w >= 7 && p.w <= 24 && Math.abs(p.w - p.h) <= Math.max(2, p.w * 0.2))
  const isX = (p) => {
    const on = new Set(p.pixels)
    let diag = 0
    let mid = 0
    const steps = p.w
    for (let i = 0; i < steps; i++) {
      const t = i / (steps - 1)
      const x = Math.round(p.x0 + t * (p.w - 1))
      const y1 = Math.round(p.y0 + t * (p.h - 1))
      const y2 = Math.round(p.y0 + (1 - t) * (p.h - 1))
      const hit = (xx, yy) => [-1, 0, 1].some((d) => on.has(yy * W + xx + d))
      if (hit(x, y1)) diag++
      if (hit(x, y2)) diag++
      // the middle row and column, away from the crossing
      if (Math.abs(t - 0.5) > 0.3) {
        if (on.has(Math.round(p.cy) * W + x)) mid++
        if (on.has(Math.round(p.y0 + t * (p.h - 1)) * W + Math.round(p.cx))) mid++
      }
    }
    return diag / (2 * steps) > 0.75 && mid / (steps * 0.8) < 0.35
  }
  // nothing beside it: a letter has others there, a drawing its lines
  const isolated = (p, leftOnly = false) => {
    const gap = Math.ceil(p.w * 0.5)
    let edges = 0
    for (let y = p.y0; y < p.y0 + p.h; y++) {
      for (let d = 3; d <= gap; d++) for (const x of leftOnly ? [p.x0 - d] : [p.x0 - d, p.x0 + p.w - 1 + d]) if (x > 0 && x < W && Math.abs(g[y * W + x] - g[y * W + x - 1]) > 8) edges++
    }
    return edges < p.h * 0.2
  }
  // an outline: "□", "❐" (its two squares may be apart: only its left side is free), "⌃"
  const isBox = (p, s) => {
    const fill = p.count / (p.w * p.h)
    return Math.abs(p.w - s) <= Math.max(3, s * 0.4) && p.h <= p.w * 1.2 && p.h >= p.w * 0.4 && fill > 0.25 && fill < 0.7
  }
  const found = []
  for (const x of glyph.filter((p) => isX(p) && isolated(p))) {
    const s = x.w
    const box = parts.some((q) => Math.abs(q.cy - x.cy) <= 3 && x.cx - q.cx > 1.8 * s && x.cx - q.cx < 7 * s && isBox(q, s) && isolated(q, true))
    if (box || alone) found.push({ x: x.cx, y: x.cy, size: s, ink: x.ink, alone: !box })
  }
  return found
}

// Following a window's borders from the buttons at the top left of its title bar (mirrored: at the
// top right – the picture is looked at mirrored, x counted from its right side).
function edgeTools(g, W, H, mirrored = false) {
  const T = 8
  const at = mirrored ? (x, y) => g[y * W + W - 1 - x] : (x, y) => g[y * W + x]
  const hEdge = (x, y) => (x >= 0 && x < W && y > 0 && y < H ? Math.abs(at(x, y) - at(x, y - 1)) : 0)
  const vEdge = (x, y) => (x > 0 && x < W && y >= 0 && y < H ? Math.abs(at(x, y) - at(x - 1, y)) : 0)
  const onRow = (x, y) => hEdge(x, y) > T || hEdge(x, y - 1) > T || hEdge(x, y + 1) > T
  const onCol = (x, y) => vEdge(x, y) > T || vEdge(x - 1, y) > T || vEdge(x + 1, y) > T
  // a border followed along a row or column as long as it goes on (gaps up to `gap`)
  const run = (from, to, on, gap) => {
    let end = from
    for (let v = from, miss = 0; v < to && miss <= gap; v++) {
      if (on(v)) {
        end = v
        miss = 0
      } else miss++
    }
    return end
  }
  const along = (n, a, b) => Array.from({ length: n }, (_, i) => Math.round(a + ((b - a) * (i + 0.5)) / n))
  const share = (list, on) => list.filter(on).length / list.length
  // how much of a line really is a border (0..1)
  const coverRow = (y, x0, x1) => share(along(96, x0, x1), (x) => onRow(x, y))
  const coverCol = (x, y0, y1) => share(along(96, y0, y1), (y) => onCol(x, y))
  // the row or column that is a border: one line all along – a strong jump here and there is text
  const straightest = (from, to, edge, points) => {
    let best = null
    for (let v = Math.round(from); v <= Math.round(to); v++) {
      const jumps = points.map((p) => edge(v, p))
      const s = share(jumps, (j) => j > T) + jumps.reduce((a, j) => a + Math.min(j, 60), 0) / (jumps.length * 600)
      if (!best || s > best.s) best = { v, s }
    }
    return best?.v
  }
  // the longest uninterrupted piece of border on a row (text has gaps)
  const stretch = (y, x0, x1) => {
    let longest = 0
    for (let x = Math.round(x0), from = x, last = x - 1; x <= x1; x++) {
      if (hEdge(x, y) <= T) continue
      if (x - last > 3) from = x
      last = x
      longest = Math.max(longest, x - from + 1)
    }
    return longest
  }
  const row = (y, x) => hEdge(x, y)
  const col = (x, y) => vEdge(x, y)
  return {
    /**
     * The window whose first button is at (x, y). k: pixels per point; up: how far above the button its
     * top border is at most (points); others: the buttons of the other windows; dock: the task
     * bar's (the Dock's) height at most (points).
     */
    frame({ x: bx, y: by }, k, { up, others, dock }) {
      const cx = Math.round(bx)
      const cy = Math.round(by)
      const holes = Math.max(4, Math.round(5 * k))
      const rowEnd = (y) => run(cx, W, (x) => onRow(x, y), holes)
      const colEnd = (x) => run(cy, H, (y) => onCol(x, y), holes)
      // its top border: the nearest row above the buttons with a long border; its near side likewise.
      // None up to the picture's edge (maximized, docked there): the edge (no end known)
      const nearest = (from, reach, end, start, length) => {
        for (let v = Math.round(from - 7 * k); v >= Math.max(1, from - reach * k); v--) if (end(v) - start >= length * k) return { at: v, end: end(v) }
        return from - reach * k < 1 ? { at: 0, end: null } : null
      }
      let top = nearest(cy, up, rowEnd, cx, 100)
      let near = nearest(cx, 40, colEnd, cy, 60)
      if (!top || !near) return null
      // the buttons may sit on a panel set into the window (the sidebar of newer Macs, the bars of
      // newer browsers): the window's own borders run a little further out, and further on
      const narrow = top.end !== null && top.end - near.at < 400 * k
      const low = near.end !== null && near.end - top.at < 120 * k
      let inset = false
      for (let d = Math.round(4 * k); (narrow || low) && !inset && d <= 16 * k; d++) {
        const y = top.at - d
        if (y < 1 || rowEnd(y) < top.end + (narrow ? 60 : -16) * k) continue
        const x = along(5, near.at - d - 2.5, near.at - d + 2.5).find((v) => v > 0 && coverCol(v, cy, cy + 100 * k) > 0.9)
        if (!x && near.at > 16 * k) continue
        top = { at: y, end: rowEnd(y) }
        near = x ? { at: x, end: colEnd(x) } : { at: 0, end: null }
        inset = true
      }
      // (maximized: the picture's edges, close by)
      if (!inset && (low || near.end === null) && top.at > 2 * k && Math.max(top.at, near.at) <= 16 * k) top = near = { at: 0, end: null }
      if (top.end !== null) top.at = straightest(top.at - 1, top.at + 1, row, along(48, cx, top.end))
      if (near.end !== null) near.at = straightest(near.at - 1, near.at + 1, col, along(48, cy, near.end))

      // its far side: a border beside the title bar and on below it – not a panel's, over which the top
      // border and the bottom one go on to the next one – before the next window's buttons at the same height
      const next = Math.min(W, ...others.filter((o) => Math.abs(o.y - by) < 12 * k && o.x > bx + 100 * k).map((o) => o.x - 6 * k))
      const beside = along(24, cy, cy + 40 * k)
      const below = (to) => (near.end === null ? null : straightest(near.end - 2, Math.min(H - 1, near.end + 28 * k), row, along(48, near.at + 20 * k, to - 20 * k)))
      let far = null
      let under = null
      for (let x = Math.round(cx + 100 * k); x < Math.min(next, top.end === null ? W : top.end + 28 * k); x++) {
        if (share(beside, (y) => onCol(x, y)) <= 0.9) continue
        const border = straightest(x, x + 2, col, beside)
        const goesOn = (y) => coverRow(y, far, border - Math.min(28 * k, (border - far) / 2)) > 0.9
        if (!far) {
          far = border
          under = below(far)
          // (no line there: the lower part of this side is covered)
          if (under !== null && coverRow(under, near.at + 20 * k, far - 20 * k) < 0.7) under = null
        } else if (top.end === null || (inset && border - far <= 16 * k) || (goesOn(top.at) && (under === null || goesOn(under)))) far = border
        x = border + 2
      }
      under ??= below(far ?? top.end)
      // the top border goes on to the picture's edge: so does the window – unless it ends at a border
      // where its bottom border ends, too, or where windows are docked
      if (next === W && (top.end === null || top.end >= W - 2)) {
        const ended = far && under && coverRow(under, far + 8 * k, W - 8 * k) < 0.5
        const docked = far && [1 / 4, 1 / 3, 1 / 2, 2 / 3, 3 / 4].some((p) => Math.abs(far - p * W) < 0.015 * W)
        if (!ended && !docked) far = W
      }
      // (none beside the title bar – another window lies there: where the top border ends)
      far ??= top.end === null ? Math.round(next) : straightest(top.end - 2, Math.min(W - 1, top.end + 20 * k), col, along(48, cy, near.end ?? H))

      // its bottom: where its sides end (rounded corners there) – the lower end of the two: the other
      // side may stop early, where another window covers it or where the window is as dark as the
      // desktop. None there: the picture's edge
      const across = [near.at + 20 * k, far - 20 * k]
      const ends = [near.end, far === W ? null : colEnd(far)].filter((e) => e !== null).map((end) => {
        const y = straightest(end - 2, Math.min(H - 1, end + 28 * k), row, along(96, ...across))
        const line = stretch(y, ...across) >= Math.min(100 * k, (across[1] - across[0]) / 2)
        return end + 28 * k >= H && !line ? { y: H, line: true } : { y, line }
      }).sort((a, b) => b.y - a.y)
      let [{ y: bottom, line }, higher] = [...ends, { y: H }]
      // (it went on a little, along what lies behind the window: the line above is it)
      if (ends.length === 2 && !line && higher.line && (bottom - higher.y < 40 * k || coverRow(bottom, ...across) < 0.25)) bottom = higher.y
      // (from side to side of the picture: down to the task bar, the Dock)
      if (!ends.length) for (let y = Math.round(H - 28 * k); y > H - dock * k; y--) if (stretch(y, ...across) > (across[1] - across[0]) * 0.9) {
        bottom = y
        break
      }
      return { x: near.at, y: top.at, width: far - near.at, height: bottom - top.at }
    },
    /** Borders on all four sides? (the picture's edge is one) */
    closed(r) {
      const x1 = r.x + r.width
      const y1 = r.y + r.height
      const c = 14 // (rounded corners)
      return [r.y < 1 || coverRow(r.y, r.x + c, x1 - c) > 0.7, y1 >= H || coverRow(y1, r.x + c, x1 - c) > 0.7, r.x < 1 || coverCol(r.x, r.y + c, y1 - c) > 0.7, x1 >= W || coverCol(x1, r.y + c, y1 - c) > 0.7].every(Boolean)
    },
    /** Does window a lie over window b? Then its borders are to be seen inside b, b's not inside a. */
    over(a, b) {
      const seen = (p, q) => {
        const inside = (x, y) => x > q.x + 6 && x < q.x + q.width - 6 && y > q.y + 6 && y < q.y + q.height - 6
        const xs = along(60, p.x + 14, p.x + p.width - 14)
        const ys = along(60, p.y + 14, p.y + p.height - 14)
        const points = [p.y, p.y + p.height].flatMap((y) => xs.filter((x) => inside(x, y)).map((x) => onRow(x, y)))
        points.push(...[p.x, p.x + p.width].flatMap((x) => ys.filter((y) => inside(x, y)).map((y) => onCol(x, y))))
        return points.length < 4 ? 0 : share(points, Boolean)
      }
      const s = seen(a, b)
      return s > 0.6 && s > seen(b, a)
    },
  }
}
