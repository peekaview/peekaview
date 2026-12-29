// Records the start page's two pictures (web/teaser-*.mp4 with their stills): somebody shares a
// window with PeekaView Desktop, Anna watches in her browser, circles a mistake and corrects it.
// See tools/teaser/. Requires agent-browser, ffmpeg and cwebp.
//
//   node tools/record-teaser.mjs
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fakeRelay } from '../tests/light-fixture.mjs'

const here = dirname(fileURLToPath(import.meta.url)), web = resolve(here, '../web')
// the page is 1600 × 500 and shown enlarged: Chrome records one pixel per CSS pixel
const DENSITY = 1.5, WIDTH = 1600 * DENSITY, HEIGHT = 500 * DENSITY
const WINDOW_BAR = 143 // of a headless Chrome window
const FADE = 0.4 // s
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' }
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname.replace(/\/$/, '/index.html')
  try {
    let body = await readFile(path.startsWith('/teaser/') ? join(here, path) : join(web, path))
    if (path === '/signal.js') body = body + fakeRelay
    // inside the page's frames: the enlarged pixels, and for the app's own pages its other half
    const shim = `Object.defineProperty(window, 'devicePixelRatio', { value: ${DENSITY} });${path.startsWith('/desktop/') ? 'window.__TAURI__ = parent.tauri' : ''}`
    if (path.endsWith('.html') && !path.startsWith('/teaser/')) body = body.toString().replace('<head>', `<head><script>${shim}</script>`)
    response.setHeader('Content-Type', TYPES[extname(path)] ?? 'application/octet-stream')
    response.end(body)
  } catch { response.writeHead(404).end() }
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))

const session = `pv-teaser-${process.pid}`
const temp = mkdtempSync(join(tmpdir(), 'peekaview-teaser-'))
const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
try {
  run('agent-browser', '--session', session, 'open', 'about:blank')
  const socket = new WebSocket(run('agent-browser', '--session', session, 'get', 'cdp-url').split('\n').at(-1))
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail })
  let id = 0, target
  const waiting = new Map(), frames = []
  const cdp = (method, params = {}) => new Promise((done, fail) => { waiting.set(++id, { done, fail }); socket.send(JSON.stringify({ id, method, params, sessionId: target })) })
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data)
    if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); return m.error ? w.fail(new Error(m.error.message)) : w.done(m.result) }
    if (m.method !== 'Page.screencastFrame') return
    cdp('Page.screencastFrameAck', { sessionId: m.params.sessionId })
    frames.push({ at: m.params.metadata.timestamp, data: m.params.data })
  }
  const { targetId } = (await cdp('Target.getTargets')).targetInfos.find((t) => t.type === 'page')
  // the recording has the window's size, whatever the page's: exactly as large as the page
  const { windowId } = await cdp('Browser.getWindowForTarget', { targetId })
  await cdp('Browser.setWindowBounds', { windowId, bounds: { width: WIDTH, height: HEIGHT + WINDOW_BAR } })
  target = (await cdp('Target.attachToTarget', { targetId, flatten: true })).sessionId
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }
  await cdp('Page.enable')
  await cdp('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false })
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] })
  await cdp('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/teaser/?density=${DENSITY}` })
  for (let tries = 0; !(await evaluate('window.connected?.() ?? false')); tries++) {
    if (tries > 100) throw new Error('the viewer did not get a picture')
    await sleep(200)
  }

  // Anna's hand
  let at = { x: 1540, y: 440 }, down = false
  const mouse = (type, more = {}) => cdp('Input.dispatchMouseEvent', { type, x: at.x * DENSITY, y: at.y * DENSITY, button: down || type !== 'mouseMoved' ? 'left' : 'none', buttons: down ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1, ...more })
  async function along(ms, path) {
    const start = performance.now()
    for (let k = 0; k < 1; ) {
      k = Math.min(1, (performance.now() - start) / ms)
      at = path(k)
      await mouse('mouseMoved')
      await sleep(12)
    }
  }
  const smooth = (k) => k * k * (3 - 2 * k)
  function to(x, y, ms) {
    const from = at, bend = Math.hypot(x - from.x, y - from.y) * 0.08
    return along(ms, (k) => ({ x: from.x + (x - from.x) * smooth(k), y: from.y + (y - from.y) * smooth(k) - Math.sin(Math.PI * k) * bend }))
  }
  async function press(yes) { down = yes; await mouse(yes ? 'mousePressed' : 'mouseReleased') }
  async function click(what, ms) {
    const r = await evaluate(`find(${JSON.stringify(what)})`)
    await to(r.x + r.w / 2, r.y + r.h / 2, ms)
    await press(true); await sleep(70); await press(false)
  }

  await click('[data-tool=draw]', 300)
  await to(1500, 420, 300)
  await sleep(1500)
  await cdp('Page.startScreencast', { format: 'jpeg', quality: 96 })
  await sleep(700)
  const cell = await evaluate("find('cell')")
  const cx = cell.x + cell.w / 2 + 4, cy = cell.y + cell.h / 2, rx = cell.w / 2 + 12, ry = cell.h / 2 + 11
  const round = (k) => { const a = 0.75 - smooth(k) * Math.PI * 2.1; return { x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry * (1 + 0.06 * k) } }
  await to(round(0).x, round(0).y, 1000)
  await press(true); await along(1300, round); await press(false)
  await sleep(900)
  await click('[data-tool=control]', 1000)
  await sleep(350)
  await click('cell', 1000)
  await sleep(500)
  for (const key of '89,00') { await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key }); await sleep(170) }
  await sleep(350)
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter' })
  await sleep(500)
  await to(1470, 430, 1100)
  await sleep(2200)
  const end = Date.now() / 1000
  await cdp('Page.stopScreencast')
  socket.close()

  // one frame for each change of the page: shown until the next one
  const list = frames.map((f, i) => {
    writeFileSync(join(temp, `${i}.jpg`), Buffer.from(f.data, 'base64'))
    return `file ${i}.jpg\nduration ${Math.max(0.001, (frames[i + 1]?.at ?? end) - f.at).toFixed(4)}`
  })
  writeFileSync(join(temp, 'list.txt'), list.join('\n') + `\nfile ${frames.length - 1}.jpg\n`)
  const size = run('ffprobe', '-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', join(temp, '0.jpg'))
  if (size !== `${WIDTH},${HEIGHT}`) throw new Error(`recorded at ${size} – WINDOW_BAR does not fit this Chrome`)
  console.log(`${frames.length} frames, ${(end - frames[0].at).toFixed(1)} s`)
  for (const [name, x] of [['teaser-share', 0], ['teaser-watch', 0.5]]) {
    const out = join(web, name)
    // the end fades into the beginning
    const filter = `crop=iw/2:ih:iw*${x}:0,fps=30,settb=1/30,split[film][start];[start]trim=end_frame=1,loop=${FADE * 30}:1,setpts=N,fps=30,settb=1/30[first];[film][first]xfade=duration=${FADE}:offset=${(end - frames[0].at - FADE).toFixed(2)},format=yuv420p`
    run('ffmpeg', '-v', 'error', '-y', '-f', 'concat', '-i', join(temp, 'list.txt'), '-filter_complex', filter, '-c:v', 'libx264', '-preset', 'veryslow', '-crf', '27', '-movflags', '+faststart', '-an', `${out}.mp4`)
    // the still: Anna's circle is there
    run('ffmpeg', '-v', 'error', '-y', '-ss', '3.4', '-i', `${out}.mp4`, '-frames:v', '1', join(temp, `${name}.png`))
    run('cwebp', '-quiet', '-q', '86', join(temp, `${name}.png`), '-o', `${out}.webp`)
  }
} finally {
  server.close()
  try { run('agent-browser', '--session', session, 'close') } finally { rmSync(temp, { recursive: true, force: true }) }
}
