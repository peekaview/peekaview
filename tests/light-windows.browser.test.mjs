// "Bildschirmfreigabe light": the window clicked into, found on staged screens as Windows, macOS,
// GNOME and KDE draw them – drawn by the browser (HTML in a canvas), looked through by the picker's
// own code (light-windows.js).
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import test from 'node:test'
import { promisify } from 'node:util'
import { startServer } from './light-fixture.mjs'

const W = 1536
const H = 864
const BAR = 48 // the task bar
const LIGHT = 'linear-gradient(135deg,#bcd9f5,#5b8fd6 60%,#2d5fae)'
const DARK = 'radial-gradient(circle at 60% 40%,#22304a,#0b0f18)'

const box = (w, css, inner = '') => `<div style="position:absolute;left:${w.x}px;top:${w.y}px;width:${w.w}px;height:${w.h}px;box-sizing:border-box;overflow:hidden;${css}">${inner}</div>`
const text = (dark) => Array.from({ length: 50 }, (_, i) => `<div style="margin:9px 24px;height:14px;font:14px/14px sans-serif;color:${dark ? '#ccc' : '#333'};overflow:hidden;white-space:nowrap">${'Quartalsbericht Umsatz nach Region und Monat '.slice(i % 9).repeat(1 + ((i * 7) % 4))}</div>`).join('')
const cross = (x, y, r, colour, width = 1) => `<path d="M${x - r} ${y - r}L${x + r} ${y + r}M${x + r} ${y - r}L${x - r} ${y + r}" fill="none" stroke="${colour}" stroke-width="${width}"/>`

const draw = {
  // buttons 46 points apart, their signs 10 points; greyed out when inactive
  windows(w) {
    const ink = w.ink ?? (w.dark ? '#fff' : '#000')
    const off = w.active ? 1 : 0.45
    const sign = w.max ? '<path d="M18.5 13.5h7v7h-7zM20.5 13.5v-2h7v7h-2" fill="none"/>' : '<rect x="18.5" y="11.5" width="9" height="9" rx="1" fill="none"/>'
    // (some programs draw their own: closer together, bolder)
    const buttons = w.close
      ? `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="32" style="position:absolute;right:0;top:0;opacity:${off}"><g stroke="${ink}" stroke-width="2"><path d="M21 16h10M42 12h8v8h-8z" fill="none"/></g>${cross(66, 16, 4.5, ink, 1.5)}</svg>`
      : `<svg xmlns="http://www.w3.org/2000/svg" width="138" height="32" style="position:absolute;right:0;top:0;opacity:${off}"><g stroke="${ink}"><path d="M18 16.5h10"/><g transform="translate(46 0)">${sign}</g></g>${cross(115, 16, 5, ink)}</svg>`
    const frame = w.max ? '' : `border:1px solid ${w.dark ? '#3a3a3a' : 'rgba(117,117,117,.4)'};box-shadow:0 ${w.active ? '16px 32px rgba(0,0,0,.36)' : '4px 12px rgba(0,0,0,.2)'};${w.docked || w.square ? '' : 'border-radius:8px;'}`
    return box(w, `background:${w.dark ? '#1e1e1e' : '#fff'};${frame}`,
      `<div style="height:32px;background:${w.bar ?? (w.dark ? '#202020' : '#f3f3f3')};color:${ink};font:12px/32px sans-serif;padding-left:12px"><span style="opacity:${off}">Bericht.docx - Editor</span></div>${w.inside ?? ''}${text(w.dark)}${w.over ?? ''}${buttons}`)
  },
  // three buttons of 12 points, 20 points apart, on a bar of 28 points or a toolbar of 52
  mac(w) {
    const h = w.toolbar ? 52 : 28
    const colours = w.active ? ['#ff5f57', '#febc2e', '#28c840'] : Array(3).fill(w.dark ? '#5a5a5a' : '#d5d5d5')
    const buttons = colours.map((c, i) => `<i style="position:absolute;left:${(w.toolbar ? 14 : 8) + i * 20}px;top:${h / 2 - 6}px;width:12px;height:12px;border-radius:50%;background:${c}"></i>`).join('')
    // (newer Macs: the sidebar a panel set into the window, the buttons on it)
    const panel = w.sidebar ? `<div style="position:absolute;left:8px;top:8px;bottom:8px;width:210px;border-radius:18px;background:${w.dark ? '#2a2a2e' : '#f2f2f7'};box-shadow:0 0 0 1px rgba(0,0,0,.12),0 2px 10px rgba(0,0,0,.12)"></div>` : ''
    return box(w, `background:${w.dark ? '#1e1e1e' : '#fff'};border-radius:${w.sidebar ? 24 : 10}px;box-shadow:0 0 0 .5px rgba(0,0,0,.35),${w.dark ? 'inset 0 0 0 1px rgba(255,255,255,.14),' : ''}0 ${w.active ? '20px 50px rgba(0,0,0,.45)' : '6px 20px rgba(0,0,0,.25)'};`,
      `<div style="height:${h}px;background:${w.sidebar ? 'transparent' : w.dark ? '#2d2d2d' : w.active ? '#e8e8e8' : '#f6f6f6'}"></div><div style="margin-left:${w.sidebar ? 226 : 0}px">${text(w.dark)}</div>${panel}${buttons}`)
  },
  // GNOME: only an ✕, on a disc
  gnome(w) {
    const ink = w.active ? '#333' : '#999'
    return box(w, 'background:#fafafa;border-radius:12px;box-shadow:0 0 0 1px rgba(0,0,0,.12),0 8px 24px rgba(0,0,0,.3);',
      `<div style="height:46px;background:#ebebeb;text-align:center;font:700 14px/46px sans-serif;color:${ink}">Dateien</div>${text()}${w.over ?? ''}<svg xmlns="http://www.w3.org/2000/svg" style="position:absolute;right:11px;top:11px" width="24" height="24"><circle cx="12" cy="12" r="12" fill="#dadada"/>${cross(12, 12, 4, ink, 1.6)}</svg>`)
  },
  // KDE: ⌄ ⌃ ✕
  kde(w) {
    const ink = w.active ? '#232629' : '#8a8d90'
    return box(w, 'background:#fff;border-radius:6px 6px 0 0;box-shadow:0 0 0 1px rgba(0,0,0,.2),0 8px 24px rgba(0,0,0,.35);',
      `<div style="height:30px;background:#dee0e2;text-align:center;font:13px/30px sans-serif;color:${ink}">Dolphin</div>${text()}<svg xmlns="http://www.w3.org/2000/svg" style="position:absolute;right:6px;top:3px" width="80" height="24"><path d="M4 9l5 5 5-5M30 14l5-5 5 5" fill="none" stroke="${ink}" stroke-width="1.2"/>${cross(63, 12, 5, ink, 1.2)}</svg>`)
  },
}
const taskBar = box({ x: 0, y: H - BAR, w: W, h: BAR }, 'background:rgba(238,240,245,.95);', Array.from({ length: 9 }, (_, i) => `<i style="position:absolute;left:${W / 2 - 200 + i * 44}px;top:10px;width:28px;height:28px;border-radius:6px;background:hsl(${i * 40} 60% 55%)"></i>`).join(''))
const menuBar = (dark) => box({ x: 0, y: 0, w: W, h: 25 }, `background:${dark ? 'rgba(20,24,34,.9)' : 'rgba(240,244,250,.85)'};`, `<span style="font:600 13px/25px sans-serif;padding-left:20px;color:${dark ? '#eee' : '#111'}">Finder  Ablage  Bearbeiten</span>`)
const dock = box({ x: 420, y: H - 78, w: 700, h: 70 }, 'background:rgba(255,255,255,.35);border-radius:20px;', Array.from({ length: 11 }, (_, i) => `<i style="position:absolute;left:${12 + i * 62}px;top:9px;width:52px;height:52px;border-radius:13px;background:hsl(${i * 33} 65% 55%)"></i>`).join(''))
// a photo as the wallpaper
const photo = box({ x: 0, y: 0, w: W, h: H }, 'background:#3f5a3a;', Array.from({ length: 420 }, (_, i) => `<i style="position:absolute;left:${(i * 397) % W}px;top:${(i * 211) % H}px;width:${20 + ((i * 53) % 90)}px;height:${12 + ((i * 31) % 60)}px;border-radius:50%;background:hsl(${60 + ((i * 17) % 80)} 35% ${20 + ((i * 7) % 45)}%)"></i>`).join(''))
// a pattern, one of its lines where the window `one` begins
const tiles = box({ x: 0, y: 0, w: W, h: H }, 'background:repeating-conic-gradient(#334155 0 25%, #475569 0 50%) 0 10px / 160px 160px;')

const full = { x: 0, y: 0, w: W, h: H - BAR, max: true }
const one = { x: 200, y: 90, w: 980, h: 600 }
const large = { x: 100, y: 60, w: 1250, h: 700 }
const small = { x: 420, y: 220, w: 620, h: 420 }
const leftHalf = { x: 0, y: 0, w: W / 2, h: H - BAR, docked: true }
const rightHalf = { ...leftHalf, x: W / 2 }
const macFull = { x: 0, y: 25, w: W, h: H - 25, toolbar: true }
const macLeft = { ...macFull, w: W / 2 }
const macRight = { ...macLeft, x: W / 2 }
const sidebar = (colour) => `<div style="position:absolute;left:0;top:0;bottom:0;width:260px;background:${colour}"></div>`
// (newer browsers: their bars and the page set into the window)
const bars = (w) => `<div style="position:absolute;inset:0;background:#dedede"></div>${[[4, 80], [88, w.h - 94]].map(([y, h], i) => `<div style="position:absolute;left:4px;right:4px;top:${y}px;height:${h}px;box-sizing:border-box;border:1px solid #b9d3ee;border-radius:8px;overflow:hidden;background:${i ? '#fff' : 'linear-gradient(#b8d8f8 34px,#e4f0fc 34px)'}">${i ? text() : ''}</div>`).join('')}`
const banner = `<div style="position:absolute;left:360px;top:300px;width:520px;height:220px;background:#fff;border:1px solid #999;box-shadow:0 8px 30px rgba(0,0,0,.4)"><svg xmlns="http://www.w3.org/2000/svg" style="position:absolute;right:12px;top:12px" width="20" height="20">${cross(10, 10, 5, '#222', 1.5)}</svg></div>`
const statusBar = '<div style="position:absolute;left:0;right:0;bottom:0;height:24px;background:#0a64ad"></div>'

// [what it is, whose windows, the windows from the back to the front (the active one is to be found), pixels per point, more]
const screens = [
  ['one window', 'windows', [one]],
  ['one window, 125 %', 'windows', [one], 1.25],
  ['one window, 150 %', 'windows', [one], 1.5],
  ['Windows 10: square corners', 'windows', [{ ...one, square: true, bar: '#fff' }]],
  ['maximized', 'windows', [full]],
  ['maximized, 150 %', 'windows', [full], 1.5],
  ['maximized, no task bar, a status bar in the window', 'windows', [{ ...full, h: H, over: statusBar }], 1, { bare: true }],
  ['maximized, a side bar up to the top', 'windows', [{ ...full, dark: true, over: sidebar('#33363d') }], 1, { dark: true }],
  ['maximized, a page with a banner to close', 'windows', [{ ...full, over: banner }]],
  ['maximized, a browser with its bars set in', 'windows', [{ ...full, over: bars(full) }]],
  ['a browser with its bars set in', 'windows', [{ ...one, over: bars(one) }]],
  ['the buttons close together', 'windows', [large, { ...small, close: true }]],
  ['docked: the left one', 'windows', [rightHalf, leftHalf]],
  ['docked: the right one, dark', 'windows', [{ ...leftHalf, dark: true }, { ...rightHalf, dark: true }], 1, { dark: true }],
  ['docked left, the desktop beside it', 'windows', [leftHalf]],
  ['a small one over a large one', 'windows', [large, small]],
  ['a small one over a maximized one', 'windows', [full, small]],
  ['three, one over the other', 'windows', [{ x: 60, y: 40, w: 900, h: 560 }, { x: 240, y: 130, w: 900, h: 560 }, { x: 420, y: 220, w: 900, h: 560 }]],
  ['white over white', 'windows', [{ x: 60, y: 40, w: 1300, h: 740 }, { x: 300, y: 160, w: 760, h: 480 }]],
  ['a line of the desktop at the height of its top', 'windows', [one], 1, { tiles: true }],
  ['dark on a dark desktop', 'windows', [{ ...one, dark: true }], 1, { dark: true }],
  ['a title bar in colour', 'windows', [{ ...one, bar: '#185abd', ink: '#fff' }]],
  ['one window', 'mac', [one], 2],
  ['one window, not sharp', 'mac', [{ ...one, toolbar: true }]],
  ['a line of the desktop at the height of its top', 'mac', [one], 1, { tiles: true }],
  ['over a photo', 'mac', [{ ...one, toolbar: true }], 2, { photo: true }],
  ['fills the screen', 'mac', [macFull], 2],
  ['fills the screen down to the Dock', 'mac', [{ ...macFull, h: H - 25 - 86 }], 2, { dock: true }],
  ['fills the screen, with a side bar', 'mac', [{ ...macFull, sidebar: true }], 2],
  ['the left half', 'mac', [macRight, macLeft], 2],
  ['the right half', 'mac', [macLeft, macRight], 2],
  ['a small one over a large one', 'mac', [{ ...large, toolbar: true }, small], 2],
  ['dark on a dark desktop', 'mac', [{ ...one, dark: true }], 2, { dark: true }],
  ['with a side bar', 'mac', [{ ...one, sidebar: true, toolbar: true }], 2],
  ['with a side bar, dark', 'mac', [{ ...one, sidebar: true, toolbar: true, dark: true }], 2, { dark: true }],
  ['one window', 'gnome', [one]],
  ['a small one over a large one', 'gnome', [large, small]],
  ['one window', 'kde', [one]],
  ['a small one over a large one', 'kde', [large, small]],
]
const html = (system, windows, { dark, bare, photo: onPhoto, tiles: onTiles, dock: withDock } = {}) =>
  `<div xmlns="http://www.w3.org/1999/xhtml" style="position:relative;width:${W}px;height:${H}px;overflow:hidden;background:${dark ? DARK : LIGHT}">${onPhoto ? photo : ''}${onTiles ? tiles : ''}${withDock ? dock : ''}${windows.map(draw[system]).join('')}${system === 'mac' ? menuBar(dark) : bare ? '' : taskBar}</div>`

// in the browser: a screen drawn, looked through as light-pick.js does
const setup = `(async () => {
  const { findWindows, workedIn } = await import('/light-windows.js')
  window.qaLook = async (html, k, platform, before, picked) => {
    const image = new Image()
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><foreignObject width="100%" height="100%">' + html + '</foreignObject></svg>')
    await image.decode()
    const canvas = Object.assign(document.createElement('canvas'), { width: ${W} * k, height: ${H} * k })
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    ctx.scale(k, k)
    ctx.drawImage(image, 0, 0)
    const { width, height } = canvas
    const windows = findWindows(ctx.getImageData(0, 0, width, height), platform).map((w) => ({ ...w, x: w.x / width, y: w.y / height, w: w.width / width, h: w.height / height }))
    return { windows, active: workedIn(windows, before, picked) }
  }
  return true
})()`

async function withBrowser(run) {
  const server = await startServer()
  const session = 'pv-light-windows-' + process.pid + Math.random().toString(36).slice(2, 6)
  const browser = async (...args) => (await promisify(execFile)('agent-browser', ['--session', session, ...args], { encoding: 'utf8', timeout: 60000, maxBuffer: 1e8 })).stdout
  try {
    await browser('open', `http://127.0.0.1:${server.address().port}/404.html`)
    const evaluate = async (code) => JSON.parse(await browser('eval', code))
    await evaluate(setup)
    await run(evaluate)
  } finally {
    await browser('close').catch(() => {})
    await new Promise((done) => server.close(done))
  }
}
const platformOf = (system) => (system === 'gnome' || system === 'kde' ? 'linux' : system)
// (three pixels: a border drawn half see-through lies on either side)
const off = (found, want) => (found ? Math.max(Math.abs(found.x - want.x / W) * W, Math.abs(found.y - want.y / H) * H, Math.abs(found.w - want.w / W) * W, Math.abs(found.h - want.h / H) * H) : Infinity)

test('the window clicked into is found – whole and nothing beside it – as Windows, macOS, GNOME and KDE draw it', { timeout: 120000 }, () => withBrowser(async (evaluate) => {
  const wrong = []
  for (const [name, system, windows, k = 1, more] of screens) {
    const drawn = windows.map((w, i) => ({ ...w, active: i === windows.length - 1 }))
    const { windows: found, active } = await evaluate(`qaLook(${JSON.stringify(html(system, drawn, more))}, ${k}, '${platformOf(system)}')`)
    const d = off(active, windows.at(-1))
    if (d > 3) wrong.push(`${system}, ${name}: ${active ? `${d.toFixed(0)} points off` : 'none'}, found ${JSON.stringify(found.map((w) => [w.x * W, w.y * H, w.w * W, w.h * H].map(Math.round).join() + (w.front ? ' front' : '')))}`)
  }
  assert.deepEqual(wrong, [], `${wrong.length} of ${screens.length}`)
}))

test('another window clicked into is picked instead – also a smaller one, also beside it; a full screen program is none', { timeout: 60000 }, () => withBrowser(async (evaluate) => {
  const look = (windows, last, system = 'windows') => evaluate(`qaLook(${JSON.stringify(html(system, windows))}, 1, '${platformOf(system)}', ${JSON.stringify(last?.windows ?? [])}, ${JSON.stringify(last?.active ?? null)})`)
  const wide = { x: 40, y: 80, w: 900, h: 620 }
  const slim = { x: 980, y: 200, w: 500, h: 380 }
  const lit = (w) => ({ ...w, active: true })
  // (the share's own window in front: every other title bar greyed out)
  let last = { ...(await look([wide, slim])), active: null }
  for (const [windows, want] of [[[wide, lit(slim)], slim], [[lit(wide), slim], wide], [[lit(wide), slim], wide], [[wide, lit(slim)], slim]]) {
    last = await look(windows, last)
    assert.ok(off(last.active, want) <= 3, JSON.stringify(last))
  }
  // one over the other
  last = { ...(await look([small, large])), active: null }
  for (const [windows, want] of [[[large, lit(small)], small], [[small, lit(large)], large], [[large, lit(small)], small]]) {
    last = await look(windows, last)
    assert.ok(off(last.active, want) <= 3, JSON.stringify(last))
  }
  // (macOS: no title bar on a full screen program)
  const screen = box({ x: 0, y: 0, w: W, h: H }, 'background:#fff;', text())
  assert.equal((await evaluate(`qaLook(${JSON.stringify(`<div xmlns="http://www.w3.org/1999/xhtml">${screen}</div>`)}, 2, 'mac')`)).active, null)
}))
