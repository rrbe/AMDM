import { toDocuments, type ResultRows } from '@renderer/lib/resultRows'
import { Braces, Download, Terminal } from 'lucide-react'
import { createElement } from 'react'
import i18n from '@renderer/i18n'
import type { ContextMenuEntry } from '@renderer/components/ContextMenu'
import { toEncodedJsonArray, toShellText } from '@renderer/lib/resultCopy'

type CopyDocuments = (text: string) => void
export type ExportDocuments = (indexes: number[]) => void

export function jsonCopyMenuItems(
  documents: ResultRows,
  copy: CopyDocuments,
  openAdvanced: (documents: unknown[]) => void
): ContextMenuEntry[] {
  return [
    {
      label: i18n.t('result.copy.plainJson'),
      icon: createElement(Braces, { size: 16, strokeWidth: 1.8, 'aria-hidden': true }),
      onClick: () => copy(toEncodedJsonArray(toDocuments(documents), 'plain'))
    },
    {
      label: i18n.t('result.copy.advancedJson'),
      icon: createElement(Braces, { size: 16, strokeWidth: 1.8, 'aria-hidden': true }),
      onClick: () => openAdvanced(toDocuments(documents))
    },
    {
      label: i18n.t('result.copy.mongoShell'),
      icon: createElement(Terminal, { size: 16, strokeWidth: 1.8, 'aria-hidden': true }),
      onClick: () =>
        copy(toShellText(documents.length === 1 ? documents.at(0) : toDocuments(documents)))
    }
  ]
}

export function resultExportMenuItem(onClick: () => void): ContextMenuEntry {
  return {
    label: i18n.t('result.dataMenu.export'),
    icon: createElement(Download, { size: 16, strokeWidth: 1.8, 'aria-hidden': true }),
    onClick
  }
}
