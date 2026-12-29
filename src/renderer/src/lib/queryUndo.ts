import {
  historyField,
  isolateHistory,
  redo,
  redoDepth,
  undo,
  undoDepth
} from '@codemirror/commands'
import {
  Annotation,
  Compartment,
  EditorSelection,
  EditorState,
  Transaction,
  type Text
} from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { ExternalChange } from '@uiw/react-codemirror'

interface EditorSnapshot {
  doc: Text
  selection: EditorSelection
  history: unknown
}

/** Keep only immutable editor data. The view and its listeners die on tab switch. */
export interface QueryEditorMemory {
  saved?: EditorSnapshot
  runs: readonly string[]
  next: number
  forward: (EditorSnapshot & { next: number })[]
}

export function editorSnapshot(state: EditorState): EditorSnapshot {
  return { doc: state.doc, selection: state.selection, history: state.field(historyField) }
}

const historySlot = new Compartment()
const emptyHistory = EditorState.create({ extensions: historyField }).field(historyField)
export const queryReplaced = Annotation.define<boolean>()

function replacesQuery(tr: Transaction): boolean {
  if (
    !tr.docChanged ||
    !tr.startState.doc.length ||
    tr.isUserEvent('undo') ||
    tr.isUserEvent('redo')
  )
    return false
  let whole = false
  tr.changes.iterChangedRanges((from, to) => {
    whole = from === 0 && to === tr.startState.doc.length
  })
  return whole && !tr.startState.doc.eq(tr.newDoc)
}

export function queryHistoryExtension(saved?: EditorSnapshot) {
  return [
    historySlot.of(saved ? historyField.init(() => saved.history) : []),
    EditorState.transactionExtender.of((tr) => {
      // The first catalog or saved-query fill is the editor's starting document.
      if (tr.annotation(ExternalChange) && !tr.startState.doc.length && !undoDepth(tr.startState)) {
        return { annotations: Transaction.addToHistory.of(false) }
      }
      if (!replacesQuery(tr)) return null
      const boundary = tr.isUserEvent('input.type') ? 'before' : 'full'
      return { annotations: [isolateHistory.of(boundary), queryReplaced.of(true)] }
    })
  ]
}

/** Undo edits first, then walk older executions without recording them as new edits. */
export function queryUndo(memory: QueryEditorMemory) {
  function nextRun(state: EditorState): number {
    const index = memory.next
    return memory.runs[index] === state.doc.toString() ? index + 1 : index
  }

  return {
    setRuns(runs: readonly string[]) {
      if (memory.runs === runs) return
      memory.runs = runs
      memory.next = 0
      memory.forward = []
    },
    canUndo: (state: EditorState) => undoDepth(state) > 0 || nextRun(state) < memory.runs.length,
    canRedo: (state: EditorState) => redoDepth(state) > 0 || memory.forward.length > 0,
    undo(view: EditorView): boolean {
      const { state } = view
      const index = nextRun(state)
      if (undo(view)) {
        // Do not bring a newer execution back after undoing past it.
        memory.next = index
        return true
      }
      if (index >= memory.runs.length) return false
      memory.forward.push({ ...editorSnapshot(state), next: memory.next })
      memory.next = index + 1
      view.dispatch({
        changes: { from: 0, to: state.doc.length, insert: memory.runs[index] },
        selection: EditorSelection.cursor(0),
        // Redo belongs to the saved draft, never to the older query.
        effects: historySlot.reconfigure(historyField.init(() => emptyHistory)),
        annotations: Transaction.addToHistory.of(false),
        scrollIntoView: true,
        userEvent: 'undo.query'
      })
      return true
    },
    redo(view: EditorView): boolean {
      const saved = memory.forward.pop()
      if (!saved) return redo(view)
      memory.next = saved.next
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: saved.doc },
        selection: saved.selection,
        annotations: Transaction.addToHistory.of(false),
        scrollIntoView: true,
        userEvent: 'redo.query'
      })
      // Native redo positions refer to the restored document.
      view.dispatch({ effects: historySlot.reconfigure(historyField.init(() => saved.history)) })
      return true
    }
  }
}
