import { useLayoutEffect, useRef } from 'react'

/** Move the fill on the compositor while a newly selected view mounts. */
export function SelectionIndicator({ selected }: { selected?: string }): React.JSX.Element {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const indicator = ref.current!
    const group = indicator.parentElement!
    const target = group.querySelector<HTMLElement>(':scope > .is-selected')
    if (!target) return

    const position = () => {
      const bounds = group.getBoundingClientRect()
      const item = target.getBoundingClientRect()
      indicator.style.setProperty('--selection-x', item.left - bounds.left + 'px')
      indicator.style.setProperty('--selection-y', item.top - bounds.top + 'px')
      indicator.style.setProperty('--selection-width', String(item.width))
      indicator.style.setProperty('--selection-height', item.height + 'px')
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(group)
    for (const item of group.children) {
      if (item !== indicator) observer.observe(item)
    }
    return () => observer.disconnect()
  }, [selected])
  return <span ref={ref} className="selection-indicator" aria-hidden="true" />
}
