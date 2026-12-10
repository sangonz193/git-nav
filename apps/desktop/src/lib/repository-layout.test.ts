import { describe, expect, test } from "bun:test"
import type { GroupviewPanelState } from "dockview-react"
import { readFileSync } from "node:fs"

import {
  closeRepositoryWindowAfterSaving,
  listenForRepositoryLayoutPageHide,
  repositoryLayoutRestoreController,
  repositoryLayoutSaveScheduler,
  REPOSITORY_LAYOUT_VERSION,
  restoreRepositoryLayout,
  unresolvablePanelIds,
  usableRepositoryLayout,
} from "./repository-layout"
import { EMPTY_TREE_REF } from "./repository-constants"

const path = "/projects/git-nav"

function serializedPanel(
  id: string,
  contentComponent: "graph" | "diff" | "working-tree",
  params: Record<string, unknown>,
): GroupviewPanelState {
  return { id, contentComponent, params }
}

function storedLayout(params: Record<string, unknown> = {}) {
  return {
    version: REPOSITORY_LAYOUT_VERSION,
    layout: {
      grid: {
        root: { type: "branch", data: [] },
        height: 700,
        width: 900,
        orientation: "HORIZONTAL",
      },
      panels: {
        graph: serializedPanel("graph", "graph", {
          name: "git-nav",
          path,
          ...params,
        }),
      },
    },
  }
}

describe("usableRepositoryLayout", () => {
  test("accepts a current layout for the same worktree", () => {
    expect(usableRepositoryLayout(storedLayout())).not.toBeNull()
  })

  test("rejects the addPanel component key that dockview does not serialize", () => {
    const value = storedLayout()
    expect(
      usableRepositoryLayout({
        ...value,
        layout: {
          ...value.layout,
          panels: {
            graph: { id: "graph", component: "graph", params: { path } },
          },
        },
      }),
    ).toBeNull()
  })

  test("rejects layouts from another version", () => {
    expect(usableRepositoryLayout({ ...storedLayout(), version: 2 })).toBeNull()
  })

  test("accepts a graph tab on a linked worktree", () => {
    expect(
      usableRepositoryLayout(
        storedLayout({
          name: "git-nav-feature",
          path: "/projects/git-nav-feature",
        }),
      ),
    ).not.toBeNull()
  })

  test("rejects a grid root that Dockview cannot restore", () => {
    const value = storedLayout()
    expect(
      usableRepositoryLayout({
        ...value,
        layout: { ...value.layout, grid: { ...value.layout.grid, root: {} } },
      }),
    ).toBeNull()
  })

  test("accepts a diff scoped to a sibling worktree", () => {
    const value = storedLayout()
    expect(
      usableRepositoryLayout({
        ...value,
        layout: {
          ...value.layout,
          panels: {
            ...value.layout.panels,
            diff: serializedPanel("diff", "diff", {
              baseRef: "HEAD",
              headRef: ":worktree",
              name: "git-nav",
              path: "/projects/git-nav-feature",
            }),
          },
        },
      }),
    ).not.toBeNull()
  })

  test("keeps a diff against the empty tree", async () => {
    const value = storedLayout()
    const layout = usableRepositoryLayout({
      ...value,
      layout: {
        ...value.layout,
        panels: {
          ...value.layout.panels,
          diff: serializedPanel("diff", "diff", {
            baseRef: EMPTY_TREE_REF,
            headRef: "HEAD",
            name: "git-nav",
            path,
          }),
        },
      },
    })
    const revisions: string[] = []

    expect(
      await unresolvablePanelIds(layout!, async (_, revision) => {
        revisions.push(revision)
      }),
    ).toEqual([])
    expect(revisions).toEqual([":worktree", "HEAD"])
  })

  test("accepts a working tree tab and rejects preferences it cannot read back", () => {
    const value = storedLayout()
    const withWorkingTree = (params: Record<string, unknown>) => ({
      ...value,
      layout: {
        ...value.layout,
        panels: {
          ...value.layout.panels,
          tree: serializedPanel("tree", "working-tree", {
            name: "git-nav",
            path: "/projects/git-nav-feature",
            ...params,
          }),
        },
      },
    })
    expect(
      usableRepositoryLayout(
        withWorkingTree({
          selectedFilePath: "src/main.rs",
          userPreferences: { fileTreeOpen: false, mode: "unified", wrap: true },
        }),
      ),
    ).not.toBeNull()
    expect(
      usableRepositoryLayout(
        withWorkingTree({ userPreferences: { hideViewed: true } }),
      ),
    ).toBeNull()
    for (const draft of [
      {},
      { message: "Draft commit\n\nDetails", amend: true },
      { message: "", amend: false },
      { message: "Draft commit" },
      { amend: true },
      {
        message: "Original commit",
        amend: true,
        amendHeadSha: "abc",
        amendBranch: "main",
        amendHeadMessage: "Original commit",
      },
      {
        amend: true,
        amendHeadSha: "abc",
        amendBranch: null,
        amendHeadMessage: null,
      },
      { amendHeadSha: null },
    ]) {
      const restored = usableRepositoryLayout(withWorkingTree(draft))
      expect(restored).not.toBeNull()
      expect(restored?.panels.tree.params).toMatchObject(draft)
    }
    for (const draft of [
      { message: null },
      { message: 123 },
      { amend: "true" },
      { amend: 1 },
      { amendHeadSha: 123 },
      { amendBranch: true },
      { amendHeadMessage: [] },
    ]) {
      expect(usableRepositoryLayout(withWorkingTree(draft))).toBeNull()
    }
  })

  test("drops a working tree tab whose worktree is gone", async () => {
    const value = storedLayout()
    const layout = usableRepositoryLayout({
      ...value,
      layout: {
        ...value.layout,
        panels: {
          ...value.layout.panels,
          tree: serializedPanel("tree", "working-tree", {
            name: "git-nav",
            path: "/projects/removed",
          }),
        },
      },
    })
    const revisions: [string, string][] = []
    expect(
      await unresolvablePanelIds(layout!, async (panelPath, revision) => {
        revisions.push([panelPath, revision])
        if (panelPath === "/projects/removed") {
          throw new Error("no such worktree")
        }
      }),
    ).toEqual(["tree"])
    expect(revisions).toEqual([
      [path, ":worktree"],
      ["/projects/removed", ":worktree"],
    ])
  })

  test("identifies only panels with unresolvable persisted revisions", async () => {
    const value = storedLayout({ selectedCommitHashes: ["abc"] })
    const layout = usableRepositoryLayout({
      ...value,
      layout: {
        ...value.layout,
        panels: {
          ...value.layout.panels,
          diff: serializedPanel("diff", "diff", {
            baseRef: "main",
            headRef: "feature",
            mergeBase: true,
            name: "git-nav",
            path: "/projects/git-nav-feature",
          }),
        },
      },
    })
    const revisions: [string, string][] = []
    expect(
      await unresolvablePanelIds(layout!, async (panelPath, revision) => {
        revisions.push([panelPath, revision])
        if (revision === "feature") {
          throw new Error("deleted")
        }
      }),
    ).toEqual(["diff"])
    expect(revisions).toEqual([
      [path, ":worktree"],
      ["/projects/git-nav-feature", "main"],
      ["/projects/git-nav-feature", "feature"],
    ])
  })

  test("keeps a graph panel when its persisted selection no longer resolves", async () => {
    const layout = usableRepositoryLayout(
      storedLayout({ selectedCommitHashes: ["deleted-a", "deleted-b"] }),
    )
    const revisions: [string, string][] = []

    expect(
      await unresolvablePanelIds(layout!, async (panelPath, revision) => {
        revisions.push([panelPath, revision])
        if (revision !== ":worktree") {
          throw new Error("deleted")
        }
      }),
    ).toEqual([])
    expect(revisions).toEqual([[path, ":worktree"]])
  })

  test("drops a graph tab whose worktree is gone", async () => {
    const layout = usableRepositoryLayout(
      storedLayout({ name: "removed", path: "/projects/removed" }),
    )
    const revisions: [string, string][] = []

    expect(
      await unresolvablePanelIds(layout!, async (panelPath, revision) => {
        revisions.push([panelPath, revision])
        throw new Error("no such worktree")
      }),
    ).toEqual(["graph"])
    expect(revisions).toEqual([["/projects/removed", ":worktree"]])
  })

  test("rejects an invalid persisted merge-base mode", () => {
    const value = storedLayout()
    expect(
      usableRepositoryLayout({
        ...value,
        layout: {
          ...value.layout,
          panels: {
            graph: serializedPanel("graph", "diff", {
              baseRef: "main",
              headRef: "feature",
              mergeBase: "yes",
              name: "git-nav",
              path,
            }),
          },
        },
      }),
    ).toBeNull()
  })

  test("validates all persisted preference fields", () => {
    expect(
      usableRepositoryLayout(
        storedLayout({ userPreferences: { columnWidths: { subject: 300 } } }),
      ),
    ).not.toBeNull()
    expect(
      usableRepositoryLayout(
        storedLayout({ userPreferences: { columnWidths: { subject: -1 } } }),
      ),
    ).toBeNull()
    expect(
      usableRepositoryLayout(storedLayout({ columnWidths: { subject: 300 } })),
    ).toBeNull()
    expect(
      usableRepositoryLayout(
        storedLayout({ userPreferences: { collapseUnmarked: false } }),
      ),
    ).not.toBeNull()
    expect(
      usableRepositoryLayout(
        storedLayout({ userPreferences: { collapseUnmarked: "no" } }),
      ),
    ).toBeNull()
    expect(
      usableRepositoryLayout(
        storedLayout({ userPreferences: { detailsExpanded: true } }),
      ),
    ).not.toBeNull()
    expect(
      usableRepositoryLayout(
        storedLayout({ userPreferences: { detailsExpanded: "yes" } }),
      ),
    ).toBeNull()

    const value = storedLayout()
    expect(
      usableRepositoryLayout({
        ...value,
        layout: {
          ...value.layout,
          panels: {
            diff: serializedPanel("diff", "diff", {
              baseLabel: "Base subject",
              baseRef: "a".repeat(40),
              headLabel: "Stash changes",
              headRef: "b".repeat(40),
              name: "git-nav",
              path,
              selectedFilePath: "src/index.ts",
              userPreferences: {
                fileTreeOpen: true,
                hideViewed: true,
                ignoreWhitespace: true,
                mode: "unified",
                wrap: true,
              },
            }),
          },
        },
      }),
    ).not.toBeNull()
    expect(
      usableRepositoryLayout({
        ...value,
        layout: {
          ...value.layout,
          panels: {
            diff: serializedPanel("diff", "diff", {
              baseRef: "main",
              headRef: "feature",
              name: "git-nav",
              path,
              userPreferences: { wrap: "yes" },
            }),
          },
        },
      }),
    ).toBeNull()
    expect(
      usableRepositoryLayout({
        ...value,
        layout: {
          ...value.layout,
          panels: {
            diff: serializedPanel("diff", "diff", {
              headRef: "feature",
              name: "git-nav",
              path,
            }),
          },
        },
      }),
    ).toBeNull()
    expect(
      usableRepositoryLayout({
        ...value,
        layout: {
          ...value.layout,
          panels: {
            diff: serializedPanel("diff", "diff", {
              baseRef: "main",
              headRef: "feature",
              mode: "split",
              name: "git-nav",
              path,
            }),
          },
        },
      }),
    ).toBeNull()
  })
})

function event<T>() {
  const listeners = new Set<(value: T) => void>()
  return {
    event(listener: (value: T) => void) {
      listeners.add(listener)
      return { dispose: () => listeners.delete(listener) }
    },
    fire(value: T) {
      listeners.forEach((listener) => listener(value))
    },
  }
}

describe("repositoryLayoutSaveScheduler", () => {
  test("drops a pending save on dispose without capturing the layout", async () => {
    let captures = 0
    let saves = 0
    const scheduler = repositoryLayoutSaveScheduler(
      () => {
        captures++
        return {}
      },
      async () => {
        saves++
      },
      () => undefined,
    )

    scheduler.schedule()
    scheduler.dispose()
    scheduler.dispose()
    await scheduler.flush()

    expect({ captures, saves }).toEqual({ captures: 0, saves: 0 })
  })

  test("captures the final layout before disposal while an earlier save exceeds the close bound", async () => {
    const layout = { panels: { draft: { message: "first" } } }
    const saved: string[] = []
    let finishSave = () => {}
    let current = true
    const scheduler = repositoryLayoutSaveScheduler(
      () => (current ? layout : null),
      async (snapshot) => {
        saved.push(snapshot.panels.draft.message)
        if (saved.length === 1) {
          await new Promise<void>((resolve) => {
            finishSave = resolve
          })
        }
      },
      () => undefined,
    )
    scheduler.schedule()
    await closeRepositoryWindowAfterSaving(
      { preventDefault() {} },
      scheduler.flush,
      async () => {
        layout.panels.draft.message = "edited during handoff"
        void scheduler.flush()
        scheduler.dispose()
        current = false
        layout.panels.draft.message = "disposed"
      },
      0,
    )
    expect(saved).toEqual(["first"])
    finishSave()
    await scheduler.flush()
    expect(saved).toEqual(["first", "edited during handoff"])
  })

  test("captures changes on unmount before a buffered layout event arrives", async () => {
    let message = "saved"
    const saved: string[] = []
    const scheduler = repositoryLayoutSaveScheduler(
      () => ({ message }),
      async (snapshot) => {
        saved.push(snapshot.message)
      },
      () => undefined,
    )
    await scheduler.flush()
    message = "last edit"
    void scheduler.flush()
    scheduler.dispose()
    await scheduler.flush()
    expect(saved).toEqual(["saved", "last edit"])
  })

  test("leaves a pending or failed restore untouched through StrictMode cleanup and remount", async () => {
    const saved: string[] = []
    for (const outcome of ["pending", "failed", "restored"] as const) {
      let current = true
      const restore = repositoryLayoutRestoreController(() =>
        scheduler.schedule(),
      )
      const scheduler = repositoryLayoutSaveScheduler(
        () => (current && restore.canSave ? { layout: "restored" } : null),
        async (snapshot) => {
          saved.push(snapshot.layout)
        },
        () => undefined,
      )
      if (outcome !== "pending") restore[outcome](() => undefined)
      void scheduler.flush()
      current = false
      scheduler.dispose()
      scheduler.schedule()
      await scheduler.flush()
    }
    expect(saved).toEqual(["restored"])
  })

  test("lets a window close await the pending save", async () => {
    let finishSave = () => undefined
    let saved = false
    const scheduler = repositoryLayoutSaveScheduler(
      () => ({}),
      () =>
        new Promise<void>((resolve) => {
          finishSave = () => {
            saved = true
            resolve()
          }
        }),
      () => undefined,
    )

    scheduler.schedule()
    const closing = scheduler.flush()
    await Promise.resolve()
    expect(saved).toBe(false)

    finishSave()
    await closing
    expect(saved).toBe(true)
  })

  test("handles a failed save", async () => {
    const errors: unknown[] = []
    const scheduler = repositoryLayoutSaveScheduler(
      () => ({}),
      async () => {
        throw new Error("disk full")
      },
      (error) => errors.push(error),
    )

    scheduler.schedule()
    await scheduler.flush()

    expect(errors).toHaveLength(1)
    expect(String(errors[0])).toContain("disk full")
  })

  test("saves the snapshot even after the dockview stops being current", async () => {
    let current = true
    let saves = 0
    const scheduler = repositoryLayoutSaveScheduler(
      () => (current ? {} : null),
      async () => {
        saves++
      },
      () => undefined,
    )

    scheduler.schedule()
    void scheduler.flush()
    scheduler.dispose()
    current = false
    await scheduler.flush()

    expect(saves).toBe(1)
  })

  test("starts a keepalive save synchronously on pagehide", async () => {
    const keepalive: (boolean | undefined)[] = []
    const scheduler = repositoryLayoutSaveScheduler(
      () => ({}),
      async (_, value) => {
        keepalive.push(value)
      },
      () => undefined,
    )
    const target = new EventTarget()
    const unlisten = listenForRepositoryLayoutPageHide(
      target,
      scheduler.flushOnPageHide,
    )

    scheduler.schedule()
    target.dispatchEvent(new Event("pagehide"))
    expect(keepalive).toEqual([true])
    await scheduler.flush()

    unlisten()
    scheduler.schedule()
    target.dispatchEvent(new Event("pagehide"))
    expect(keepalive).toEqual([true])
    scheduler.dispose()
    await scheduler.flush()
  })

  test("pagehide supersedes queued snapshots and keeps the latest snapshot after resuming", async () => {
    let layout = "A"
    let persisted = ""
    let finishSave = () => {}
    const writes: string[] = []
    const scheduler = repositoryLayoutSaveScheduler(
      () => ({ layout }),
      async (snapshot) => {
        persisted = snapshot.layout
        writes.push(persisted)
        if (writes.length === 1)
          await new Promise<void>((resolve) => {
            finishSave = resolve
          })
      },
      () => undefined,
    )
    void scheduler.flush()
    await Promise.resolve()
    layout = "B"
    void scheduler.flush()
    layout = "C"
    scheduler.flushOnPageHide()
    expect(persisted).toBe("C")
    finishSave()
    await scheduler.flush()
    await scheduler.flush()
    expect(writes).toEqual(["A", "C"])
    expect(persisted).toBe("C")
    layout = "D"
    await scheduler.flush()
    expect(persisted).toBe("D")
  })

  test("reissues an in-flight save with keepalive on pagehide", async () => {
    let finishSave = () => {}
    const keepalive: (boolean | undefined)[] = []
    const scheduler = repositoryLayoutSaveScheduler(
      () => ({}),
      (_, value) => {
        keepalive.push(value)
        return value ?
            Promise.resolve()
          : new Promise<void>((resolve) => {
              finishSave = resolve
            })
      },
      () => undefined,
    )

    scheduler.schedule()
    void scheduler.flush()
    await Promise.resolve()
    expect(keepalive).toEqual([undefined])

    scheduler.flushOnPageHide()
    expect(keepalive).toEqual([undefined, true])

    finishSave()
    await scheduler.flush()
  })

  test("saves parameter updates through Dockview's layout change event", async () => {
    const layoutChanges = event<void>()
    let parameters = 0
    let saves = 0
    const scheduler = repositoryLayoutSaveScheduler(
      () => ({ parameters }),
      async () => {
        saves++
      },
      () => undefined,
    )
    const restore = repositoryLayoutRestoreController(scheduler.schedule)
    const subscription = layoutChanges.event(restore.changed)
    const panel = {
      api: {
        updateParameters: () => {
          parameters++
          layoutChanges.fire()
        },
      },
    }

    restore.restored(() => undefined)
    await scheduler.flush()
    panel.api.updateParameters()
    await scheduler.flush()

    expect(saves).toBe(2)
    subscription.dispose()
  })
})

describe("repository window close", () => {
  test("flushes a pending save before destroying the window", async () => {
    let finishSave = () => {}
    let prevented = false
    let destroyed = false
    const closing = closeRepositoryWindowAfterSaving(
      {
        preventDefault: () => {
          prevented = true
        },
      },
      () =>
        new Promise<void>((resolve) => {
          finishSave = resolve
        }),
      async () => {
        destroyed = true
      },
    )

    await Promise.resolve()
    expect(prevented).toBe(true)
    expect(destroyed).toBe(false)

    finishSave()
    await closing
    expect(destroyed).toBe(true)
  })

  test("destroys the window when saving does not finish", async () => {
    let destroyed = false

    await closeRepositoryWindowAfterSaving(
      { preventDefault: () => undefined },
      () => new Promise<void>(() => undefined),
      async () => {
        destroyed = true
      },
      0,
    )

    expect(destroyed).toBe(true)
  })

  test("grants destroy permission to every window that can register the close handler", () => {
    const capability = JSON.parse(
      readFileSync(
        new URL("../../src-tauri/capabilities/default.json", import.meta.url),
        "utf8",
      ),
    )

    expect(capability.windows).toContain("main")
    expect(capability.windows).toContain("window-*")
    expect(capability.permissions).toContain("core:window:allow-destroy")
    expect(capability.permissions).toContain("core:window:allow-set-title")
  })
})

describe("repositoryLayoutRestoreController", () => {
  test("keeps the empty state hidden until restoration or fallback finishes", () => {
    for (const outcome of ["restored", "failed"] as const) {
      let hidden = true
      let applied = false
      const restore = repositoryLayoutRestoreController(
        () => undefined,
        () => {
          expect(applied).toBe(true)
          hidden = false
        },
      )

      restore.changed()
      expect(hidden).toBe(true)
      expect(restore.pending).toBe(true)
      restore[outcome](() => {
        expect(hidden).toBe(true)
        applied = true
      })
      expect(hidden).toBe(false)
      expect(restore.pending).toBe(false)
    }
  })

  test("lets an early user action cancel restore while this and later changes keep saving", () => {
    let saves = 0
    let hidden = true
    const state = { layout: "user" }
    const restore = repositoryLayoutRestoreController(
      () => saves++,
      () => {
        hidden = false
      },
    )

    expect(restore.userAction()).toBe(true)
    expect(hidden).toBe(false)
    restore.changed()

    expect(
      restore.restored(() => {
        state.layout = "stored"
      }),
    ).toBe(false)
    restore.changed()
    expect(state.layout).toBe("user")
    expect(saves).toBe(2)
  })

  test("never saves a fallback or later changes after a failed read", () => {
    let saves = 0
    let layout = ""
    const restore = repositoryLayoutRestoreController(() => saves++)

    expect(
      restore.failed(() => {
        layout = "fallback"
      }),
    ).toBe(true)
    restore.changed()

    expect(layout).toBe("fallback")
    expect(saves).toBe(0)
  })

  test("falls back without saving when applying a stored layout fails", () => {
    let saves = 0
    let fallback = false
    let hidden = true
    const restore = repositoryLayoutRestoreController(
      () => saves++,
      () => {
        hidden = false
      },
    )

    expect(() =>
      restore.restored(() => {
        throw new Error("invalid layout")
      }),
    ).toThrow("invalid layout")
    expect(hidden).toBe(true)
    expect(
      restore.failed(() => {
        fallback = true
      }),
    ).toBe(true)
    restore.changed()

    expect(fallback).toBe(true)
    expect(hidden).toBe(false)
    expect(saves).toBe(0)
  })

  test("settles even when adding the failure fallback throws", () => {
    let settled = false
    const restore = repositoryLayoutRestoreController(
      () => undefined,
      () => {
        settled = true
      },
    )
    expect(() =>
      restore.failed(() => {
        throw new Error("fallback failed")
      }),
    ).toThrow("fallback failed")
    expect(settled).toBe(true)
  })
})

function restorableContainer(ids: string[], activeId?: string) {
  let active = activeId
  const restoredPanels = ids.map((id) => ({
    id,
    api: {
      setActive: () => {
        active = id
      },
    },
  }))
  const panels: typeof restoredPanels = []
  return {
    panels,
    get activePanel() {
      return panels.find((panel) => panel.id === active)
    },
    fromJSON() {
      panels.push(...restoredPanels)
    },
    getPanel(id: string) {
      return panels.find((panel) => panel.id === id)
    },
    removePanel(panel: (typeof panels)[number]) {
      panels.splice(panels.indexOf(panel), 1)
      if (active === panel.id) {
        active = undefined
      }
    },
  }
}

describe("restoreRepositoryLayout", () => {
  test("keeps resolvable panels and activates a remaining panel after pruning", () => {
    const value = storedLayout()
    const container = restorableContainer(["graph", "diff", "other"], "diff")

    expect(
      restoreRepositoryLayout(container, usableRepositoryLayout(value)!, [
        "diff",
      ]),
    ).toBe(true)
    expect(container.panels.map((panel) => panel.id)).toEqual([
      "graph",
      "other",
    ])
    expect(container.activePanel?.id).toBe("graph")
  })

  test("reports when every restored panel was pruned", () => {
    const value = storedLayout()
    const container = restorableContainer(["graph", "diff"], "graph")

    expect(
      restoreRepositoryLayout(container, usableRepositoryLayout(value)!, [
        "graph",
        "diff",
      ]),
    ).toBe(false)
    expect(container.panels).toEqual([])
  })
})
