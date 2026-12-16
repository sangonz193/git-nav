import { getCurrentWindow } from "@tauri-apps/api/window"
import { useCallback, useEffect, useMemo, useRef } from "react"
import { flushSync } from "react-dom"

import { isDesktop } from "@/lib/ipc"
import { closeRepositoryWindowAfterSaving } from "@/lib/repository-layout"
import {
  Sheet,
  SheetContent,
  SheetTitle,
} from "@workspace/shadcn/components/sheet"
import {
  focusesProjectFilter,
  repositoryShortcutIndex,
  usesNativeMenu,
} from "../app-menu/app-menu-shortcuts"
import { Launcher } from "../launcher/launcher-window"
import { RepositoryView } from "../repository/repository-view"
import { RepositorySidebar } from "./repository-sidebar"
import { SidebarHandle } from "./sidebar-handle"
import { SidebarToggleContext } from "./sidebar-toggle-context"
import { useSidebar } from "./use-sidebar"
import { anotherDialogOrMenuOpen, useSidebarSwipe } from "./use-sidebar-swipe"
import { useWorkspace } from "./use-workspace"

export function WorkspaceWindow() {
  const layoutFlush = useRef<(() => Promise<void>) | null>(null)
  const {
    state,
    projects,
    projectsLoading,
    projectsError,
    show,
    remove,
    openInNewWindow,
    openedRepository,
    clearOpenedRepository,
  } = useWorkspace(layoutFlush)
  const active = state?.active ?? null
  const sheetContent = useRef<HTMLDivElement>(null)
  const sheetOverlay = useRef<HTMLDivElement>(null)
  const projectFilter = useRef<HTMLInputElement>(null)
  const openingSidebarBySwipe = useRef(false)
  const sidebar = useSidebar()
  const setMobileSidebarOpen = sidebar.setMobileOpen
  const setSidebarOpenFromSwipe = useCallback(
    (open: boolean) => {
      openingSidebarBySwipe.current = open
      setMobileSidebarOpen(open)
    },
    [setMobileSidebarOpen],
  )
  useSidebarSwipe(
    state !== null && sidebar.isMobile,
    sidebar.mobileOpen,
    setSidebarOpenFromSwipe,
    sheetContent,
    sheetOverlay,
  )
  const repositorySidebar = useMemo(
    () => (
      <RepositorySidebar
        active={active}
        filterRef={projectFilter}
        onCollapse={sidebar.toggle}
        onOpenInNewWindow={(target) => void openInNewWindow(target)}
        onRemove={(project) => void remove(project)}
        onSelect={(target) => {
          setMobileSidebarOpen(false)
          void show(target)
        }}
        projects={projects}
        projectsError={projectsError}
      />
    ),
    [
      active,
      projects,
      projectsError,
      openInNewWindow,
      remove,
      show,
      setMobileSidebarOpen,
      sidebar.toggle,
    ],
  )
  const sidebarToggle = useMemo(
    () => ({
      collapsed: sidebar.collapsed,
      isMobile: sidebar.isMobile,
      toggle: sidebar.toggle,
    }),
    [sidebar.collapsed, sidebar.isMobile, sidebar.toggle],
  )
  const projectsRef = useRef(projects)
  useEffect(() => {
    projectsRef.current = projects
  })
  const registerLayoutFlush = useCallback((flush: () => Promise<void>) => {
    layoutFlush.current = flush
    return () => {
      if (layoutFlush.current === flush) layoutFlush.current = null
    }
  }, [])
  const closeActive = useCallback(() => void show(null), [show])

  useEffect(() => {
    if (state) document.getElementById("splash")?.remove()
  }, [state])

  const activeName = projects.find(
    (project) => project.id === active?.project,
  )?.name
  useEffect(() => {
    const title = activeName ? `${activeName} · Git Nav` : "Git Nav"
    if (isDesktop) void getCurrentWindow().setTitle(title)
    else document.title = title
  }, [activeName])

  useEffect(() => {
    if (!isDesktop) return
    const currentWindow = getCurrentWindow()
    let disposed = false
    let unlisten: (() => void) | undefined
    void currentWindow
      .onCloseRequested((event) =>
        closeRepositoryWindowAfterSaving(
          event,
          () => layoutFlush.current?.() ?? Promise.resolve(),
          () => currentWindow.destroy(),
        ),
      )
      .then((dispose) => {
        if (disposed) dispose()
        else unlisten = dispose
      })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  // A browser keeps these keys for its own tabs, so only the desktop app takes them.
  useEffect(() => {
    if (!isDesktop) return
    const nativeMenu = usesNativeMenu(navigator.userAgent)
    const onKeyDown = (event: KeyboardEvent) => {
      const index = repositoryShortcutIndex(
        event,
        nativeMenu,
        projectsRef.current.length,
      )
      if (index === null) return
      event.preventDefault()
      void show(projectsRef.current[index])
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [show])

  const { show: showSidebar } = sidebar
  useEffect(() => {
    if (!isDesktop) return
    const nativeMenu = usesNativeMenu(navigator.userAgent)
    const onKeyDown = (event: KeyboardEvent) => {
      if (!focusesProjectFilter(event, nativeMenu)) return
      if (anotherDialogOrMenuOpen(sheetContent.current)) return
      event.preventDefault()
      flushSync(showSidebar)
      projectFilter.current?.focus()
      projectFilter.current?.select()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [showSidebar])

  if (!state) return null

  return (
    <SidebarToggleContext.Provider value={sidebarToggle}>
      <div className="flex h-full overflow-hidden">
        {sidebar.isMobile ?
          <Sheet onOpenChange={sidebar.setMobileOpen} open={sidebar.mobileOpen}>
            <SheetContent
              aria-describedby={undefined}
              className="gap-0 bg-sidebar p-0 pt-(--titlebar-height) -outline-offset-2 data-[opened-by-swipe]:outline-none data-[side=left]:w-full data-[side=left]:border-r-0 data-[side=left]:sm:max-w-none"
              onEscapeKeyDown={(event) => {
                const filter = projectFilter.current
                if (
                  filter &&
                  event.target === filter &&
                  (filter.value || event.isComposing || event.keyCode === 229)
                ) {
                  event.preventDefault()
                }
              }}
              onOpenAutoFocus={(event) => {
                event.preventDefault()
                sheetContent.current?.toggleAttribute(
                  "data-opened-by-swipe",
                  openingSidebarBySwipe.current,
                )
                openingSidebarBySwipe.current = false
                sheetContent.current?.focus()
              }}
              overlayRef={sheetOverlay}
              ref={sheetContent}
              showCloseButton={false}
              side="left"
            >
              <SheetTitle className="sr-only">Projects</SheetTitle>
              {repositorySidebar}
            </SheetContent>
          </Sheet>
        : <>
            <div
              className="h-full shrink-0 overflow-hidden"
              style={{
                width: sidebar.collapsed ? 0 : sidebar.width,
                visibility: sidebar.collapsed ? "hidden" : undefined,
              }}
            >
              <div className="h-full" style={{ width: sidebar.width }}>
                {repositorySidebar}
              </div>
            </div>
            <SidebarHandle
              collapsed={sidebar.collapsed}
              onResize={sidebar.resize}
              width={sidebar.width}
            />
          </>
        }
        <div className="h-full min-w-0 flex-1">
          {active ?
            <RepositoryView
              key={active.project}
              onCloseRepository={closeActive}
              onOpenedRepositoryShown={clearOpenedRepository}
              openedRepository={openedRepository}
              project={active.project}
              registerLayoutFlush={registerLayoutFlush}
            />
          : <Launcher
              hasProjects={
                projectsLoading || projectsError !== null || projects.length > 0
              }
            />
          }
        </div>
      </div>
    </SidebarToggleContext.Provider>
  )
}
