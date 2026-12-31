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
import { checkForUpdate, downloadUpdate, installAndRestart, installOnQuit } from 'nsh/updater'
import { spawn } from 'process'
import { strings } from './strings'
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
    | 'downloadUpdate'
    | 'cancelUpdate'
    | 'restartUpdate'
    | 'installOnQuit'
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
    update?: boolean
    locale?: string
  }
}

const views = new Map<string, { view: WebViewRef; forceReload: () => void }>()

function setMacMenu(text: typeof strings.en) {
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
      label: text.file,
      submenu: [
        {
          label: text.closeTab,
          shortcut: 'mod+w',
          onSelect: () => {
            if (focusedWindow()?.id === 'main') active()?.view.postMessage('close:tab')
            else Menu.perform('close')
          }
        },
        { role: 'close', label: text.closeWindow, shortcut: 'mod+shift+w' }
      ]
    },
    {
      label: text.edit,
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        separator,
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        // All editable surfaces in AMDM accept plain text.
        {
          label: text.pasteStyle,
          shortcut: 'mod+alt+shift+v',
          onSelect: () => Menu.perform('paste')
        },
        {
          label: text.delete,
          onSelect: () => active()?.view.postMessage('edit:delete')
        },
        { role: 'selectAll' },
        separator,
        {
          label: text.speech,
          submenu: [
            {
              label: text.startSpeaking,
              onSelect: () => active()?.view.postMessage('speech:start')
            },
            {
              label: text.stopSpeaking,
              onSelect: () => {
                for (const { view } of views.values()) view.postMessage('speech:stop')
              }
            }
          ]
        }
      ]
    },
    {
      label: text.view,
      submenu: [
        {
          label: text.reload,
          shortcut: 'mod+r',
          onSelect: () => active()?.view.reload()
        },
        {
          label: text.forceReload,
          shortcut: 'mod+shift+r',
          onSelect: () => active()?.forceReload()
        },
        separator,
        {
          label: text.actualSize,
          shortcut: 'mod+0',
          onSelect: () => active()?.view.postMessage('zoom:reset')
        },
        {
          label: text.zoomIn,
          shortcut: 'mod+plus',
          onSelect: () => active()?.view.postMessage('zoom:in')
        },
        {
          label: text.zoomOut,
          shortcut: 'mod+minus',
          onSelect: () => active()?.view.postMessage('zoom:out')
        },
        separator,
        { role: 'toggleFullScreen', label: text.fullScreen, shortcut: 'ctrl+cmd+f' }
      ]
    },
    {
      label: text.window,
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        separator,
        {
          label: text.bringAll,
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
    if (data.startsWith('menu:') || data.startsWith('zoom:')) {
      if (!window.state()?.focused) return
      const active = views.get(window.id)
      if (data === 'menu:quit') Menu.perform('quit')
      else if (data === 'menu:close') Menu.perform('close')
      else if (data === 'menu:reload') active?.view.reload()
      else if (data === 'menu:forceReload') active?.forceReload()
      else if (data === 'zoom:in' || data === 'zoom:out' || data === 'zoom:reset')
        active?.view.postMessage(data)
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
  let text = strings.en
  function setLanguage(locale: keyof typeof strings) {
    text = strings[locale]
    if (platform.os === 'macos') setMacMenu(text)
  }
  const server = spawn(runtime.node, [runtime.server], {
    lines: true,
    stdin: 'pipe'
  })
  let restart = false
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
        restart = false
        quitting = false
        Application.cancelQuitRequest()
        return
      }
    }
    server.end()
    setTimeout(() => {
      if (!exited) Application.quit()
    }, 10000)
  }
  let transfer: AbortController | undefined
  async function handle({ id, method, options }: Request) {
    switch (method) {
      case 'settings':
        Window.open(() => <Page session={ready()!} settings />, {
          id: 'settings',
          title: text.settings,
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
            role: i === options.cancelId ? 'cancel' : options.update ? 'default' : 'destructive'
          }))
        })
        return action == null ? options.cancelId : Number(action)
      }
      case 'update':
        return checkForUpdate({ locale: options.locale })
      case 'downloadUpdate': {
        const controller = new AbortController()
        transfer = controller
        try {
          await downloadUpdate(
            (progress) => {
              server.write(JSON.stringify({ id, progress }) + '\n')
            },
            { signal: controller.signal }
          )
          return true
        } catch (error) {
          if (controller.signal.aborted) return false
          throw error
        } finally {
          transfer = undefined
        }
      }
      case 'cancelUpdate':
        transfer?.abort()
        return true
      case 'installOnQuit':
        return installOnQuit()
      case 'restartUpdate':
        restart = true
        quit()
        return true
    }
  }
  server.on('stdout', (line) => {
    const message = JSON.parse(line)
    if (message.method === 'ready') {
      setLanguage(message.locale)
      if (message.placement) Window.get('main')?.setPlacement(message.placement)
      ready.set(message)
    } else if (message.method === 'language') setLanguage(message.locale)
    else if (message.method === 'quit') void finish(message.confirm, message.prompt)
    else
      void handle(message).then(
        (result) => server.write(JSON.stringify({ id: message.id, result }) + '\n'),
        (error) => server.write(JSON.stringify({ id: message.id, error: String(error) }) + '\n')
      )
  })
  server.on('stderr', (line) => console.error(line))
  server.on('exit', () => {
    exited = true
    if (restart)
      void installAndRestart().catch((error) => {
        console.error(error)
        failure.set(text.updateFailed)
      })
    else if (quitting) Application.quit()
    else failure.set(text.stopped)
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
        <Text>{text.starting}</Text>
      )}
    </Window>
  )
}
mount(App)
