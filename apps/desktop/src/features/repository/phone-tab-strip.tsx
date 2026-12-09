import {
  AutoScrollActivator,
  closestCenter,
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type Modifier,
} from "@dnd-kit/core"
import {
  horizontalListSortingStrategy,
  SortableContext,
  useSortable,
} from "@dnd-kit/sortable"
import type { DockviewApi, IDockviewPanel } from "dockview-react"
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from "react"

const holdTolerance = 5
const horizontalOnly: Modifier = ({ transform }) => ({ ...transform, y: 0 })

function SortableTab({
  active,
  panel,
  children,
}: {
  active: boolean
  panel: IDockviewPanel
  children: ReactNode
}) {
  const { isDragging, listeners, node, setNodeRef, transform, transition } =
    useSortable({ id: panel.id })
  useEffect(() => {
    if (active) {
      node.current?.scrollIntoView({ block: "nearest", inline: "nearest" })
    }
  }, [active, node])

  return (
    <div
      aria-selected={active}
      className={`dv-tab ${active ? "dv-active-tab bg-accent text-foreground" : "dv-inactive-tab text-muted-foreground"} ${isDragging ? "opacity-0" : ""}`}
      onClick={(event) => {
        if (
          !event.defaultPrevented &&
          event.currentTarget.contains(event.target as Node)
        ) {
          panel.api.setActive()
        }
      }}
      onMouseDown={(event) => {
        if (
          event.button === 0 &&
          event.currentTarget.contains(event.target as Node) &&
          !(event.target as Element).closest("button")
        ) {
          listeners?.onMouseDown(event)
        }
      }}
      onTouchStart={(event) => {
        if (
          event.currentTarget.contains(event.target as Node) &&
          !(event.target as Element).closest("button")
        ) {
          listeners?.onTouchStart(event)
        }
      }}
      ref={setNodeRef}
      role="tab"
      style={{
        transform: transform ? `translateX(${transform.x}px)` : undefined,
        transition,
      }}
      tabIndex={active ? 0 : -1}
    >
      {children}
    </div>
  )
}

function useActiveGroupTabs(api: DockviewApi) {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const layout = api.onDidLayoutChange(onChange)
      const active = api.onDidActivePanelChange(onChange)
      return () => {
        layout.dispose()
        active.dispose()
      }
    },
    [api],
  )
  const snapshot = useMemo(() => activeGroupTabsSnapshot(api), [api])
  return useSyncExternalStore(subscribe, snapshot)
}

function activeGroupTabsSnapshot(api: DockviewApi) {
  let current = {
    panels: [...(api.activeGroup?.panels ?? [])],
    active: api.activePanel,
  }
  return () => {
    const panels = api.activeGroup?.panels ?? []
    const active = api.activePanel
    if (
      current.active !== active ||
      current.panels.length !== panels.length ||
      panels.some((panel, index) => panel !== current.panels[index])
    ) {
      current = { panels: [...panels], active }
    }
    return current
  }
}

export function PhoneTabStrip({
  api,
  prefix,
  renderActions,
  renderPreview,
  renderTab,
}: {
  api: DockviewApi
  prefix: ReactNode
  renderActions: (active: IDockviewPanel | undefined) => ReactNode
  renderPreview: (panel: IDockviewPanel) => ReactNode
  renderTab: (panel: IDockviewPanel) => ReactNode
}) {
  const { panels, active } = useActiveGroupTabs(api)
  const scrollport = useRef<HTMLDivElement>(null)
  const [dragged, setDragged] = useState<IDockviewPanel>()
  const sensors = useSensors(
    useSensor(TouchSensor, {
      activationConstraint: { delay: 250, tolerance: holdTolerance },
    }),
    useSensor(MouseSensor, {
      activationConstraint: { distance: holdTolerance },
    }),
  )

  function drop(event: DragEndEvent) {
    setDragged(undefined)
    const { active, over } = event
    const group = api.activeGroup
    if (!group || !over || over.id === active.id) return
    const index = group.panels.findIndex((panel) => panel.id === over.id)
    if (index >= 0) {
      group.panels
        .find((panel) => panel.id === active.id)
        ?.api.moveTo({ group, index, skipSetActive: true })
    }
  }

  function handleTabKey(event: KeyboardEvent<HTMLDivElement>) {
    const tabs = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'),
    )
    const index = tabs.findIndex((tab) => tab === event.target)
    if (index === -1) return

    const last = tabs.length - 1
    let next = index
    switch (event.key) {
      case "ArrowLeft":
        next = Math.max(index - 1, 0)
        break
      case "ArrowRight":
        next = Math.min(index + 1, last)
        break
      case "Home":
        next = 0
        break
      case "End":
        next = last
        break
      case "Delete":
      case "Backspace":
        next = index < last ? index + 1 : index - 1
        panels[index].api.close()
        break
      case "Enter":
      case " ":
        break
      default:
        return
    }
    event.preventDefault()
    panels[next]?.api.setActive()
    tabs[next]?.focus()
  }

  if (!panels.length) return null

  return (
    <div className="phone-tab-strip git-nav-dockview-theme flex shrink-0 items-center gap-1 px-2 py-1">
      {prefix}
      <DndContext
        autoScroll={{
          activator: AutoScrollActivator.Pointer,
          canScroll: (element) => element === scrollport.current,
          threshold: { x: 0.1, y: 0.2 },
        }}
        collisionDetection={closestCenter}
        onDragCancel={() => setDragged(undefined)}
        onDragEnd={drop}
        onDragStart={({ active }) =>
          setDragged(panels.find((panel) => panel.id === active.id))
        }
        sensors={sensors}
      >
        <div
          aria-label="Repository tabs"
          className="flex min-w-0 flex-1 gap-1 overflow-x-auto overscroll-x-contain"
          data-tab-dragging={dragged ? "" : undefined}
          onKeyDown={handleTabKey}
          ref={scrollport}
          role="tablist"
        >
          <SortableContext
            items={panels.map((panel) => panel.id)}
            strategy={horizontalListSortingStrategy}
          >
            {panels.map((panel) => (
              <SortableTab
                active={panel === active}
                key={panel.id}
                panel={panel}
              >
                {renderTab(panel)}
              </SortableTab>
            ))}
          </SortableContext>
        </div>
        <DragOverlay
          dropAnimation={null}
          modifiers={[horizontalOnly]}
          style={{ pointerEvents: "none" }}
        >
          {dragged && (
            <div
              aria-hidden
              className="dv-tab dv-active-tab flex items-center gap-1.5 bg-accent pr-2 text-foreground"
            >
              {renderPreview(dragged)}
            </div>
          )}
        </DragOverlay>
      </DndContext>
      {renderActions(active)}
    </div>
  )
}
