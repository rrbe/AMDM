/** IPC delivers arrays. Scroll and load-all keep those pages intact so an
 * append never copies earlier documents or changes a previous view's snapshot. */
export type ResultRows = unknown[] | ResultPages

export class ResultPages {
  readonly length: number
  private readonly ends: number[] = []

  constructor(readonly pages: readonly unknown[][]) {
    let count = 0
    for (const page of pages) this.ends.push((count += page.length))
    this.length = count
  }

  at(index: number): unknown {
    if (index < 0) index += this.length
    if (index < 0 || index >= this.length) return undefined
    let low = 0
    let high = this.pages.length - 1
    while (low < high) {
      const mid = (low + high) >>> 1
      if (index < this.ends[mid]) high = mid
      else low = mid + 1
    }
    return this.pages[low][index - (this.ends[low - 1] ?? 0)]
  }

  *[Symbol.iterator](): Generator<unknown> {
    for (const page of this.pages) yield* page
  }
}

export function resultRows(data: unknown): ResultRows {
  return Array.isArray(data) || data instanceof ResultPages ? data : []
}

export function pagesOf(rows: ResultRows): readonly unknown[][] {
  return rows instanceof ResultPages ? rows.pages : [rows]
}

/** Only materialize on explicit actions like copying the entire result. */
export function toDocuments(rows: ResultRows): unknown[] {
  return rows instanceof ResultPages ? rows.pages.flat() : rows
}
