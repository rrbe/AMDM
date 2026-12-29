import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { cn } from '@renderer/lib/utils'
import { Button } from './Button'

const positions = {
  'top-left': 'top-3 left-3',
  'top-center': 'top-3 left-1/2 -translate-x-1/2',
  'top-right': 'top-3 right-3',
  'center-left': 'top-1/2 left-3 -translate-y-1/2',
  'center-right': 'top-1/2 right-3 -translate-y-1/2',
  'bottom-left': 'bottom-3 left-3',
  'bottom-center': 'bottom-3 left-1/2 -translate-x-1/2',
  'bottom-right': 'bottom-3 right-3'
}

interface ActionToastProps {
  message: string
  actionLabel: string
  /** Anchored to the nearest positioned container. */
  position?: keyof typeof positions
  durationMs: number
  onAction: () => void
  onDismiss: () => void
}

/** The countdown itself dismisses the toast, including after a hover or focus pause. */
export function ActionToast({
  message,
  actionLabel,
  position = 'bottom-center',
  durationMs,
  onAction,
  onDismiss
}: ActionToastProps): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <div
      className={cn(
        'action-toast absolute z-10 flex w-max max-w-[calc(100%-1.5rem)] items-center gap-2 overflow-hidden rounded-[var(--radius)] border border-[var(--separator-strong)] bg-popover py-2 pr-2.5 pl-4 text-[13px] text-foreground shadow-[var(--shadow-popover)]',
        positions[position]
      )}
      role="status"
    >
      <span className="mr-1">{message}</span>
      <Button
        type="button"
        size="sm"
        onClick={() => {
          onDismiss()
          onAction()
        }}
      >
        {actionLabel}
      </Button>
      <button
        type="button"
        className="inline-flex items-center justify-center rounded-sm border-0 bg-transparent p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
        aria-label={t('common.dismiss')}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onDismiss}
      >
        <X size={14} aria-hidden />
      </button>
      <div
        aria-hidden
        className="action-toast-countdown absolute inset-x-0 bottom-0 h-0.5 origin-left bg-primary"
        style={{ animationDuration: `${durationMs}ms` }}
        onAnimationEnd={onDismiss}
      />
    </div>
  )
}
