import { useEffect, useRef, type MouseEventHandler, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Search, X } from 'lucide-react'
import { Tooltip } from '@renderer/components/ui/Tooltip'

interface ExplorerSearchHeaderProps {
  inputRef?: RefObject<HTMLInputElement | null>
  title: ReactNode
  count: number
  placeholder: string
  search: string
  searchOpen: boolean
  onSearch: (value: string) => void
  onOpenChange: (open: boolean) => void
  onContextMenu?: MouseEventHandler<HTMLDivElement>
  children?: ReactNode
}

export function ExplorerSearchHeader({
  inputRef,
  title,
  count,
  placeholder,
  search,
  searchOpen,
  onSearch,
  onOpenChange,
  onContextMenu,
  children
}: ExplorerSearchHeaderProps): React.JSX.Element {
  const { t } = useTranslation()
  const localRef = useRef<HTMLInputElement>(null)
  const searchInputRef = inputRef ?? localRef
  const searchToggleRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus({ preventScroll: true })
  }, [searchOpen, searchInputRef])

  const clearSearch = (): void => {
    onSearch('')
    searchInputRef.current?.focus({ preventScroll: true })
  }
  const closeSearch = (): void => {
    onSearch('')
    onOpenChange(false)
    searchToggleRef.current?.focus({ preventScroll: true })
  }

  return (
    <div
      className={searchOpen ? 'side-section-head is-searching' : 'side-section-head'}
      onContextMenu={onContextMenu}
    >
      <div className="side-search-slot">
        <div className="side-search-heading" inert={searchOpen} aria-hidden={searchOpen}>
          <span className="side-section-title">{title}</span>
          <span className="library-count">· {count}</span>
          {children}
        </div>
        <div className="explorer-search" inert={!searchOpen} aria-hidden={!searchOpen}>
          <Search size={14} aria-hidden />
          <input
            autoCorrect="off"
            ref={searchInputRef}
            value={search}
            onChange={(event) => onSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                event.stopPropagation()
                closeSearch()
              }
            }}
            placeholder={placeholder}
            aria-label={t('explorer.search')}
          />
          {search && (
            <Tooltip content={t('explorer.clearSearch')}>
              <button onClick={clearSearch} aria-label={t('explorer.clearSearch')}>
                <X size={13} />
              </button>
            </Tooltip>
          )}
        </div>
      </div>
      <Tooltip content={t(searchOpen ? 'explorer.closeSearch' : 'explorer.search')}>
        <button
          ref={searchToggleRef}
          className="side-head-action side-search-toggle"
          aria-label={t(searchOpen ? 'explorer.closeSearch' : 'explorer.search')}
          aria-expanded={searchOpen}
          onClick={() => {
            if (searchOpen) closeSearch()
            else onOpenChange(true)
          }}
        >
          {searchOpen ? t('common.cancel') : <Search size={16} />}
        </button>
      </Tooltip>
    </div>
  )
}
