import { Button } from "@workspace/shadcn/components/button"
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@workspace/shadcn/components/sheet"
import { cn } from "@workspace/shadcn/lib/utils"
import { ChevronLeft } from "lucide-react"
import {
  useLayoutEffect,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react"
import { createPortal } from "react-dom"

import { useVisibleViewport } from "@/lib/visible-viewport"

import {
  InMenuSheet,
  MenuSheetContext,
  useMenuSheet,
  type MenuSheet,
  type MenuSheetPageEntry,
} from "./menu-sheet-context"

// Phone screens lack room for submenus to open beside their parent menu.
export function MenuSheetProvider({ children }: { children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false)
  const [refColor, setRefColor] = useState<string>()
  const [root, setRoot] = useState<ReactNode>(null)
  const [pages, setPages] = useState<MenuSheetPageEntry[]>([])
  const [target, setTarget] = useState<HTMLElement | null>(null)
  const page = pages.at(-1)
  const pageKey = page?.id ?? null
  const visible = useVisibleViewport()
  // A narrowing search would shrink the sheet and drop its field behind the keyboard, so focus fixes its height.
  const [hold, setHold] = useState<{ height: number; page: string | null }>()
  const heldHeight = hold?.page === pageKey ? hold.height : undefined

  useLayoutEffect(() => {
    target?.scrollTo({ top: 0 })
  }, [page, target])

  useLayoutEffect(() => {
    const content = target?.parentElement
    if (!content || heldHeight !== undefined) return
    const onFocus = (event: FocusEvent) => {
      if (event.target instanceof HTMLInputElement) {
        setHold({ height: content.offsetHeight, page: pageKey })
      }
    }
    content.addEventListener("focusin", onFocus)
    return () => content.removeEventListener("focusin", onFocus)
  }, [heldHeight, pageKey, target])

  function back() {
    if (pages.length === 1 && root === null) {
      setIsOpen(false)
      return
    }
    setPages(pages.slice(0, -1))
  }

  const value: MenuSheet = {
    close: () => setIsOpen(false),
    open: (next, color) => {
      setRefColor(color)
      setHold(undefined)
      setRoot(next)
      setPages([])
      setIsOpen(true)
    },
    pages,
    // A submenu rendered outside the sheet opens the sheet on its page.
    push: (next) => {
      if (isOpen) {
        setPages([...pages, next])
        return
      }
      setHold(undefined)
      setRefColor(undefined)
      setRoot(null)
      setPages([next])
      setIsOpen(true)
    },
    target,
  }

  return (
    <MenuSheetContext.Provider value={value}>
      {children}
      <Sheet onOpenChange={setIsOpen} open={isOpen}>
        <SheetContent
          aria-describedby={undefined}
          className="max-h-[85dvh] gap-0 rounded-t-xl pb-[env(safe-area-inset-bottom)]"
          onOpenAutoFocus={(event) => event.preventDefault()}
          side="bottom"
          // Padded over the keyboard rather than raised above it, as Android reports it gone only after it slid away.
          style={
            {
              "--commit-ref-color": refColor,
              ...(visible && {
                maxHeight: `calc(min(85dvh, ${visible.height}px) + ${visible.covered}px)`,
                minHeight:
                  heldHeight &&
                  `calc(min(${heldHeight}px, ${visible.height}px) + ${visible.covered}px)`,
                paddingBottom: visible.covered || undefined,
              }),
            } as CSSProperties
          }
        >
          <SheetHeader className="min-h-12 flex-row items-center gap-1 border-b py-2 pr-12 pl-2">
            {page && (
              <Button
                aria-label="Back"
                onClick={back}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <ChevronLeft />
              </Button>
            )}
            <SheetTitle
              className={cn(
                "flex min-w-0 items-center gap-2 truncate px-1 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground",
                !page && "sr-only",
              )}
            >
              {page?.title ?? "Actions"}
            </SheetTitle>
          </SheetHeader>
          <div
            className="commit-graph-details-actions overflow-y-auto p-2"
            ref={setTarget}
          >
            <div className="flex flex-col" hidden={page !== undefined}>
              {root}
            </div>
          </div>
        </SheetContent>
      </Sheet>
    </MenuSheetContext.Provider>
  )
}

export function MenuSheetPage({
  children,
  id,
}: {
  children: ReactNode
  id: string
}) {
  const sheet = useMenuSheet()
  if (!sheet?.target || !sheet.pages.some((page) => page.id === id)) {
    return null
  }
  return createPortal(
    <div className="flex flex-col" hidden={sheet.pages.at(-1)?.id !== id}>
      <InMenuSheet.Provider value>{children}</InMenuSheet.Provider>
    </div>,
    sheet.target,
  )
}
