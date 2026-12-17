import { X } from "lucide-react"
import {
  type ComponentType,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  useEffect,
  useRef,
} from "react"

import { Button } from "@workspace/shadcn/components/button"
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@workspace/shadcn/components/command"
import { InputGroupText } from "@workspace/shadcn/components/input-group"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@workspace/shadcn/components/tooltip"

type Icon = ComponentType<{ className?: string }>

export type SearchMenuItem = {
  /** A second thing the row can do, offered beside it rather than instead of selecting the row. */
  action?: { hint: string; icon: Icon; label: string; onSelect: () => void }
  detail: string
  icon: Icon
  key: string
  label: string
}

export function SearchMenu({
  activeIndex,
  emptyMessage = "No matches",
  inputLabel,
  inputRef,
  items,
  onActiveIndexChange,
  onClose,
  onHighlight,
  onQueryChange,
  onSelect,
  placeholder,
  query,
}: {
  activeIndex: number
  emptyMessage?: string
  inputLabel: string
  inputRef?: RefObject<HTMLInputElement | null>
  items: SearchMenuItem[]
  onActiveIndexChange: (index: number) => void
  onClose: () => void
  onHighlight: (index: number) => void
  onQueryChange: (query: string) => void
  onSelect: (index: number, source: "click" | "enter") => void
  placeholder: string
  query: string
}) {
  const fallbackRef = useRef<HTMLInputElement>(null)
  const field = inputRef ?? fallbackRef

  useEffect(() => {
    field.current?.select()
  }, [field])

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      // Whatever the menu sits in has its own meaning for Escape, which is not what closing it asks for.
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      if (items.length === 0) {
        return
      }
      onHighlight(
        (activeIndex + (event.key === "ArrowDown" ? 1 : items.length - 1)) %
          items.length,
      )
      return
    }
    if (event.key === "Enter") {
      event.preventDefault()
      const item = items[activeIndex]
      if (!item) {
        return
      }
      if (item.action && (event.metaKey || event.ctrlKey)) {
        item.action.onSelect()
        return
      }
      onSelect(activeIndex, "enter")
    }
  }

  return (
    <Command
      disablePointerSelection
      label={inputLabel}
      vimBindings={false}
      onKeyDown={onKeyDown}
      onValueChange={(key) => {
        const index = items.findIndex((item) => item.key === key)
        if (index >= 0) onActiveIndexChange(index)
      }}
      shouldFilter={false}
      value={items[activeIndex]?.key ?? ""}
    >
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">
          <CommandInput
            aria-label={inputLabel}
            autoCapitalize="none"
            autoCorrect="off"
            onKeyDown={(event) => {
              if (event.key === "Home" || event.key === "End")
                event.stopPropagation()
            }}
            onValueChange={onQueryChange}
            placeholder={placeholder}
            ref={field}
            spellCheck={false}
            value={query}
          />
        </div>
        {items.length > 0 && (
          <InputGroupText>
            {activeIndex + 1}/{items.length}
          </InputGroupText>
        )}
        <Button
          aria-label="Close search"
          onClick={onClose}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.stopPropagation()
          }}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <X />
        </Button>
      </div>
      <CommandList>
        {items.map((item, index) => (
          <CommandItem
            key={item.key}
            onSelect={() => onSelect(index, "click")}
            value={item.key}
          >
            <item.icon className="text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{item.label}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {item.detail}
              </span>
            </span>
            {item.action && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-label={item.action.hint}
                    className={
                      index === activeIndex ? undefined : (
                        "opacity-0 group-hover/command-item:opacity-100 focus-visible:opacity-100"
                      )
                    }
                    onClick={(event) => {
                      event.stopPropagation()
                      item.action?.onSelect()
                    }}
                    onKeyDown={(event) => {
                      if (
                        event.key === "Enter" ||
                        event.key === "ArrowDown" ||
                        event.key === "ArrowUp"
                      ) {
                        event.stopPropagation()
                      }
                    }}
                    size="xs"
                    type="button"
                    variant="ghost"
                  >
                    <item.action.icon />
                    {item.action.label}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{item.action.hint}</TooltipContent>
              </Tooltip>
            )}
          </CommandItem>
        ))}
        {query.trim() !== "" && items.length === 0 && (
          <CommandEmpty>{emptyMessage}</CommandEmpty>
        )}
      </CommandList>
    </Command>
  )
}
