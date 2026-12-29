// The start page's teaser: a share seen from both sides, and the PeekaView owl playing peek-a-boo
// above it. Still with "prefers-reduced-motion".

const TAU = Math.PI * 2
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * The two recordings of a share, in step: what one side does shows on the other. They load and
 * run only while they can be seen; until then, and with reduced motion, their stills are there.
 * @param {HTMLElement} stage
 */
export function mountTeaser(stage) {
  const videos = [...stage.querySelectorAll('video')]
  for (const video of videos) video.poster = `${video.dataset.src}.webp`
  if (reduced()) return
  let visible = false, loaded = null
  const load = (video) => new Promise((ready) => {
    video.addEventListener('canplaythrough', ready, { once: true })
    video.preload = 'auto'
    video.src = `${video.dataset.src}.mp4`
  })
  // (a browser that saves power may refuse: the stills stay)
  const play = () => visible && videos.forEach((video) => video.play().catch(() => {}))
  new IntersectionObserver((changes) => {
    visible = changes.at(-1).isIntersecting
    if (!visible) return videos.forEach((video) => video.pause())
    loaded ??= Promise.all(videos.map(load))
    loaded.then(play)
  }, { threshold: 0.3 }).observe(stage)
  videos[0].addEventListener('ended', () => {
    for (const video of videos) video.currentTime = 0
    play()
  })
}

/**
 * The owl above the recordings: peeks up, blinks, looks at the visitor's pointer – or around while
 * that rests – and now and then ducks away and peeks up again.
 * @param {HTMLElement} root
 */
export function mountOwl(root) {
  root.innerHTML = `<div class="owl-body"><svg class="hero-owl" viewBox="0 0 24 24" aria-hidden="true">
    <defs><clipPath id="owl-eye-l"><circle cx="8" cy="11.5" r="3.2"/></clipPath><clipPath id="owl-eye-r"><circle cx="16" cy="11.5" r="3.2"/></clipPath></defs>
    <path fill="currentColor" fill-rule="evenodd" d="M3 3.5 8 6Q12 4.5 16 6l5-2.5v9C21 18 17 21 12 21S3 18 3 12.5V3.5ZM11.2 11.5a3.2 3.2 0 1 0-6.4 0 3.2 3.2 0 0 0 6.4 0Zm8 0a3.2 3.2 0 1 0-6.4 0 3.2 3.2 0 0 0 6.4 0ZM10.4 15.5 12 18l1.6-2.5h-3.2Z"/>
    <g clip-path="url(#owl-eye-l)"><circle class="owl-pupil" cx="8" cy="11.5" r="1.3" fill="currentColor"/><rect class="owl-lid" x="4.6" y="8.2" width="6.8" height="6.6" fill="currentColor" style="transform:scaleY(0)"/></g>
    <g clip-path="url(#owl-eye-r)"><circle class="owl-pupil" cx="16" cy="11.5" r="1.3" fill="currentColor"/><rect class="owl-lid" x="12.6" y="8.2" width="6.8" height="6.6" fill="currentColor" style="transform:scaleY(0)"/></g>
  </svg></div>`
  const svg = root.querySelector('svg'), body = root.firstElementChild
  const pupils = [...root.querySelectorAll('.owl-pupil')]
  const lids = [...root.querySelectorAll('.owl-lid')]
  const still = reduced()
  let look = [0, 0], want = [0, 0], frame = 0, timer = 0, lastMove = 0

  function blink(times = 1) {
    if (still) return
    let n = 0
    const one = () => {
      lids.forEach((lid) => lid.animate([{ transform: 'translateY(0) scaleY(0)' }, { transform: 'translateY(0) scaleY(1)', offset: 0.5 }, { transform: 'translateY(0) scaleY(0)' }], { duration: 170, easing: 'ease-in-out' }))
      if (++n < times) setTimeout(one, 240)
    }
    one()
  }
  // the lids scale from their top edge
  lids.forEach((lid) => { lid.style.transformBox = 'fill-box'; lid.style.transformOrigin = 'top'; lid.style.transform = 'scaleY(0)' })

  function aim(x, y) {
    const r = svg.getBoundingClientRect()
    const dx = x - (r.left + r.width / 2), dy = y - (r.top + r.height * 0.48)
    const d = Math.hypot(dx, dy) || 1
    const k = Math.min(1, d / 220) * 1.55
    want = [(dx / d) * k, (dy / d) * k]
  }
  function tick() {
    look = [look[0] + (want[0] - look[0]) * 0.18, look[1] + (want[1] - look[1]) * 0.18]
    pupils.forEach((p) => p.setAttribute('transform', `translate(${look[0].toFixed(2)} ${look[1].toFixed(2)})`))
    frame = requestAnimationFrame(tick)
  }
  // now and then: a blink, a look around, a tilt of the head – or duck away and peek again
  function idle() {
    const roll = Math.random()
    if (roll < 0.45) blink(Math.random() < 0.3 ? 2 : 1)
    else if (roll < 0.7 && performance.now() - lastMove > 2500) { const a = Math.random() * TAU; want = [Math.cos(a) * 1.5, Math.sin(a) * 1.1] }
    else if (roll < 0.85) svg.animate([{ transform: 'rotate(0)' }, { transform: 'rotate(-9deg)', offset: 0.3 }, { transform: 'rotate(-9deg)', offset: 0.7 }, { transform: 'rotate(0)' }], { duration: 1400, easing: 'ease-in-out' })
    else peek()
    timer = setTimeout(idle, 2200 + Math.random() * 3200)
  }
  function peek() {
    body.animate([{ transform: 'translateY(0)' }, { transform: 'translateY(78%)', offset: 0.35 }, { transform: 'translateY(78%)', offset: 0.6 }, { transform: 'translateY(-6%)', offset: 0.85 }, { transform: 'translateY(0)' }], { duration: 1500, easing: 'cubic-bezier(.3,.7,.4,1)' })
    setTimeout(() => blink(2), 1250)
  }
  if (!still) {
    body.animate([{ transform: 'translateY(100%)' }, { transform: 'translateY(100%)', offset: 0.25 }, { transform: 'translateY(-8%)', offset: 0.8 }, { transform: 'translateY(0)' }], { duration: 1300, easing: 'cubic-bezier(.3,.7,.4,1)' })
    setTimeout(() => blink(2), 1400)
    addEventListener('pointermove', (e) => { lastMove = performance.now(); aim(e.clientX, e.clientY) }, { passive: true })
    frame = requestAnimationFrame(tick)
    timer = setTimeout(idle, 3000)
    root.addEventListener('click', peek)
  }
  return { stop: () => { cancelAnimationFrame(frame); clearTimeout(timer) } }
}
