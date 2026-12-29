// The made-up desktop of the start page's recording: a household budget with a typing mistake.
// Anna circles it from her browser, takes the mouse and corrects it – every message, stroke and
// key press comes from the real viewer; only what the desktop app would do on a real screen
// (capture, click, type) happens on this page.
import { LightHost } from '/light-host.js'

const $ = (id) => document.getElementById(id)
const W = 600, H = 370, SCALE = 2
document.body.style.transform = `scale(${new URLSearchParams(location.search).get('density') ?? 1})`
const euro = (n) => n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'

// ------------------------------------------------------------------ the shared window
const items = [['Miete', 780], ['Strom', 890], ['Versicherungen', 124], ['Internet', 45]]
const INCOME = 2100
let cell = '' // '' | 'selected' | what is typed into it
let bar = items[1][1] // the bar follows the number

// as XHTML: shown on the desktop and, inside an SVG, drawn into the picture that is sent
function sheet() {
  const left = INCOME - items.reduce((sum, [, n]) => sum + n, 0)
  const row = ([name, n], i) => {
    const active = i === 1 && cell
    const text = active && cell !== 'selected' ? cell : euro(n)
    return `<div class="row"><span>${name}</span><b class="${active ? 'active' : ''}" ${i === 1 ? 'data-cell=""' : ''}>${text}</b></div>`
  }
  const chart = items.map(([name, n], i) => `<div class="col"><i style="height:${((i === 1 ? bar : n) / 890) * 205}px"></i><span>${name.slice(0, 5)}${name.length > 8 ? '.' : name.slice(5)}</span></div>`).join('')
  return `<div xmlns="http://www.w3.org/1999/xhtml" class="sheet"><style>
    .sheet { width: ${W}px; height: ${H}px; background: #fff; color: #18181b; font: 15px/1.4 system-ui, sans-serif; }
    .sheet * { box-sizing: border-box; }
    .sheet .title { display: flex; align-items: center; gap: 7px; height: 34px; padding: 0 13px; background: #e4e4e7; color: #3f3f46; font-weight: 600; font-size: 13px; }
    .sheet .title i { width: 11px; height: 11px; border-radius: 50%; }
    .sheet .title span { margin: 0 auto; padding-right: 50px; }
    .sheet .body { display: flex; gap: 26px; padding: 26px 24px; }
    .sheet .list { width: 300px; }
    .sheet h1 { margin: 0 0 14px; font-size: 21px; letter-spacing: -.01em; }
    .sheet .row { display: flex; justify-content: space-between; align-items: center; height: 46px; border-bottom: 1px solid #e4e4e7; }
    .sheet .row b { min-width: 104px; padding: 4px 8px; border: 2px solid transparent; border-radius: 5px; text-align: right; font-weight: 500; font-variant-numeric: tabular-nums; }
    .sheet .row b.active { border-color: #2563eb; background: #eff6ff; }
    .sheet .total { border: 0; margin-top: 8px; font-weight: 700; }
    .sheet .total b { font-weight: 800; font-size: 19px; color: ${left < 500 ? '#dc2626' : '#15803d'}; }
    .sheet .chart { display: flex; align-items: flex-end; gap: 12px; flex: 1; height: 282px; padding-top: 44px; }
    .sheet .col { display: flex; flex-direction: column; align-items: center; justify-content: flex-end; gap: 7px; width: 46px; height: 100%; color: #52525b; font-size: 12px; }
    .sheet .col i { width: 38px; border-radius: 5px 5px 0 0; background: #93c5fd; }
    .sheet .col:nth-child(2) i { background: #2563eb; }
  </style>
  <div class="title"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i><span>Haushaltsplan</span></div>
  <div class="body"><div class="list"><h1>Haushaltsplan</h1>${items.map(row).join('')}<div class="row total"><span>Bleibt im Monat</span><b>${euro(left)}</b></div></div>
  <div class="chart">${chart}</div></div></div>`
}

const canvas = Object.assign(document.createElement('canvas'), { width: W * SCALE, height: H * SCALE })
const ctx = canvas.getContext('2d')
let picture = null
async function paint() {
  const html = sheet()
  $('shared').innerHTML = html
  const next = new Image()
  next.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${W * SCALE}" height="${H * SCALE}" viewBox="0 0 ${W} ${H}"><foreignObject width="${W}" height="${H}">${html}</foreignObject></svg>`)
  await next.decode()
  picture = next
}
await paint()
setInterval(() => ctx.drawImage(picture, 0, 0), 33)

// a letter beside it that is not shared: viewers never see it
$('private').innerHTML = `<div style="height:30px;padding:5px 12px;background:#e4e4e7;color:#71717a;font-weight:600">Notizen</div>
  <div style="padding:14px 16px;color:#52525b;font-size:14px;line-height:1.9">Geschenk für Papa<br>Zahnarzt am Dienstag<br>Reifen wechseln</div>`

// ------------------------------------------------------------------ mouse and keyboard from afar
function input(m) {
  if (m.t === 'mouse' && m.a === 'down') {
    const at = $('shared').getBoundingClientRect()
    cell = document.elementsFromPoint(at.left + m.x * at.width, at.top + m.y * at.height).some((el) => el.matches('[data-cell]')) ? 'selected' : ''
  } else if (m.t === 'text' && cell) cell = (cell === 'selected' ? '' : cell) + m.s
  else if (m.t === 'key' && m.key.length === 1 && cell) cell = (cell === 'selected' ? '' : cell) + m.key
  else if (m.t === 'key' && m.key === 'Enter' && cell && cell !== 'selected') {
    items[1][1] = Number(cell.replace(',', '.'))
    cell = ''
    const from = bar, start = performance.now()
    const step = () => {
      const k = Math.min(1, (performance.now() - start) / 600)
      bar = from + (items[1][1] - from) * (1 - (1 - k) ** 3)
      paint()
      if (k < 1) requestAnimationFrame(step)
    }
    return step()
  } else return
  paint()
}

// ------------------------------------------------------------------ the desktop app's own pages
const listeners = {}
const emit = (name, payload) => { for (const listen of listeners[name] ?? []) listen({ payload }) }
const rect = { x: 154, y: 98, w: W, h: H }
const state = () => ({
  t: 'state', mode: 'control', kind: 'window', title: 'Haushaltsplan', paused: false, reachable: true, recording: false, remote: false, apps: [], resize: false, locked: false, voice_enabled: false, clipboard: true,
  windows: [{ w: 0, kind: 'window', title: 'Haushaltsplan', app: 'Tabellen', pw: W * SCALE, ph: H * SCALE, paused: false, reachable: true, front: true, z: 0, rect }],
  screens: [{ x: 0, y: 0, w: 800, h: 500 }],
})
const live = { link: 'https://peekaview.de/', title: 'Haushaltsplan', mode: 'control', linkKind: 'once' }
window.tauri = {
  core: { invoke: async (cmd) => ({ live_info: live, peers: [], get_settings: { voice_enabled: false }, permission_status: { accessibility: true } })[cmd] ?? null },
  event: { listen: async (name, handler) => { (listeners[name] ??= []).push(handler) }, emitTo: async () => {} },
}
const load = (id, src) => new Promise((done) => { $(id).onload = done; $(id).src = src })
await Promise.all([load('overlay', '/desktop/overlay.html?w=0'), load('toolbar', '/desktop/toolbar.html')])

const host = new LightHost({
  stream: canvas.captureStream(30), name: 'Jonas', turnService: null,
  onAnnotation: (m) => { emit('pv', JSON.stringify(m)); if (m.t === 'peers') emit('peers', m.list) },
  onChange: () => host?.admitAll(),
})
host.ice = []
host.mode = 'control'
host.state = state
const annotations = host.message.bind(host)
host.message = (viewer, m) => (['mouse', 'key', 'text'].includes(m.t) ? input(m) : annotations(viewer, m))
await host.start()
emit('pv', JSON.stringify(state()))
emit('pv', JSON.stringify({ t: 'frame', live: true }))

// ------------------------------------------------------------------ Anna's browser
await load('viewer', `/?name=Anna#${host.room}`)
const view = $('viewer').contentWindow
view.addEventListener('pointermove', (e) => {
  const over = view.document.elementFromPoint(e.clientX, e.clientY)
  $('mouse').classList.toggle('cross', !!over && view.getComputedStyle(over).cursor === 'crosshair')
  $('mouse').style.transform = `translate(${e.clientX}px, ${e.clientY + 36}px)`
}, true)
/** Where something in Anna's browser is on this page: a button, or the cell in the shared picture. */
window.find = (what) => {
  const box = (r, dx, dy) => ({ x: r.left + dx, y: r.top + dy, w: r.width, h: r.height })
  if (what !== 'cell') return box(view.document.querySelector(what).getBoundingClientRect(), 800, 36)
  const c = document.querySelector('[data-cell]').getBoundingClientRect(), s = $('shared').getBoundingClientRect(), v = window.find('.pv-screen'), k = v.w / s.width
  return { x: v.x + (c.left - s.left) * k, y: v.y + (c.top - s.top) * k, w: c.width * k, h: c.height * k }
}
window.connected = () => view.document.querySelector('.pv-screen')?.videoWidth > 0
