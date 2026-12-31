import {
  forwardRef,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ForwardedRef,
  type ReactNode,
  type Ref
} from 'react'
import { Combobox } from '@base-ui/react/combobox'
import { Check, Search } from 'lucide-react'
import { cn } from '@renderer/lib/utils'

export interface SearchableSelectOption<T extends string> {
  value: T
  label: ReactNode
  filterText: string
  disabled?: boolean
  /** Keep the option visible when the list scrolls. */
  pinned?: boolean
}

export interface SearchableSelectHandle {
  open: () => void
}

interface SearchableSelectProps<T extends string, Multiple extends boolean = false> {
  multiple?: Multiple
  value: Multiple extends true ? T[] : T
  onChange: (value: Multiple extends true ? T[] : T) => void
  options: ReadonlyArray<SearchableSelectOption<T>>
  matches: (option: SearchableSelectOption<T>, query: string) => boolean
  onOpen?: () => void
  triggerContent: ReactNode
  placeholder: string
  emptyMessage: string
  variant?: 'field' | 'menu'
  popupClassName?: string
  side?: 'bottom' | 'right'
  'aria-label': string
}

function SearchableSelectInner<T extends string, Multiple extends boolean = false>(
  {
    multiple,
    value,
    onChange,
    options,
    matches,
    onOpen,
    triggerContent,
    placeholder,
    emptyMessage,
    variant = 'field',
    popupClassName,
    side = 'bottom',
    'aria-label': ariaLabel
  }: SearchableSelectProps<T, Multiple>,
  ref: ForwardedRef<SearchableSelectHandle>
): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const optionByValue = useMemo(
    () => new Map(options.map((option) => [option.value, option])),
    [options]
  )
  const filteredValues = useMemo(
    () => options.filter((option) => matches(option, query)).map((option) => option.value),
    [matches, options, query]
  )

  const updateOpen = (nextOpen: boolean): void => {
    setOpen(nextOpen)
    if (nextOpen) onOpen?.()
    else setQuery('')
  }

  useImperativeHandle(ref, () => ({ open: () => updateOpen(true) }))

  return (
    <Combobox.Root<T, Multiple>
      multiple={multiple}
      items={options.map((option) => option.value)}
      filteredItems={filteredValues}
      value={value}
      onValueChange={(nextValue) => {
        if (nextValue === null) return
        onChange(nextValue)
        if (!multiple) updateOpen(false)
      }}
      open={open}
      onOpenChange={updateOpen}
      onOpenChangeComplete={(nextOpen) => {
        if (nextOpen) inputRef.current?.focus()
      }}
      inputValue={query}
      onInputValueChange={setQuery}
      itemToStringLabel={(optionValue) => optionByValue.get(optionValue)?.filterText ?? ''}
      autoHighlight
    >
      <Combobox.Trigger
        className={
          variant === 'menu'
            ? 'ctx-item'
            : 'flex h-[38px] w-full items-center justify-between gap-2 rounded-[var(--radius-control)] border border-transparent bg-[var(--surface-control)] px-3 text-[13px] text-foreground outline-none transition-[border-color,background-color,box-shadow] hover:bg-[var(--surface-chrome)] focus-visible:border-[var(--separator-strong)] focus-visible:bg-[var(--surface-elevated)] focus-visible:shadow-[0_0_0_3px_var(--focus-soft)] data-[popup-open]:border-[var(--separator-strong)] data-[popup-open]:bg-[var(--surface-elevated)] data-[popup-open]:shadow-[0_0_0_3px_var(--focus-soft)]'
        }
        aria-label={ariaLabel}
      >
        {triggerContent}
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner className="z-[2000]" side={side} align="start" sideOffset={4}>
          <Combobox.Popup
            initialFocus={inputRef}
            className={cn(
              'amdm-combobox-popup flex max-h-[var(--available-height)] min-w-[var(--anchor-width)] flex-col overflow-hidden rounded-[var(--radius-control)] border border-[var(--separator-strong)] bg-[var(--surface-elevated)] p-1 shadow-[var(--shadow-popover)]',
              popupClassName
            )}
          >
            <div className="relative shrink-0">
              <Search
                size={15}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Combobox.Input
                ref={inputRef}
                placeholder={placeholder}
                aria-label={placeholder}
                className="h-10 w-full rounded-none border-0 bg-transparent py-1 pl-8 pr-3 text-[13px] text-foreground shadow-none outline-none placeholder:text-[var(--fg-3)] focus:border-0 focus:bg-transparent focus:shadow-none"
              />
            </div>
            <Combobox.List className="min-h-0 overflow-y-auto">
              {(optionValue: T) => {
                const option = optionByValue.get(optionValue)
                if (!option) return null
                return (
                  <Combobox.Item
                    key={option.value}
                    value={option.value}
                    disabled={option.disabled}
                    className={cn(
                      'flex cursor-pointer select-none items-center gap-2 rounded-[4px] py-1.5 pl-2 pr-2.5 text-[13px] text-foreground/85 outline-none data-[highlighted]:bg-[linear-gradient(var(--interaction-hover),var(--interaction-hover))] data-[highlighted]:text-foreground data-[disabled]:cursor-default data-[disabled]:opacity-50',
                      option.pinned && 'sticky top-0 z-10 bg-[var(--surface-elevated)]'
                    )}
                  >
                    <span className="min-w-0 flex-1">{option.label}</span>
                    <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center">
                      <Combobox.ItemIndicator className="inline-flex text-[var(--primary)]">
                        <Check size={14} />
                      </Combobox.ItemIndicator>
                    </span>
                  </Combobox.Item>
                )
              }}
            </Combobox.List>
            <Combobox.Empty>
              <div className="px-3 py-5 text-center text-[12px] text-muted-foreground">
                {emptyMessage}
              </div>
            </Combobox.Empty>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  )
}

export const SearchableSelect = forwardRef(SearchableSelectInner) as <
  T extends string,
  Multiple extends boolean = false
>(
  props: SearchableSelectProps<T, Multiple> & { ref?: Ref<SearchableSelectHandle> }
) => React.JSX.Element
