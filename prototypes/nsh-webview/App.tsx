import { platform, type WebViewRef, Clipboard, mount, signal, Text, WebView } from 'nsh'
import { AlertDialog } from 'nsh/base'
import {
  Application,
  currentWindow,
  FileDialog,
  focusedWindow,
  Menu,
  openPath,
  revealPath,
  Window,
  type FileFilter
} from 'nsh/desktop'
import { promptForUpdate } from 'nsh/updater'
import { spawn } from 'process'
import { runtime } from './runtime'

interface Session {
  origin: string
  token: string
}
interface Request {
  id: number
  method:
    | 'openFile'
    | 'openFolder'
    | 'saveFile'
    | 'confirm'
    | 'settings'
    | 'update'
    | 'copy'
    | 'openPath'
    | 'revealPath'
  options: {
    text: string
    path: string
    title?: string
    directory?: string
    filters?: FileFilter[]
    fileName?: string
    message: string
    detail: string
    buttons: string[]
    cancelId: number
    quiet: boolean
    locale?: string
  }
}

const views = new Map<string, { view: WebViewRef; forceReload: () => void }>()

function setMacMenu() {
  const separator = { type: 'separator' } as const
  const active = () => views.get(focusedWindow()?.id ?? '')
  Menu.setApplicationMenu([
    {
      label: 'AMDM',
      submenu: [
        { role: 'about' },
        separator,
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'showAll' },
        separator,
        { role: 'quit' }
      ]
    },
    {
      label: 'File',
      submenu: [
        {
          label: 'Close Tab',
          shortcut: 'mod+w',
          onSelect: () => {
            if (focusedWindow()?.id === 'main') active()?.view.postMessage('close:tab')
            else Menu.perform('close')
          }
        },
        { role: 'close', label: 'Close Window', shortcut: 'mod+shift+w' }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        separator,
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        // All editable surfaces in AMDM accept plain text.
        {
          label: 'Paste and Match Style',
          shortcut: 'mod+alt+shift+v',
          onSelect: () => Menu.perform('paste')
        },
        {
          label: 'Delete',
          onSelect: () => active()?.view.postMessage('edit:delete')
        },
        { role: 'selectAll' },
        separator,
        {
          label: 'Speech',
          submenu: [
            { label: 'Start Speaking', onSelect: () => active()?.view.postMessage('speech:start') },
            {
              label: 'Stop Speaking',
              onSelect: () => {
                for (const { view } of views.values()) view.postMessage('speech:stop')
              }
            }
          ]
        }
      ]
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Reload',
          shortcut: 'mod+r',
          onSelect: () => active()?.view.reload()
        },
        {
          label: 'Force Reload',
          shortcut: 'mod+shift+r',
          onSelect: () => active()?.forceReload()
        },
        separator,
        {
          label: 'Actual Size',
          shortcut: 'mod+0',
          onSelect: () => active()?.view.postMessage('zoom:reset')
        },
        {
          label: 'Zoom In',
          shortcut: 'mod+plus',
          onSelect: () => active()?.view.postMessage('zoom:in')
        },
        {
          label: 'Zoom Out',
          shortcut: 'mod+minus',
          onSelect: () => active()?.view.postMessage('zoom:out')
        },
        separator,
        { role: 'toggleFullScreen', label: 'Toggle Full Screen', shortcut: 'ctrl+cmd+f' }
      ]
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        separator,
        {
          label: 'Bring All to Front',
          onSelect: () => {
            const current = focusedWindow()
            for (const id of views.keys()) Window.get(id)?.focus()
            current?.focus()
          }
        }
      ]
    }
  ])
}

function Page(props: { session: Session; settings?: boolean; onClose?: () => void }) {
  const window = currentWindow()
  window.on('close', () => views.delete(window.id))
  const error = signal('')
  // A new incognito WebView gets its own website data store and HTTP cache.
  const generation = signal(0)
  function forceReload() {
    generation.update((value) => value + 1)
  }
  function titleBar({ data }: { data: string }) {
    if (data === 'close:window') {
      props.onClose?.()
      return
    }
    if (data.startsWith('edit ')) {
      const role = data.slice(5)
      if (
        window.state()?.focused &&
        (role === 'selectAll' ||
          role === 'cut' ||
          role === 'copy' ||
          role === 'paste' ||
          role === 'undo' ||
          role === 'redo')
      )
        Menu.perform(role)
      return
    }
    const mode = window.state()?.mode
    if (mode === 'fullScreen') return
    if (data === 'zoom' && !props.settings) {
      window.setMode(mode === 'maximized' ? 'normal' : 'maximized')
    }
    const match = /^move (-?\d+) (-?\d+)$/.exec(data)
    if (match && mode === 'normal')
      window.setBounds({
        origin: { x: Number(match[1]), y: Number(match[2]) }
      })
  }
  function renderPage() {
    return error() ? (
      <Text>{error()}</Text>
    ) : (
      <WebView
        class="flex-1"
        incognito
        allowOrigin={props.session.origin}
        ref={(view) => {
          views.set(window.id, { view, forceReload })
          view.load({
            src: props.session.origin + (props.settings ? '/#settings' : '/'),
            headers: { Authorization: 'Bearer ' + props.session.token }
          })
        }}
        onMessage={titleBar}
        onError={(e) => error.set(e.message)}
      />
    )
  }
  if (platform.os !== 'macos') return renderPage()
  return () => {
    generation()
    return renderPage()
  }
}

function App() {
  const ready = signal<Session>()
  const failure = signal('')
  Application.setQuitMode('explicit')
  if (platform.os === 'macos') setMacMenu()
  const server = spawn(runtime.node, [runtime.server], {
    lines: true,
    stdin: 'pipe'
  })
  let quitting = false
  let exited = false
  function quit() {
    if (exited) return Application.quit()
    if (quitting) return
    quitting = true
    server.write(
      JSON.stringify({ method: 'quit', placement: Window.get('main')?.state()?.placement }) + '\n'
    )
  }
  async function finish(
    confirm: boolean,
    prompt: { message: string; detail: string; buttons: string[] }
  ) {
    if (confirm) {
      const { action } = await AlertDialog.show({
        title: prompt.message,
        description: prompt.detail,
        actions: [
          { id: 'cancel', label: prompt.buttons[0], role: 'cancel' },
          { id: 'close', label: prompt.buttons[1], role: 'destructive' }
        ]
      })
      if (action !== 'close') {
        quitting = false
        Application.cancelQuitRequest()
        return
      }
    }
    server.end()
    setTimeout(() => Application.quit(), 10000)
  }
  async function handle({ method, options }: Request) {
    switch (method) {
      case 'settings':
        Window.open(() => <Page session={ready()!} settings />, {
          id: 'settings',
          title: 'Settings',
          defaultSize: { width: 900, height: 620 },
          minSize: { width: 720, height: 500 },
          maximizable: false,
          titleBar: { style: 'hidden', controlsOffset: { x: 13, y: 13 } }
        }).focus()
        return
      case 'copy':
        if ((await Clipboard.writeText(options.text)) === 'failed')
          throw new Error('Clipboard write failed')
        return
      case 'openPath':
        return openPath(options.path)
      case 'revealPath':
        return revealPath(options.path)
      case 'openFile':
        return FileDialog.openFile(options)
      case 'openFolder':
        return FileDialog.openFolder(options)
      case 'saveFile':
        return FileDialog.saveFile(options)
      case 'confirm': {
        const { action } = await AlertDialog.show({
          title: options.message,
          description: options.detail,
          actions: options.buttons.map((label, i) => ({
            id: String(i),
            label,
            role: i === options.cancelId ? 'cancel' : 'destructive'
          }))
        })
        return action == null ? options.cancelId : Number(action)
      }
      case 'update':
        await promptForUpdate({ quiet: options.quiet, locale: options.locale })
        return true
    }
  }
  server.on('stdout', (line) => {
    const message = JSON.parse(line)
    if (message.method === 'ready') {
      if (message.placement) Window.get('main')?.setPlacement(message.placement)
      ready.set(message)
    } else if (message.method === 'quit') void finish(message.confirm, message.prompt)
    else
      void handle(message).then(
        (result) => server.write(JSON.stringify({ id: message.id, result }) + '\n'),
        (error) => server.write(JSON.stringify({ id: message.id, error: String(error) }) + '\n')
      )
  })
  server.on('stderr', (line) => console.error(line))
  server.on('exit', () => {
    exited = true
    if (quitting) Application.quit()
    else failure.set('Local server stopped.')
  })
  Application.on('quitRequest', quit)
  return (
    <Window
      id="main"
      title="AMDM"
      defaultSize={{ width: 1440, height: 920 }}
      minSize={{ width: 980, height: 620 }}
      restoreBounds
      titleBar={{ style: 'hidden', controlsOffset: { x: 13, y: 8 } }}
      closeOnPress={false}
      onClosePress={quit}
    >
      {failure() ? (
        <Text>{failure()}</Text>
      ) : ready() ? (
        <Page session={ready()!} onClose={quit} />
      ) : (
        <Text>Starting AMDM…</Text>
      )}
    </Window>
  )
}
mount(App)
