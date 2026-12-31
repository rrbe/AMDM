import { createDesktopApi } from '../../src/preload/desktopApi'
import { IPC } from '../../src/shared/ipc'
const previewChannel = IPC.editorPalettePreview
const page = crypto.randomUUID()
const listeners = new EventTarget()
const events = new EventSource('/events/' + page)
const ready = new Promise((resolve, reject) => {
  events.onopen = resolve
  events.onerror = () => {
    events.close()
    reject(new Error('Desktop session disconnected'))
  }
})
events.onmessage = ({ data }) => {
  const [channel, value] = JSON.parse(data)
  if (channel === 'settings:sync' || channel === previewChannel) {
    const bc = new BroadcastChannel(channel === 'settings:sync' ? 'amdm-settings' : channel)
    bc.postMessage(value)
    bc.close()
  } else listeners.dispatchEvent(new CustomEvent(channel, { detail: value }))
}
window.addEventListener('pagehide', () => events.close(), { once: true })
async function invoke(channel, ...args) {
  await ready
  const save = channel === IPC.queriesSave
  // Keep the query out of the JSON envelope and reuse it in the returned record.
  const { code, ...metadata } = save ? args[0] : {}
  const response = await fetch((save ? '/save/' : '/invoke/') + page, {
    method: 'POST',
    headers: { 'Content-Type': save ? 'application/octet-stream' : 'application/json' },
    body: save
      ? new Blob([JSON.stringify(metadata), '\n', code])
      : JSON.stringify([channel, ...args])
  })
  if (!response.ok) throw new Error('Desktop session disconnected')
  const { value, error } = await response.json()
  if (error) throw new Error(error)
  return save ? { ...value, code } : value
}
// Each private WebView has its own BroadcastChannel namespace.
if (location.hash === '#settings') {
  const previews = new BroadcastChannel(previewChannel)
  let pending = Promise.resolve()
  previews.onmessage = ({ data }) => {
    pending = pending.then(() => invoke(previewChannel, data)).catch(console.error)
  }
  window.addEventListener('pagehide', () => previews.close(), { once: true })
}
window.api = createDesktopApi({
  invoke,
  send: (...args) => {
    void invoke(...args).catch(console.error)
  },
  subscribe(channel, listener) {
    const notify = (event) => listener(event.detail)
    listeners.addEventListener(channel, notify)
    return () => listeners.removeEventListener(channel, notify)
  }
})

if (window.nsh) window.api.app.closeWindow = () => window.nsh.postMessage('close:window')

// The native host handles window movement and zoom.
function dragRegion(target) {
  return (
    target.closest('.app-drag') &&
    !target.closest('button,input,select,textarea,a,.qtab,[role=button]')
  )
}
document.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || !dragRegion(event.target)) return
  const { target, clientX, clientY } = event
  const move = (e) =>
    window.nsh.postMessage(
      'move ' + Math.round(e.screenX - clientX) + ' ' + Math.round(e.screenY - clientY)
    )
  target.setPointerCapture(event.pointerId)
  target.addEventListener('pointermove', move)
  target.addEventListener(
    'lostpointercapture',
    () => target.removeEventListener('pointermove', move),
    { once: true }
  )
})
document.addEventListener('dblclick', (e) => {
  if (dragRegion(e.target)) window.nsh.postMessage('zoom')
})

// WKWebView can receive the keystroke without AppKit running its menu action.
// Let editor keymaps and structured result copying handle their own shortcuts.
if (window.nsh && navigator.platform.includes('Mac')) {
  window.api.app.onCloseTab = (listener) => {
    listeners.addEventListener('close:tab', listener)
    return () => listeners.removeEventListener('close:tab', listener)
  }
  window.api.app.paste = () => window.nsh.postMessage('edit paste')
  const scales = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5]
  let scale = scales.indexOf(1)
  let pendingSpeech
  function stopSpeaking() {
    pendingSpeech?.abort()
    speechSynthesis.cancel()
  }
  function speakSelection() {
    const target = document.activeElement
    if (target instanceof HTMLInputElement && target.type === 'password') return
    const text =
      target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
        ? target.value.slice(target.selectionStart, target.selectionEnd)
        : getSelection().toString()
    if (!text) return
    stopSpeaking()
    const speak = () => {
      // Keep selected database contents on this device.
      const voices = speechSynthesis.getVoices().filter((voice) => voice.localService)
      const voice =
        voices.find((v) => v.default) ??
        voices.find((v) => v.lang === navigator.language) ??
        voices[0]
      if (!voice) return
      const utterance = new SpeechSynthesisUtterance(text)
      utterance.voice = voice
      speechSynthesis.speak(utterance)
    }
    // WebKit loads the voice list asynchronously on the first request.
    if (speechSynthesis.getVoices().length) return speak()
    pendingSpeech = new AbortController()
    speechSynthesis.addEventListener('voiceschanged', speak, {
      once: true,
      signal: AbortSignal.any([pendingSpeech.signal, AbortSignal.timeout(3000)])
    })
  }
  window.addEventListener('message', ({ data, source }) => {
    if (source) return
    if (data === 'close:tab') {
      listeners.dispatchEvent(new Event('close:tab'))
      return
    }
    if (data === 'speech:stop') return stopSpeaking()
    if (data === 'speech:start') return speakSelection()
    if (data === 'edit:delete') {
      const target = document.activeElement
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable
      )
        document.execCommand('delete')
      return
    }
    if (data === 'zoom:reset') scale = scales.indexOf(1)
    else if (data === 'zoom:in') scale = Math.min(scale + 1, scales.length - 1)
    else if (data === 'zoom:out') scale = Math.max(scale - 1, 0)
    else return
    document.documentElement.style.zoom = String(scales[scale])
  })
  const commands = new Map([
    ['a', 'selectAll'],
    ['c', 'copy'],
    ['x', 'cut'],
    ['v', 'paste'],
    ['z', 'undo']
  ])
  const menuCommands = new Map([
    ['q', 'menu:quit'],
    ['r', 'menu:reload'],
    ['shift+r', 'menu:forceReload'],
    ['shift+w', 'menu:close'],
    ['0', 'zoom:reset'],
    ['=', 'zoom:in'],
    ['shift++', 'zoom:in'],
    ['-', 'zoom:out']
  ])
  // Native edit commands run after the renderer has handled the shortcut.
  // oxlint-disable-next-line desktop/no-global-keydown
  window.addEventListener('keydown', (event) => {
    if (
      !event.isTrusted ||
      event.defaultPrevented ||
      event.isComposing ||
      !event.metaKey ||
      event.ctrlKey ||
      event.altKey
    )
      return
    const key = event.key.toLowerCase()
    const command = menuCommands.get(event.shiftKey ? 'shift+' + key : key)
    if (command) {
      event.preventDefault()
      if (!event.repeat || command.startsWith('zoom:')) window.nsh.postMessage(command)
      return
    }
    const role = event.shiftKey ? key === 'z' && 'redo' : commands.get(key)
    if (
      !role ||
      !(
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement ||
        event.target.isContentEditable ||
        (role === 'copy' && !getSelection().isCollapsed)
      )
    )
      return
    event.preventDefault()
    window.nsh.postMessage('edit ' + role)
  })
}
