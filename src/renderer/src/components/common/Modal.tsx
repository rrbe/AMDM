import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode
} from 'react'
import { useTranslation } from 'react-i18next'
import { Dialog, DialogClose, DialogTitle } from '@renderer/components/ui/Dialog'
import { clampModalPosition } from '@renderer/lib/modalPosition'
import { cn } from '@renderer/lib/utils'

// Focusable controls we want to land initial focus on (scoped to the body, which
// excludes the header ✕). Covers native fields plus the ui/* primitives, whose
// triggers render as <button>.
const FOCUSABLE =
  'input:not([type="hidden"]), textarea, select, button, [href], [tabindex]:not([tabindex="-1"])'

type ModalSizeKey = 'json-preview' | 'document-preview' | 'document-editor' | 'schema-model'

// Native CSS resizing writes inline dimensions. Keep only those user overrides
// for this renderer's lifetime, with one entry per modal type.
const modalSizes = new Map<ModalSizeKey, { width: string; height: string }>()

interface ModalProps {
  title: string
  titleMeta?: ReactNode
  description?: ReactNode
  headerActions?: ReactNode
  /** Keep the regular compact title-bar treatment when header actions are present. */
  compactHeader?: boolean
  navigation?: ReactNode
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  /** Width preset. `small` is kept for back-compat (= 'sm'). Default 'md'. */
  small?: boolean
  size?: 'sm' | 'md' | 'lg'
  className?: string
  bodyClassName?: string
  backdropClassName?: string
  /** Keep the dialog open and allow interaction with the workspace. */
  nonModal?: boolean
  /** Let the user move the modal by dragging its title bar. */
  movable?: boolean
  /** Keep the opening top edge fixed while body content changes height. */
  lockTop?: boolean
  /** Remember native resize dimensions until the application exits. */
  sizeKey?: ModalSizeKey
}

type ResizableModalProps = Omit<ModalProps, 'movable' | 'sizeKey'> & { sizeKey: ModalSizeKey }

interface ModalDrag {
  pointerId: number
  startX: number
  startY: number
  left: number
  top: number
}

function positionModal(popup: HTMLDivElement, left: number, top: number): void {
  const { width, height } = popup.getBoundingClientRect()
  const next = clampModalPosition(left, top, width, height, window.innerWidth, window.innerHeight)
  popup.style.left = `${next.left}px`
  popup.style.top = `${next.top}px`
}

/**
 * Shared dialog mounted while open. Base UI handles dismissal, focus and ARIA
 * associations. ui/Dialog positions the popup and supplies the modal backdrop.
 * Three width presets keep dense dialogs tight and forms spacious.
 */
export function Modal({
  title,
  titleMeta,
  description,
  headerActions,
  compactHeader = false,
  navigation,
  onClose,
  children,
  footer,
  small,
  size,
  className,
  bodyClassName,
  backdropClassName,
  nonModal = false,
  movable = false,
  lockTop = false,
  sizeKey
}: ModalProps): React.JSX.Element {
  const { t } = useTranslation()
  const titleId = useId()
  const bodyRef = useRef<HTMLDivElement>(null)
  const popupElementRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<ModalDrag | null>(null)
  const [openingHalfHeight, setOpeningHalfHeight] = useState<number | null>(null)
  const width = small ? 'sm' : (size ?? 'md')
  const sheet =
    !compactHeader && (description != null || headerActions != null || navigation != null)
  const popupRef = useCallback(
    (popup: HTMLDivElement | null) => {
      const previousPopup = popupElementRef.current
      if (!popup && previousPopup && sizeKey) {
        const { width, height } = previousPopup.style
        if (width || height) modalSizes.set(sizeKey, { width, height })
      }
      popupElementRef.current = popup
      if (popup && sizeKey) {
        const rememberedSize = modalSizes.get(sizeKey)
        if (rememberedSize) Object.assign(popup.style, rememberedSize)
      }
      if (movable && popup) {
        const rect = popup.getBoundingClientRect()
        popup.style.left = `${rect.left}px`
        popup.style.top = `${rect.top}px`
        popup.style.transform = 'none'
        return
      }
      if (lockTop && popup) {
        setOpeningHalfHeight((current) => current ?? popup.getBoundingClientRect().height / 2)
      }
    },
    [lockTop, movable, sizeKey]
  )

  // React 19 can mount a controlled, already-open dialog before Base UI's
  // initial-focus effect observes its body ref. Keep the focus trap's native
  // behavior, but provide a next-task fallback when focus is still outside.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const popup = popupElementRef.current
      if (!popup || popup.contains(document.activeElement)) return
      bodyRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [])

  useEffect(() => {
    if (!movable || !nonModal) return
    const onResize = (): void => {
      const popup = popupElementRef.current
      if (!popup) return
      const { left, top } = popup.getBoundingClientRect()
      positionModal(popup, left, top)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [movable, nonModal])

  const startMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (
      !movable ||
      event.button !== 0 ||
      (event.target instanceof Element && event.target.closest(FOCUSABLE))
    )
      return
    const popup = popupElementRef.current
    if (!popup) return
    const rect = popup.getBoundingClientRect()
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      left: rect.left,
      top: rect.top
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()
  }

  const move = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    const popup = popupElementRef.current
    if (!drag || drag.pointerId !== event.pointerId || !popup) return
    positionModal(
      popup,
      drag.left + event.clientX - drag.startX,
      drag.top + event.clientY - drag.startY
    )
  }

  const endMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (dragRef.current?.pointerId !== event.pointerId) return
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  return (
    <Dialog
      open
      nonModal={nonModal}
      onOpenChange={(open, details) => {
        if (
          nonModal &&
          details.reason === 'escape-key' &&
          !popupElementRef.current?.contains(document.activeElement)
        ) {
          details.cancel()
          details.allowPropagation()
          return
        }
        if (!open) onClose()
      }}
      className={cn(
        'flex max-h-[88vh] max-w-[92vw] flex-col overflow-hidden rounded-[var(--radius-dialog)] border border-[var(--separator)] bg-[var(--surface-elevated)] text-foreground shadow-[var(--shadow-dialog)]',
        width === 'sm' && 'w-[480px]',
        width === 'md' && 'w-[660px]',
        width === 'lg' && 'w-[760px]',
        className
      )}
      backdropClassName={backdropClassName}
      popupRef={popupRef}
      aria-labelledby={titleId}
      style={
        openingHalfHeight === null
          ? undefined
          : { transform: `translate(-50%, -${openingHalfHeight}px)` }
      }
      // Focus the first field in the body on open (preserving the old per-input
      // autoFocus); fall back to Base UI's default if the body has no control.
      initialFocus={() => bodyRef.current?.querySelector<HTMLElement>(FOCUSABLE) ?? true}
    >
      <div
        className={cn(
          'flex shrink-0 justify-between',
          sheet
            ? 'items-start gap-4 px-[26px] pb-1 pt-6'
            : 'items-center gap-2 border-b border-[var(--separator)] px-6 py-4 text-[15px] font-semibold',
          movable && 'cursor-move touch-none select-none'
        )}
        onPointerDown={startMove}
        onPointerMove={move}
        onPointerUp={endMove}
        onPointerCancel={endMove}
      >
        <div
          className={cn('min-w-0 flex-1', !sheet && titleMeta != null && 'flex flex-col gap-1.5')}
        >
          <DialogTitle
            id={titleId}
            render={
              <span
                className={
                  sheet ? 'text-[20px] font-semibold tracking-[-0.02em]' : 'block min-w-0 truncate'
                }
                title={title}
              />
            }
          >
            {title}
          </DialogTitle>
          {!sheet && titleMeta != null && (
            <span className="min-w-0 text-[12px] font-normal text-muted-foreground">
              {titleMeta}
            </span>
          )}
          {description != null && (
            <div className="mt-1.5 text-[12px] font-normal text-muted-foreground">
              {description}
            </div>
          )}
        </div>
        {headerActions != null && (
          <div className="flex shrink-0 items-center gap-1">{headerActions}</div>
        )}
        <DialogClose
          className="-mr-1.5 inline-flex size-7 shrink-0 items-center justify-center rounded-[var(--radius-control)] border-0 bg-transparent p-0 text-muted-foreground outline-none transition-colors hover:bg-[var(--interaction-hover)] hover:text-foreground focus-visible:shadow-[0_0_0_3px_var(--focus-soft)]"
          aria-label={t('common.close')}
        >
          ✕
        </DialogClose>
      </div>
      {navigation != null && (
        <div className="shrink-0 border-b border-[var(--separator)] px-[26px] pt-[18px]">
          {navigation}
        </div>
      )}
      <div
        className={cn(
          'min-h-0 overflow-y-auto scroll-p-[3px] [&_button]:scroll-m-[3px] [&_input]:scroll-m-[3px] [&_textarea]:scroll-m-[3px]',
          sheet ? 'px-[26px] pb-2 pt-[22px]' : 'px-6 py-5',
          bodyClassName
        )}
        ref={bodyRef}
        onFocusCapture={(event) => {
          if (event.target.matches('input, textarea, button')) {
            event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
          }
        }}
      >
        {children}
      </div>
      {footer && (
        <div
          className={cn(
            'flex shrink-0 items-center gap-2 [&_.spacer]:flex-1',
            sheet ? 'px-[26px] pb-[22px] pt-4' : 'border-t border-[var(--separator)] px-6 py-4'
          )}
        >
          {footer}
        </div>
      )}
    </Dialog>
  )
}

/** Modal variant for data-heavy content: movable, resizable, and body-filling. */
export function ResizableModal({
  className,
  bodyClassName,
  ...props
}: ResizableModalProps): React.JSX.Element {
  return (
    <Modal
      {...props}
      movable
      className={cn('h-[420px] min-h-[300px] min-w-[380px] resize', className)}
      bodyClassName={cn('flex-1 overflow-hidden', bodyClassName)}
    />
  )
}
