import { history, undoDepth } from '@codemirror/commands'
import { EditorState, Transaction, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { ExternalChange } from '@uiw/react-codemirror'
import { describe, expect, it } from 'vitest'
import {
  editorSnapshot,
  queryHistoryExtension,
  queryReplaced,
  queryUndo
} from '@renderer/lib/queryUndo'
import { createTab } from '@renderer/lib/tabs'

function editor(doc: string, saved?: ReturnType<typeof editorSnapshot>): EditorView {
  let state = EditorState.create({
    doc,
    selection: saved?.selection,
    extensions: [history(), queryHistoryExtension(saved)]
  })
  return {
    get state() {
      return state
    },
    dispatch(tr: Transaction | TransactionSpec) {
      state = tr instanceof Transaction ? tr.state : state.update(tr).state
    }
  } as EditorView
}

describe('query undo', () => {
  it('preserves native edits and redo when the editor is remounted', () => {
    const commands = queryUndo(createTab('tab').editorMemory)
    commands.setRuns(['run2', 'run1'])
    const view = editor('run2')
    view.dispatch({ changes: { from: 4, insert: ' + 1' }, selection: { anchor: 8 } })
    const saved = editorSnapshot(view.state)
    const mounted = editor(saved.doc.toString(), saved)
    expect(mounted.state.selection.main.head).toBe(8)
    expect(commands.undo(mounted)).toBe(true)
    expect(mounted.state.sliceDoc()).toBe('run2')
    expect(commands.undo(mounted)).toBe(true)
    expect(mounted.state.sliceDoc()).toBe('run1')
    expect(commands.canUndo(mounted.state)).toBe(false)
    expect(commands.undo(mounted)).toBe(false)
    expect(commands.redo(mounted)).toBe(true)
    expect(mounted.state.sliceDoc()).toBe('run2')
    expect(commands.redo(mounted)).toBe(true)
    expect(mounted.state.sliceDoc()).toBe('run2 + 1')
    expect(commands.canRedo(mounted.state)).toBe(false)
  })

  it('walks earlier executions from a draft and stops at the oldest one', () => {
    const commands = queryUndo(createTab('tab').editorMemory)
    commands.setRuns(['b', 'a'])
    const view = editor('draft')
    for (const expected of ['b', 'a']) {
      expect(commands.undo(view)).toBe(true)
      expect(view.state.sliceDoc()).toBe(expected)
    }
    expect(commands.canUndo(view.state)).toBe(false)
    for (const expected of ['b', 'draft']) {
      expect(commands.redo(view)).toBe(true)
      expect(view.state.sliceDoc()).toBe(expected)
    }
  })

  it('does not loop back to the latest run after native undo crosses earlier runs', () => {
    const commands = queryUndo(createTab('tab').editorMemory)
    commands.setRuns(['b', 'a'])
    const view = editor('')
    view.dispatch({ changes: { from: 0, insert: 'a' }, annotations: ExternalChange.of(true) })
    expect(undoDepth(view.state)).toBe(0)
    view.dispatch({ changes: { from: 0, to: 1, insert: 'b' }, userEvent: 'input.paste' })
    commands.undo(view)
    expect(view.state.sliceDoc()).toBe('a')
    expect(commands.canUndo(view.state)).toBe(false)
  })

  it('isolates full document overwrites from other typing and ignores partial edits and undo', () => {
    const view = editor('ab')
    const partial = view.state.update({
      changes: { from: 1, to: 2, insert: 'c' },
      userEvent: 'input.type'
    })
    expect(partial.annotation(queryReplaced)).toBeUndefined()
    view.dispatch(partial)
    const replace = view.state.update({
      changes: { from: 0, to: 2, insert: 'd' },
      userEvent: 'input.type'
    })
    expect(replace.annotation(queryReplaced)).toBe(true)
    view.dispatch(replace)
    expect(undoDepth(view.state)).toBe(2)
    expect(
      view.state
        .update({ changes: { from: 0, to: 1 }, userEvent: 'undo' })
        .annotation(queryReplaced)
    ).toBeUndefined()
    expect(
      view.state
        .update({ changes: { from: 0, to: 1 }, userEvent: 'delete.cut' })
        .annotation(queryReplaced)
    ).toBe(true)
  })
})
