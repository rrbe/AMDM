import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import CodeMirror from '@uiw/react-codemirror'
import { useTranslation } from 'react-i18next'
import { javascript } from '@codemirror/lang-javascript'
import {
  acceptCompletion,
  autocompletion,
  completionStatus,
  nextSnippetField,
  prevSnippetField
} from '@codemirror/autocomplete'
import { EditorView, keymap } from '@codemirror/view'
import { Prec, EditorState, EditorSelection } from '@codemirror/state'
import {
  indentLess,
  insertTab,
  isolateHistory,
  selectAll,
  toggleComment,
  undoDepth
} from '@codemirror/commands'
import { openSearchPanel, search } from '@codemirror/search'
import { openLintPanel } from '@codemirror/lint'
import { indentUnit, getIndentUnit } from '@codemirror/language'
import { shellCompletionSource } from '@renderer/lib/shellCompletion'
import { tsAutocomplete } from '@renderer/lib/tsAutocomplete/tsAutocompleteClient'
import { ghostText, acceptGhost } from '@renderer/lib/ghostText'
import { shellSemanticHighlight } from '@renderer/lib/shellSemanticHighlight'
import { shellDiagnostics } from '@renderer/lib/shellDiagnostics'
import { getActiveTab, useAppStore } from '@renderer/store/useAppStore'
import {
  editorSnapshot,
  queryHistoryExtension,
  queryReplaced,
  queryUndo
} from '@renderer/lib/queryUndo'
import { ActionToast } from '@renderer/components/common/ActionToast'
import { pineLight, pineDark } from '@renderer/lib/pineEditorTheme'
import { useIsDark } from '@renderer/lib/useIsDark'
import { selectionCode } from '@renderer/lib/shellSelection'
import { queryRunGutter, updateQueryRunBusy } from '@renderer/lib/queryRunGutter'
import { shellStatementAt } from '@renderer/lib/shellStatement'
import { ContextMenu, type ContextMenuEntry } from '@renderer/components/ContextMenu'
import { isMacPlatform } from '@renderer/lib/keyboardShortcuts'

/**
 * ShellWorkspace lazy-loads this module with all CodeMirror dependencies.
 *
 * Shortcuts live INSIDE CodeMirror as a high-precedence keymap (not on a React
 * wrapper). A wrapper keydown fires in the bubble phase, after CodeMirror has
 * already handled the key natively — too late to suppress its defaults. The old
 * approach let Cmd+Enter both run AND insert a blank line (CodeMirror's
 * defaultKeymap binds Mod-Enter → insertBlankLine, and Mod = Cmd on macOS).
 * Binding at Prec.highest and returning true shadows that default and natively
 * preventDefaults, while every other default binding (Cmd/Opt+Arrow navigation,
 * word/line motion, etc.) stays intact.
 */
// The React wrapper reconfigures CodeMirror whenever this object identity
// changes. Keep it stable so a store update does not discard active snippets.
const BASIC_SETUP = {
  lineNumbers: true,
  highlightActiveLine: true,
  highlightSelectionMatches: false,
  foldGutter: false,
  autocompletion: false
} as const

const FONT_MIN = 10
const FONT_MAX = 24
const FONT_DEFAULT = 13

// Editor font-size mutators. Kept at module scope and reading fresh store state
// via getState() so the CodeMirror keymap can call them without capturing stale
// closures; each persists to AppSettings.
function adjustFontSize(delta: number): void {
  const store = useAppStore.getState()
  const next = Math.min(FONT_MAX, Math.max(FONT_MIN, store.settings.editorFontSize + delta))
  if (next !== store.settings.editorFontSize) void store.updateSettings({ editorFontSize: next })
}
function resetFontSize(): void {
  void useAppStore.getState().updateSettings({ editorFontSize: FONT_DEFAULT })
}

/**
 * Enter that preserves the current line's indentation (the JS language indenter
 * resets a continued method chain like `.sort(…)` to column 0, losing the
 * manual indent). Defers to the autocomplete dropdown when it's open (Enter
 * accepts the suggestion there). Adds one level after an opener `{[(`, and drops
 * a matching closer to its own line so `{|}` → indented body + closer below.
 */
function enterKeepIndent(view: EditorView): boolean {
  if (completionStatus(view.state) === 'active') return false // let the dropdown accept
  const { state } = view
  const indentStr = ' '.repeat(getIndentUnit(state))
  const spec = state.changeByRange((range) => {
    // Use the replacement boundaries (from/to), not `range.head`, so this is
    // correct for both an empty cursor and a non-empty selection being replaced.
    const line = state.doc.lineAt(range.from)
    const curIndent = /^[ \t]*/.exec(line.text)?.[0] ?? ''
    const before = range.from > line.from ? state.sliceDoc(range.from - 1, range.from) : ''
    const after = state.sliceDoc(range.to, range.to + 1)
    const opens = /[{[(]/.test(before)
    let insert = state.lineBreak + curIndent + (opens ? indentStr : '')
    const anchor = range.from + insert.length
    if (opens && /[}\])]/.test(after)) insert += state.lineBreak + curIndent
    return {
      changes: { from: range.from, to: range.to, insert },
      range: EditorSelection.cursor(anchor)
    }
  })
  view.dispatch({ ...spec, scrollIntoView: true, userEvent: 'input' })
  return true
}

interface ShellEditorProps {
  value: string
  onChange: (value: string) => void
  onRun: (code?: string) => void
  /** Run just the current statement / selection (right-click menu, F6). */
  onRunStatement: (code: string) => void
  onSave: () => void
  onExplain: () => void
  /** Pretty-print the editor (Cmd/Ctrl+Shift+F) — independent of `busy`. */
  onFormat: () => void
  /** Cancel the in-flight run (the "停止执行" menu item / toolbar Stop). */
  onStop: () => void
  /** True while a query is running — enables Stop, disables the run actions. */
  running: boolean
  /** When true, run/explain keys are swallowed without acting. */
  busy: boolean
  /** Save is local and remains available while disconnected. */
  saveBusy: boolean
}

export interface ShellEditorHandle {
  /** Read the live CodeMirror selection when an external toolbar action runs. */
  getSelectedCode(): string | undefined
}

export const ShellEditor = forwardRef<ShellEditorHandle, ShellEditorProps>(function ShellEditor(
  {
    value,
    onChange,
    onRun,
    onRunStatement,
    onSave,
    onExplain,
    onFormat,
    onStop,
    running,
    busy,
    saveBusy
  },
  ref
): React.JSX.Element {
  const { t, i18n } = useTranslation()
  // Follow the app's Pine light/dark preference so the editor reads as part of
  // the same surface (custom Pine themes, not CodeMirror's generic defaults).
  const isDark = useIsDark()

  // Editor preferences persisted to AppSettings. Font size also supports ⌘+,
  // ⌘−, and ⌘0. These feed the extensions memo below, so a change reconfigures
  // CodeMirror — infrequent enough that the rebuild cost is irrelevant.
  const fontSize = useAppStore((s) => s.settings.editorFontSize)
  const wordWrap = useAppStore((s) => s.settings.editorWordWrap)
  const tabSize = useAppStore((s) => s.settings.editorTabSize)
  const undoToastSeconds = useAppStore((s) => s.settings.undoToastSeconds)
  const memory = useAppStore((s) => getActiveTab(s).editorMemory)
  const runs = useAppStore((s) => getActiveTab(s).executedQueries)
  const history = useMemo(() => queryUndo(memory), [memory])
  const [initial] = useState(() => {
    const saved = memory.saved?.doc.toString() === value ? memory.saved : undefined
    return { selection: saved?.selection, history: queryHistoryExtension(saved) }
  })
  const [prompt, setPrompt] = useState<{
    id: number
    kind: 'queryCleared' | 'queryReplaced' | 'queryRestored'
  } | null>(null)
  const promptId = useRef(0)

  useLayoutEffect(() => {
    history.setRuns(runs)
    setPrompt((current) => (current?.kind === 'queryRestored' ? null : current))
  }, [history, runs])

  // The live EditorView, captured on mount. The right-click menu needs it to
  // drive native commands (undo/redo/select-all, search) and to
  // read the selection / locate the current statement for "Run Current Statement".
  const viewRef = useRef<EditorView | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; editorState: EditorState } | null>(null)

  useLayoutEffect(
    () => () => {
      if (viewRef.current) memory.saved = editorSnapshot(viewRef.current.state)
    },
    [memory]
  )

  useImperativeHandle(
    ref,
    () => ({ getSelectedCode: () => selectionCode(viewRef.current?.state) }),
    []
  )

  // Hold the latest callbacks in a ref so the keymap extension can stay a stable
  // reference — recreating `extensions` would reconfigure CodeMirror on every
  // keystroke. The bindings read fresh props through this ref.
  const handlers = useRef({
    onRun,
    onRunStatement,
    onSave,
    onExplain,
    onFormat,
    onStop,
    running,
    busy,
    saveBusy
  })
  handlers.current = {
    onRun,
    onRunStatement,
    onSave,
    onExplain,
    onFormat,
    onStop,
    running,
    busy,
    saveBusy
  }

  const runStatementLabel = t('shell.menu.runStatement')

  const extensions = useMemo(
    () => [
      initial.history,
      EditorView.updateListener.of((update) => {
        const tr = update.transactions.find((tr) => tr.docChanged)
        if (!tr) return
        if (memory.forward.length && !tr.isUserEvent('undo') && !tr.isUserEvent('redo'))
          memory.forward = []
        if (tr.isUserEvent('undo.query')) {
          setPrompt({ id: ++promptId.current, kind: 'queryRestored' })
        } else if (tr.annotation(queryReplaced)) {
          setPrompt({
            id: ++promptId.current,
            kind: tr.newDoc.length ? 'queryReplaced' : 'queryCleared'
          })
        } else if (
          !tr.isUserEvent('input.type') ||
          undoDepth(tr.startState) !== undoDepth(tr.state)
        ) {
          // Keep the prompt while typing continues the same replacement.
          setPrompt(null)
        }
      }),
      Prec.highest(
        EditorView.domEventHandlers({
          beforeinput(event, view) {
            if (event.inputType === 'historyUndo') return history.undo(view)
            if (event.inputType === 'historyRedo') return history.redo(view)
            return false
          }
        })
      ),
      javascript({ typescript: false }),
      shellSemanticHighlight,
      shellDiagnostics((name, database) =>
        t('shell.diagnostics.unknownCollection', { name, database })
      ),
      queryRunGutter({
        label: runStatementLabel,
        onRun: (code) => {
          if (!handlers.current.busy) handlers.current.onRunStatement(code)
        }
      }),
      autocompletion({ override: [shellCompletionSource] }),
      // Inline ghost-text value hints (e.g. `-1` after `sort({ _id: `). Mutually
      // exclusive with the dropdown above; accepted via the Tab binding below.
      ghostText(),
      // The CodeMirror content DOM is contenteditable, so macOS attaches its
      // native autocorrect/spellcheck to it — typing then pressing Tab pops the
      // phonetic suggestion box over the code. Code isn't prose; turn all of it
      // off at the element level.
      EditorView.contentAttributes.of({
        autocorrect: 'off',
        autocapitalize: 'off',
        spellcheck: 'false'
      }),
      // Provides the Find/Replace panel that ⌘F and the menu's openSearchPanel open.
      search({ top: true }),
      EditorState.phrases.of({
        Find: t('shell.search.find'),
        Replace: t('shell.search.replace'),
        next: t('shell.search.next'),
        previous: t('shell.search.previous'),
        all: t('shell.search.all'),
        'match case': t('shell.search.matchCase'),
        regexp: t('shell.search.regexp'),
        'by word': t('shell.search.wholeWord'),
        replace: t('shell.search.replaceAction'),
        'replace all': t('shell.search.replaceAll'),
        close: t('shell.search.close'),
        Diagnostics: t('shell.diagnostics.title'),
        'No diagnostics': t('shell.diagnostics.empty')
      }),
      // Editor preferences applied as extensions: font size cascades from the
      // editor root; tab width drives both the visual tab + the spaces Tab inserts.
      EditorView.theme({ '&': { fontSize: `${fontSize}px` } }),
      EditorState.tabSize.of(tabSize),
      indentUnit.of(' '.repeat(tabSize)),
      ...(wordWrap ? [EditorView.lineWrapping] : []),
      Prec.highest(
        keymap.of([
          { key: 'Mod-z', run: history.undo, preventDefault: true },
          { key: 'Mod-y', mac: 'Mod-Shift-z', run: history.redo, preventDefault: true },
          { linux: 'Ctrl-Shift-z', run: history.redo, preventDefault: true },
          // ⌘+ / ⌘− / ⌘0 resize the editor font (preventDefault stops the WebView's
          // window-zoom from also firing). Available even while a query runs.
          { key: 'Mod-=', preventDefault: true, run: () => bumpFont(1) },
          { key: 'Mod-+', preventDefault: true, run: () => bumpFont(1) },
          { key: 'Mod--', preventDefault: true, run: () => bumpFont(-1) },
          { key: 'Mod-0', preventDefault: true, run: () => bumpFont(0) },
          // Cmd+Enter and Ctrl+Enter both run. Returning true consumes the key
          // (no blank line); plain Enter is handled by the `Enter` binding below
          // (enterKeepIndent), not inserted here.
          { key: 'Mod-Enter', run: () => runIfReady() },
          { key: 'Ctrl-Enter', run: () => runIfReady() },
          // F6 runs only the statement under the cursor (or the selection),
          // matching NoSQLBooster's "Run Current Statement".
          { key: 'F6', run: () => runStatementIfReady() },
          // Cmd/Ctrl+S saves; preventDefault stops the browser "save page" dialog.
          { key: 'Mod-s', preventDefault: true, run: () => saveIfReady() },
          // Cmd/Ctrl+Shift+E runs explain().
          { key: 'Mod-Shift-e', preventDefault: true, run: () => explainIfReady() },
          // Cmd/Ctrl+Shift+F formats the script.
          { key: 'Mod-Shift-f', preventDefault: true, run: () => formatNow() },
          // Cmd/Ctrl+/ toggles line comments (also bound in defaultKeymap; pinned
          // here so it works regardless of basicSetup defaults).
          { key: 'Mod-/', run: (view) => toggleComment(view) },
          // Enter: keep the current line's indentation (continued method chains
          // otherwise snap to column 0). Yields to the dropdown's Enter-accept.
          { key: 'Enter', run: enterKeepIndent },
          // Tab: accept the open completion, else accept the inline ghost text,
          // else jump to the next snippet field (limit(10) / sort({ field: -1 })),
          // else insert one indent unit. Shift+Tab steps back a field, else dedents.
          {
            key: 'Tab',
            run: (view) =>
              acceptCompletion(view) ||
              acceptGhost(view) ||
              nextSnippetField(view) ||
              insertTab(view),
            shift: (view) => prevSnippetField(view) || indentLess(view)
          }
        ])
      )
    ],
    // Rebuild only when an editor preference changes (not per keystroke — the
    // run/save/explain callbacks are read through `handlers` ref).
    [
      initial,
      memory,
      history,
      fontSize,
      wordWrap,
      tabSize,
      runStatementLabel,
      i18n.resolvedLanguage,
      t
    ]
  )

  useEffect(() => {
    const view = viewRef.current
    if (view) updateQueryRunBusy(view, busy)
  }, [busy])

  useEffect(() => {
    if (running) viewRef.current?.dispatch({ annotations: isolateHistory.of('full') })
  }, [running])

  return (
    <div
      className="editor-wrap"
      onFocus={() => {
        if (__WEB__) tsAutocomplete.warm()
      }}
      onContextMenu={(e) => {
        const editorState = viewRef.current?.state
        if (!editorState) return
        e.preventDefault()
        setMenu({ x: e.clientX, y: e.clientY, editorState })
      }}
    >
      <CodeMirror
        value={value}
        selection={initial.selection}
        height="100%"
        theme={isDark ? pineDark : pineLight}
        extensions={extensions}
        indentWithTab={false}
        onChange={onChange}
        onCreateEditor={(view) => {
          viewRef.current = view
          updateQueryRunBusy(view, handlers.current.busy)
          // Desktop prewarms locally; Web waits for editor focus before downloading the service.
          if (!__WEB__) tsAutocomplete.warm()
        }}
        basicSetup={BASIC_SETUP}
      />
      {prompt && (
        <ActionToast
          key={prompt.id}
          position="bottom-right"
          message={t(`shell.${prompt.kind}`)}
          actionLabel={t('shell.menu.undo')}
          durationMs={undoToastSeconds * 1000}
          onDismiss={() => setPrompt(null)}
          onAction={() => withView(prompt.kind === 'queryRestored' ? history.redo : history.undo)}
        />
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={buildMenu(menu.editorState)}
          onClose={() => {
            setMenu(null)
            requestAnimationFrame(() => {
              const active = document.activeElement
              if (active === document.body || active?.closest('.ctx-menu')) viewRef.current?.focus()
            })
          }}
          finalFocus={false}
        />
      )}
    </div>
  )

  // Defined after the return-bearing render but hoisted: these read the ref so
  // they always see the current props, and always return true to consume the key.
  function runIfReady(): boolean {
    if (!handlers.current.busy) handlers.current.onRun(selectionCode(viewRef.current?.state))
    return true
  }
  function runScriptIfReady(): boolean {
    if (!handlers.current.busy) handlers.current.onRun()
    return true
  }
  function runStatementIfReady(): boolean {
    const view = viewRef.current
    if (handlers.current.busy || !view) return true
    const code = statementCode(view)
    if (code) handlers.current.onRunStatement(code)
    return true
  }
  function saveIfReady(): boolean {
    if (!handlers.current.saveBusy) handlers.current.onSave()
    return true
  }
  function explainIfReady(): boolean {
    if (!handlers.current.busy) handlers.current.onExplain()
    return true
  }
  // Formatting is a pure editor op, so it stays available even while a query
  // runs (unlike run/save/explain); the store no-ops on empty input.
  function formatNow(): boolean {
    handlers.current.onFormat()
    return true
  }
  // Font size: delta > 0 grows, < 0 shrinks, 0 resets. Always consumes the key.
  function bumpFont(delta: number): boolean {
    if (delta === 0) resetFontSize()
    else adjustFontSize(delta)
    return true
  }

  // Run after the modal menu closes so its focus trap cannot take focus back
  // from the editor or the Search/Problems panel opened by the command.
  function withView(fn: (v: EditorView) => void): void {
    const v = viewRef.current
    if (!v) return
    requestAnimationFrame(() => {
      if (!v.dom.isConnected) return
      v.focus()
      fn(v)
    })
  }

  async function paste(editorState: EditorState): Promise<void> {
    const view = viewRef.current
    if (!view) return
    const nativePaste = window.api.app.paste
    if (nativePaste) {
      withView((current) => {
        if (current.state.doc !== editorState.doc) return
        current.dispatch({ selection: editorState.selection })
        nativePaste()
      })
      return
    }
    let text: string
    try {
      // oxlint-disable-next-line desktop/no-direct-clipboard
      text = await navigator.clipboard.readText()
    } catch {
      useAppStore.getState().notify({
        variant: 'error',
        title: t('notify.pasteFailed'),
        source: 'system',
        dedupeKey: 'clipboard:read'
      })
      return
    }
    if (!text || !view.dom.isConnected || view.state.doc !== editorState.doc) return
    // The context menu can collapse the live selection while reading the clipboard.
    // Dispatch an undoable edit using the selection captured when the menu opened.
    view.dispatch({
      ...editorState.replaceSelection(text),
      scrollIntoView: true,
      userEvent: 'input.paste'
    })
    view.focus()
  }

  function buildMenu(editorState: EditorState): ContextMenuEntry[] {
    const { busy: isBusy, saveBusy: isSaveBusy, running: isRunning } = handlers.current
    const view = viewRef.current
    const hasSel = view ? !view.state.selection.main.empty : false
    const hasText = !!view?.state.doc.length
    const isMac = isMacPlatform()
    const primary = isMac ? '⌘' : 'Ctrl+'
    const primaryShift = isMac ? '⌘⇧' : 'Ctrl+Shift+'
    return [
      {
        label: t('shell.menu.cut'),
        shortcut: `${primary}X`,
        disabled: !hasText,
        onClick: () => withView(() => document.execCommand('cut'))
      },
      {
        label: t('shell.menu.copy'),
        shortcut: `${primary}C`,
        disabled: !hasText,
        onClick: () => withView(() => document.execCommand('copy'))
      },
      {
        label: t('shell.menu.paste'),
        shortcut: `${primary}V`,
        onClick: () => void paste(editorState)
      },
      {
        label: t('shell.menu.selectAll'),
        shortcut: `${primary}A`,
        disabled: !hasText,
        onClick: () => withView((v) => selectAll(v))
      },
      'separator',
      {
        label: t('shell.menu.undo'),
        shortcut: `${primary}Z`,
        disabled: !view || !history.canUndo(view.state),
        onClick: () => withView(history.undo)
      },
      {
        label: t('shell.menu.redo'),
        shortcut: isMac ? '⌘⇧Z' : 'Ctrl+Y',
        disabled: !view || !history.canRedo(view.state),
        onClick: () => withView(history.redo)
      },
      'separator',
      {
        label: t('shell.menu.findReplace'),
        shortcut: `${primary}F`,
        onClick: () => withView((v) => openSearchPanel(v))
      },
      {
        label: t('shell.menu.format'),
        shortcut: `${primaryShift}F`,
        disabled: !value.trim(),
        onClick: () => formatNow()
      },
      {
        label: t('shell.menu.saveAs'),
        shortcut: `${primary}S`,
        disabled: isSaveBusy,
        onClick: () => saveIfReady()
      },
      'separator',
      {
        label: t('shell.menu.runScript'),
        shortcut: hasSel ? undefined : isMac ? '⌘↵' : 'Ctrl+Enter',
        disabled: isBusy,
        onClick: () => runScriptIfReady()
      },
      {
        label: hasSel ? t('shell.menu.runSelected') : t('shell.menu.runStatement'),
        shortcut: 'F6',
        disabled: isBusy || !view || !statementCode(view),
        onClick: () => runStatementIfReady()
      },
      {
        label: t('shell.menu.explain'),
        shortcut: `${primaryShift}E`,
        disabled: isBusy,
        onClick: () => explainIfReady()
      },
      // Enabled only mid-run; cancels the in-flight find/aggregate server-side.
      {
        label: t('shell.menu.stop'),
        disabled: !isRunning,
        onClick: () => handlers.current.onStop()
      },
      'separator',
      {
        label: t('shell.diagnostics.title'),
        shortcut: `${primaryShift}M`,
        onClick: () => withView((v) => openLintPanel(v))
      }
    ]
  }
})

/**
 * The text to run for "Run Current Statement": the selection if there is one,
 * otherwise the valid top-level statement under the cursor. Whitespace and
 * syntax-error recovery ranges intentionally yield no runnable statement.
 */
function statementCode(view: EditorView): string {
  const { state } = view
  const sel = state.selection.main
  if (!sel.empty) return state.sliceDoc(sel.from, sel.to).trim()
  return shellStatementAt(state)?.code ?? ''
}
