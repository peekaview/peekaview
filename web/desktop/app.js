// The PeekaView window of the desktop client: pick what to share (also to change a running share)
// and the join requests while nothing is shared. Opened from the tray icon; while sharing the
// toolbar takes over (toolbar.js); settings and permanent rooms have a window of their own.
import { icon, owl } from '../icons.js'
import { mountRooms } from '../fixed-rooms.js'
import { renderRequests } from './requests.js'

const { invoke } = window.__TAURI__.core
const { listen } = window.__TAURI__.event

const $ = (id) => document.getElementById(id)
const store = {
  get: (k) => { try { return localStorage.getItem(k) } catch { return null } },
  set: (k, v) => { try { localStorage.setItem(k, v) } catch {} },
}
const renderIcons = (root = document) => {
  for (const el of root.querySelectorAll('[data-icon]')) el.innerHTML = icon(el.dataset.icon, 17)
}

let sources = []
let kind = 'screen'
// picked sources: one screen, or up to six windows
let selected = []
const MAX_WINDOWS = 6
let invite = null
let fixedCall = null
let fixedCallName = ''
let destination = store.get('pv-share-destination') === 'contacts' ? 'contacts' : 'link'
let choosingContacts = destination === 'contacts'
mountRooms($('fixed-rooms'),{profileRoot:$('profile')})
listen('fixed-share', ({payload}) => {
  fixedCall = payload.id
  fixedCallName = payload.name
  destination = 'contacts'
  store.set('pv-share-destination', destination)
  choosingContacts = false
  switching = false
  applyInvite(null)
  showView()
  loadSources()
})
function clearFixedCall() {
  fixedCall = null
  fixedCallName = ''
  choosingContacts = destination === 'contacts'
  showView()
}
function chooseDestination(value) {
  destination = value
  store.set('pv-share-destination', destination)
  choosingContacts = value === 'contacts'
  if (choosingContacts) applyInvite(null)
  else { fixedCall = null; fixedCallName = '' }
  error()
  showView()
}
for (const button of document.querySelectorAll('[data-destination]')) {
  button.addEventListener('click', () => chooseDestination(button.dataset.destination))
}
$('fixed-call-change').addEventListener('click', () => chooseDestination('contacts'))
listen('fixed-call-ended',({payload})=>{if(fixedCall===payload)clearFixedCall()})
listen('fixed-rooms-open', () => chooseDestination('contacts'))
// picking new sources for the running share (from its toolbar)
let switching = false
let permissionsReady = false

// errors of this window go to PeekaView's log
window.addEventListener('error', (e) => invoke('log_js', { message: `main: ${e.message} (${e.filename}:${e.lineno})` }).catch(() => {}))
window.addEventListener('unhandledrejection', (e) => invoke('log_js', { message: `main: ${e.reason}` }).catch(() => {}))

renderIcons()
$('logo').innerHTML = owl(22)
$('name').value = store.get('pv-name') ?? ''

// ------------------------------------------------------------------ settings (kept on the Rust side,
// edited in the settings window)

let settings = {}
$('name').addEventListener('change', () => {
  store.set('pv-name', $('name').value.trim())
  if (!invite) invoke('set_settings', { patch: { name: $('name').value.trim() } }).then((s) => (settings = s))
})
$('settings-btn').addEventListener('click', () => invoke('rooms_window'))
listen('settings', (e) => {
  settings = e.payload ?? {}
  renderRoomChoice()
})
listen('toast', (e) => toast(String(e.payload)))

// ------------------------------------------------------------------ which room to share into
// a new link, the last one again ("Raumlink beibehalten", also in the tray menu), or a permanent room

let rooms = []
// how long the chosen link works
function linkValidity() {
  const choice = $('room-choice').value
  return choice === 'keep' ? 'Er bleibt auch für deine nächsten Freigaben gleich.' : choice.startsWith('room:') ? 'Ein fester Link bleibt immer gleich.' : 'Er gilt nur für diese Freigabe.'
}

function renderRoomChoice() {
  const select = $('room-choice')
  const value = select.value || (settings.keep_link ? 'keep' : 'new')
  select.replaceChildren()
  const add = (v, label) => select.append(Object.assign(document.createElement('option'), { value: v, textContent: label }))
  add('new', 'Neuer Link (einmalig)')
  add('keep', 'Letzten Link wiederverwenden')
  for (const r of rooms) add(`room:${r.id}`, `Fester Link: ${r.name}${r.pin ? ' (PIN)' : ''}`)
  add('manage', 'Feste Links verwalten …')
  select.value = [...select.options].some((o) => o.value === value) ? value : 'new'
}
$('room-choice').addEventListener('change', () => {
  const v = $('room-choice').value
  if (v === 'manage') {
    invoke('rooms_window', { links: true })
    return renderRoomChoice()
  }
  // "Letzten Link wiederverwenden" is the tray's "Letzten Link beibehalten"
  saveUi()
  updateStart()
  if ((v === 'keep') !== !!settings.keep_link) invoke('set_settings', { patch: { keep_link: v === 'keep' } }).then((s) => (settings = s))
})
listen('rooms', (e) => {
  rooms = e.payload ?? []
  renderRoomChoice()
})
const settingsReady = Promise.all([invoke('get_settings'), invoke('rooms_list')]).then(([s, r]) => {
  settings = s ?? {}
  rooms = r ?? []
  // settings from before they were kept on the Rust side
  if (settings.keep_link == null && store.get('pv-keep') === '1') invoke('set_settings', { patch: { keep_link: true } }).then((x) => (settings = x))
  if (!$('name').value && settings.name) $('name').value = settings.name
  renderRoomChoice()
})

// ------------------------------------------------------------------ join requests

// (while sharing they appear below the toolbar)
listen('join-requests', (e) => renderRequests($('requests'), e.payload ?? []))

function error(msg) {
  $('error').textContent = msg ?? ''
  $('error').hidden = !msg
}

// ------------------------------------------------------------------ the picker: a new share, or other sources for the running one

listen('picker', (e) => {
  switching = !!e.payload
  showView()
  loadSources()
})
// the running share ended: back to a new share
listen('ended', (e) => {
  switching = false
  showView()
  if (e.payload) error(e.payload)
})

function showView() {
  $('cancel-switch').hidden = !switching
  $('name').hidden = switching
  $('room-choice').hidden = switching || !!fixedCall
  $('live-badge').hidden = !switching
  $('update-banner').hidden = switching || !updateReady
  $('share-destination').hidden = switching || !!invite
  const groups = choosingContacts && !switching
  $('picker').hidden = groups
  $('fixed-rooms').hidden = !groups
  $('fixed-call-banner').hidden = groups || !fixedCall || switching
  $('fixed-call-label').textContent = fixedCallName ? `Teilen mit ${fixedCallName}` : 'Mit Kontakt oder Gruppe teilen'
  for (const button of document.querySelectorAll('[data-destination]')) button.setAttribute('aria-pressed', String(button.dataset.destination === destination))
  updateStart()
  highlight()
  saveUi()
}
$('cancel-switch').addEventListener('click', () => {
  switching = false
  showView()
  invoke('hide_window')
})

// red frames around the picked windows while picking (and this window is in front)
function highlight() {
  const picking = permissionsReady && !$('picker').hidden && document.hasFocus() && document.visibilityState === 'visible'
  invoke('highlight', { sources: picking ? selected : [] })
}
window.addEventListener('focus', () => {
  highlight()
  // fresh thumbnails when coming back to the picker
  if (Date.now() - loadedAt > 5000) loadSources()
})
window.addEventListener('blur', highlight)

// ------------------------------------------------------------------ picker

function renderGrid(loading = false) {
  const grid = $('grid')
  if (loading) {
    grid.innerHTML = Array.from({ length: 6 }, () => '<div class="card skeleton"><div class="thumb"></div><div class="meta"><strong>&nbsp;</strong><span>&nbsp;</span></div></div>').join('')
    return
  }
  const list = sources.filter((s) => s.kind === kind)
  if (!list.length) {
    grid.innerHTML = `<div class="empty">${kind === 'screen' ? 'Kein Bildschirm gefunden.' : 'Keine teilbaren Fenster gefunden.'}</div>`
    return
  }
  grid.replaceChildren(
    ...list.map((s) => {
      const card = document.createElement('button')
      card.className = 'card'
      const index = selected.indexOf(s.id)
      card.classList.toggle('selected', index >= 0)
      card.innerHTML = '<div class="thumb"></div><div class="meta"><strong></strong><span></span></div>'
      const thumb = card.querySelector('.thumb')
      if (s.thumb) thumb.style.backgroundImage = `url("${s.thumb}")`
      else thumb.innerHTML = icon(s.kind, 32)
      if (index >= 0 && s.kind === 'window') thumb.insertAdjacentHTML('beforeend', `<span class="pick">${index + 1}</span>`)
      // the app's name, below it the (shortened) window title – no tooltip over the picture
      card.querySelector('.meta strong').textContent = s.kind === 'window' ? s.app : s.title
      card.querySelector('.meta span').textContent = s.kind === 'window' ? s.title : s.app
      card.addEventListener('click', () => select(s.id))
      card.addEventListener('dblclick', () => {
        if (!selected.includes(s.id)) select(s.id)
        start()
      })
      return card
    }),
  )
}

// a screen is shared alone; windows can be combined (click again to remove one)
function select(id) {
  const source = sources.find((s) => s.id === id)
  if (!source) selected = []
  else if (source.kind === 'screen') selected = [id]
  else if (selected.includes(id)) selected = selected.filter((x) => x !== id)
  else {
    selected = [...selected.filter((x) => x.startsWith('window:')), id]
    if (selected.length > MAX_WINDOWS) {
      selected = selected.slice(-MAX_WINDOWS)
      toast(`Höchstens ${MAX_WINDOWS} Fenster gleichzeitig.`, 'info')
    }
  }
  saveUi()
  updateStart()
  renderGrid()
  highlight()
}

function updateStart() {
  $('start').disabled = !selected.length
  const n = selected.filter((x) => x.startsWith('window:')).length
  $('start-label').textContent = switching ? (n > 1 ? `${n} Fenster teilen` : 'Wechseln') : n > 1 ? `${n} Fenster teilen` : 'Freigabe starten'
  // say what is missing instead of a silently greyed out button
  $('picker-title').textContent = switching ? 'Was sollen die anderen stattdessen sehen?' : 'Was sollen die anderen sehen?'
  $('picker-lead').textContent = kind === 'window'
    ? 'Klicke auf ein Fenster. Mehrere Fenster: einfach nacheinander anklicken.'
    : 'Klicke auf deinen Bildschirm – oder oben auf „Fenster“, um nur ein Programm zu zeigen.'
  $('start-hint').textContent = !selected.length
    ? 'Zuerst oben etwas anklicken.'
    : switching || fixedCall ? '' : `Danach den Link verschicken – die anderen öffnen ihn im Browser. ${linkValidity()}`
}

let loadedAt = 0
async function loadSources() {
  if (!permissionsReady) return
  loadedAt = Date.now()
  if (!sources.length) renderGrid(true)
  try {
    sources = await invoke('list_sources')
  } catch (e) {
    sources = []
    error(String(e))
  }
  selected = selected.filter((id) => sources.some((s) => s.id === id))
  saveUi()
  updateStart()
  renderGrid()
  highlight()
}

for (const tab of document.querySelectorAll('.tab')) {
  tab.addEventListener('click', () => {
    kind = tab.dataset.kind
    for (const t of document.querySelectorAll('.tab')) t.classList.toggle('active', t === tab)
    saveUi()
    renderGrid()
    updateStart()
  })
}
$('refresh').addEventListener('click', async () => {
  const b = $('refresh')
  b.classList.add('busy')
  b.disabled = true
  try {
    await loadSources()
    toast('Liste aktualisiert', 'ok', 1500)
  } finally {
    b.classList.remove('busy')
    b.disabled = false
  }
})

// ------------------------------------------------------------------ sharing

async function start() {
  error()
  if (!selected.length) return
  if (switching) return switchSource()
  const status = await invoke('permission_status')
  if (!status.screen) {
    error('PeekaView darf den Bildschirm noch nicht aufnehmen. Bitte in den Systemeinstellungen erlauben (die Hilfe zeigt wie) – danach startet PeekaView kurz neu.')
    return invoke('request_permission', { kind: 'screen' })
  }

  const name = $('name').value.trim() || 'Host'
  store.set('pv-name', $('name').value.trim())
  $('start').disabled = true
  // starting takes a moment (capture, connection data): say so
  $('start-label').textContent = 'Wird gestartet …'
  try {
    // "Letzten Link beibehalten": the same room secret and presenter key as last time;
    // a permanent room: its secret and key
    const choice = (invite || fixedCall) ? 'new' : $('room-choice').value
    settings = await invoke('get_settings')
    const keep = choice === 'keep'
    let kept = keep ? { room: store.get('pv-keep-room'), key: store.get('pv-keep-key') } : {}
    if (choice.startsWith('room:')) {
      const k = await invoke('room_keys', { id: choice.slice(5) })
      kept = { room: k.secret, key: k.signingKey }
    }
    const hosted = await invoke('start_share', {
      site: 'https://peekaview.de',
      name,
      sources: selected,
      room: invite?.room || kept.room || null,
      signingKey: invite?.signingKey || kept.key || null,
      color: invite?.color ?? null,
      relays: invite?.relays ?? settings.relays ?? [],
      ice: invite?.ice ?? null,
      turnUrls: settings.turn_urls ?? [],
      turnSecret: settings.turn_secret || null,
      fixedCall,
      // a share continued from the browser: what viewers may
      mode: invite?.mode ?? null,
    })
    // (taken over: its key is the running share's now, not one for the next share)
    if (invite?.handover) {
      invite = null
      $('invite').hidden = true
      saveUi()
    }
    if (keep) {
      store.set('pv-keep-room', hosted.secret)
      store.set('pv-keep-key', hosted.signingKey)
    }
    // this window closes, the toolbar comes up – with the link in the clipboard
  } catch (e) {
    error(String(e))
    if (String(e).includes('Bildschirmaufnahme')) invoke('request_permission', { kind: 'screen' })
  } finally {
    updateStart()
  }
}

$('start').addEventListener('click', start)

const sourceTitle = (s) => (s.kind === 'window' ? `${s.app} – ${s.title}` : s.title)
const sharedTitle = () => {
  const list = selected.map((id) => sources.find((s) => s.id === id)).filter(Boolean)
  return list.length > 1 ? list.map((s) => s.app || s.title).join(', ') : list[0] ? sourceTitle(list[0]) : ''
}

// a running share switches to another screen / window; room, viewers, voice and recording continue
async function switchSource() {
  $('start').disabled = true
  try {
    await invoke('switch_source', { sources: selected })
    switching = false
    showView()
    invoke('toast', { text: `Jetzt geteilt: ${sharedTitle() || 'neue Auswahl'}` })
  } catch (e) {
    error(String(e))
  } finally {
    updateStart()
  }
}

// ------------------------------------------------------------------ invitations (peekaview://share?…)
// … and a share from the browser to go on with here (peekaview://continue?…): the same room and
// link; the browser tab steps down once this share is live, its viewers ask to come in here

function applyInvite(data) {
  invite = data
  if (invite) { fixedCall = null; fixedCallName = ''; destination = 'link'; choosingContacts = false }
  showView()
  $('invite').hidden = !invite
  if (!invite) return
  if (invite.name) $('name').value = invite.name
  if (invite.handover) {
    $('invite-room').textContent = 'Freigabe aus dem Browser weiterführen'
    $('invite-server').textContent = 'Deine Zuschauer wechseln mit demselben Link mit, du lässt sie hier noch einmal zu. Danach kannst du in der Leiste „Steuern“ erlauben.'
  } else {
    $('invite-room').textContent = 'Einladung zu einer Bildschirmfreigabe'
    // always show where the viewers will watch
    $('invite-server').textContent = 'Zuschauer-Website: peekaview.de'
  }
  loadSources()
}

$('invite-clear').addEventListener('click', () => applyInvite(null))
listen('invite', (e) => applyInvite(e.payload))
invoke('take_invite').then((data) => data && applyInvite(data))

// ------------------------------------------------------------------ toasts & macOS permissions

let toastTimer
function toast(text, kind = 'ok', ms = 3500) {
  $('toast').querySelector('span').textContent = text
  $('toast').classList.toggle('info', kind === 'info')
  $('toast').firstElementChild.outerHTML = icon(kind === 'info' ? 'record' : 'check', 17)
  $('toast').hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => ($('toast').hidden = true), ms)
}

listen('permission-granted', () => {
  if (initialized) {
    toast('PeekaView ist freigeschaltet.')
    invoke('main_ready')
  } else initialize()
})
listen('initialize', () => initialize())

// The last known permission state survives restarts: a permission granted in the meantime
// (PeekaView or macOS restarted the app for it) is greeted right after the start.
function rememberPermissions(update) {
  let known = {}
  try {
    known = JSON.parse(store.get('pv-perm') ?? '{}') ?? {}
  } catch {}
  store.set('pv-perm', JSON.stringify({ ...known, ...update }))
  return known
}

$('perm-fix').addEventListener('click', () => invoke('request_permission', { kind: 'screen' }))
// ------------------------------------------------------------------ continue after a restart

// e.g. macOS "Beenden & erneut öffnen" after granting a permission
function saveUi() {
  if (!permissionsReady) return
  store.set('pv-ui', JSON.stringify({ selected, kind, invite, switching, fixedCall, fixedCallName, destination, choosingContacts, room: $('room-choice').value }))
}

async function restoreUi(hosted) {
  await settingsReady
  let ui
  try {
    ui = JSON.parse(store.get('pv-ui') ?? 'null')
  } catch {}
  if (ui) {
    fixedCall = hosted?.fixedCall || ui.fixedCall || null
    fixedCallName = fixedCall ? ui.fixedCallName || '' : ''
    const savedDestination = store.get('pv-share-destination') || ui.destination
    destination = fixedCall || ['contacts','group'].includes(savedDestination) || ui.kind === 'rooms' ? 'contacts' : 'link'
    choosingContacts = ui.choosingContacts ?? ui.choosingGroup ?? (destination === 'contacts' && !fixedCall)
    if (!invite && ui.invite && !fixedCall) applyInvite(ui.invite)
    kind = ui.kind === 'window' ? 'window' : 'screen'
    for (const t of document.querySelectorAll('.tab')) t.classList.toggle('active', t.dataset.kind === kind)
    selected = Array.isArray(ui.selected) ? ui.selected : []
    if ([...$('room-choice').options].some((option) => option.value === ui.room)) $('room-choice').value = ui.room
    switching = !!hosted && !!ui.switching
  }
  await loadSources()
  showView()
  if (switching) await invoke('show_picker', { switching: true })
}

// local network access (macOS): without it phones in the same Wi-Fi never connect
const showNetwork = (allowed) => ($('net-banner').hidden = allowed !== false)
listen('local-network', (e) => showNetwork(!!e.payload))
invoke('local_network_status').then(showNetwork).catch(() => {})
window.addEventListener('focus', () => invoke('local_network_status').then(showNetwork).catch(() => {}))
$('net-fix').addEventListener('click', () => invoke('open_local_network_settings').catch((e) => error(String(e))))

// a newer version (update.rs); not offered while sharing, as PeekaView restarts for it
let updateReady = false
function showUpdate(ready) {
  updateReady = ready
  $('update-banner').hidden = switching || !ready
}
listen('update', () => showUpdate(true))
invoke('update_available').then((ready) => ready && showUpdate(true))
$('update-install').addEventListener('click', async () => {
  const button = $('update-install')
  button.disabled = true
  button.textContent = 'Wird geladen …'
  error('')
  try {
    await invoke('install_update')
    showUpdate(false)
  } catch (e) {
    error(String(e))
  }
  button.disabled = false
  button.textContent = 'Aktualisieren'
})

let initializing = null
let initialized = false
function initialize() {
  if (initializing) return initializing
  initializing = (async () => {
    if (!(await invoke('main_requested'))) return
    const status = await invoke('permission_status')
    const before = rememberPermissions(status)
    $('perm-banner').hidden = status.screen
    if (!status.screen) {
      await invoke('request_permission', { kind: 'screen' })
      return
    }
    permissionsReady = true
    try {
      const hosted = await invoke('resume')
      const current = await invoke('permission_status')
      if (!current.screen || (current.accessibilityRequired && !current.accessibility)) {
        permissionsReady = false
        return
      }
      await restoreUi(hosted)
      if (hosted) invoke('toast', { text: 'Freigabe fortgesetzt.' })
      else if (before.screen === false || before.accessibility === false) toast('PeekaView ist freigeschaltet.')
    } catch (e) { error(String(e)) }
    initialized = true
    await invoke('main_ready')
  })().catch((e) => error(String(e))).finally(() => { initializing = null })
  return initializing
}
initialize()
