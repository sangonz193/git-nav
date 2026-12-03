import { describe, expect, mock, test } from "bun:test"
import { Orientation, type SerializedDockview } from "dockview-react"

import { compactLayout, expandedLayout } from "./compact-layout"

type Group = { id: string; views: string[]; activeView?: string }

function leaf(group: Group, size = 100) {
  return { type: "leaf" as const, data: group, size }
}

function layout(
  root: SerializedDockview["grid"]["root"],
  ids: string[],
  activeGroup?: string,
) {
  const panels = Object.fromEntries(
    ids.map((id) => [id, { id, contentComponent: "graph", title: id }]),
  )
  return {
    grid: {
      root,
      width: 800,
      height: 600,
      orientation: Orientation.HORIZONTAL,
    },
    panels,
    activeGroup,
  }
}

function branch(...children: SerializedDockview["grid"]["root"][]) {
  return { type: "branch" as const, data: children, size: 600 }
}

const saved = layout(
  branch(
    leaf({ id: "left", views: ["a", "b"], activeView: "b" }),
    branch(
      leaf({ id: "top", views: ["c"], activeView: "c" }),
      leaf({ id: "bottom", views: ["d"], activeView: "d" }),
    ),
  ),
  ["a", "b", "c", "d"],
  "top",
)

function compact(views: string[], activeView = views[0]) {
  return layout(branch(leaf({ id: "only", views, activeView })), views, "only")
}

describe("expandedLayout", () => {
  test("puts the saved split back when the same tabs are open", () => {
    const result = expandedLayout(saved, compact(["c", "a", "b", "d"]), "b")
    expect(result.grid.root).toEqual(saved.grid.root)
    expect(result.activeGroup).toBe("left")
  })

  test("keeps the compact tab order within each restored group", () => {
    const result = expandedLayout(saved, compact(["b", "d", "a", "c"]), "c")
    expect(result.grid.root).toMatchObject({
      data: [{ data: { views: ["b", "a"], activeView: "b" } }, {}],
    })
  })

  test("drops tabs closed while compact, and groups left with none", () => {
    const result = expandedLayout(saved, compact(["a", "b", "c"]), "a")
    expect(result.grid.root).toEqual(
      branch(
        leaf({ id: "left", views: ["a", "b"], activeView: "a" }),
        branch(leaf({ id: "top", views: ["c"], activeView: "c" })),
      ),
    )
    expect(Object.keys(result.panels).sort()).toEqual(["a", "b", "c"])
  })

  test("moves the active view of a group whose active tab was closed", () => {
    const result = expandedLayout(saved, compact(["a", "c", "d"]), "c")
    expect(result.grid.root).toMatchObject({
      data: [{ data: { views: ["a"], activeView: "a" } }, {}],
    })
  })

  test("adds tabs opened while compact to the group that was active", () => {
    const result = expandedLayout(
      saved,
      compact(["a", "e", "b", "c", "d", "f"], "f"),
      "f",
    )
    expect(result.grid.root).toMatchObject({
      data: [
        {},
        { data: [{ data: { views: ["e", "c", "f"], activeView: "f" } }, {}] },
      ],
    })
    expect(result.activeGroup).toBe("top")
  })

  test("restores floating windows and prunes closed tabs from both floating formats", () => {
    const position = { left: 10, top: 20, width: 300, height: 200 }
    const floating = {
      ...saved,
      floatingGroups: [
        { position, data: { id: "float", views: ["e", "f"], activeView: "f" } },
        { position, grid: compact(["g"]).grid },
        { position, data: { id: "closed", views: ["h"] } },
      ],
    }
    for (const views of [
      ["a", "e", "g"],
      ["e", "g"],
    ]) {
      const result = expandedLayout(floating, compact(views), "g")
      expect(result.activeGroup).toBe("only")
      expect(result.floatingGroups).toEqual([
        { position, data: { id: "float", views: ["e"], activeView: "e" } },
        floating.floatingGroups[1],
      ])
      expect(result.grid.root).toEqual(
        branch(
          ...(views.includes("a") ?
            [leaf({ id: "left", views: ["a"], activeView: "a" })]
          : []),
        ),
      )
    }
  })

  test("keeps the compact layout once every saved tab is closed", () => {
    const current = compact(["x"])
    expect(expandedLayout(saved, current, "x")).toBe(current)
  })
})

function compactableApi() {
  const a = { id: "a", api: { moveTo: mock() } }
  const b = { id: "b", api: { moveTo: mock() } }
  const c = { id: "c", api: { moveTo: mock(), setActive: mock() } }
  const d = { id: "d", api: { moveTo: mock() } }
  const location = { type: "grid" }
  const top = { api: { location }, panels: [c] }
  const toJSON = mock(() => saved)
  const fromJSON = mock()
  const api = {
    activeGroup: top,
    activePanel: c,
    fromJSON,
    groups: [
      { api: { location }, panels: [a, b] },
      top,
      { api: { location: { type: "floating" } }, panels: [d] },
    ],
    toJSON,
  } as unknown as Parameters<ReturnType<typeof compactLayout>["compact"]>[0]
  return { a, b, c, d, top, api, toJSON, fromJSON }
}

describe("compactLayout", () => {
  test("compacts into the active group once and keeps the active panel", () => {
    const { a, b, c, d, top, api, toJSON } = compactableApi()
    const controller = compactLayout()

    controller.compact(api)
    controller.compact(api)

    expect(controller.active).toBe(true)
    expect(toJSON).toHaveBeenCalledTimes(1)
    for (const panel of [a, b, d]) {
      expect(panel.api.moveTo).toHaveBeenCalledTimes(1)
      expect(panel.api.moveTo).toHaveBeenCalledWith({ group: top })
    }
    expect(c.api.moveTo).not.toHaveBeenCalled()
    expect(c.api.setActive).toHaveBeenCalledTimes(1)
  })

  test("snapshots the saved split with current tabs while compact", () => {
    const { api, toJSON, fromJSON } = compactableApi()
    const controller = compactLayout()
    expect(controller.snapshot(api)).toBe(saved)

    controller.compact(api)
    const current = compact(["a", "c", "d", "new"], "c")
    toJSON.mockReturnValue(current)

    expect(controller.snapshot(api)).toMatchObject({
      grid: {
        root: branch(
          leaf({ id: "left", views: ["a"], activeView: "a" }),
          branch(
            leaf({ id: "top", views: ["c", "new"], activeView: "c" }),
            leaf({ id: "bottom", views: ["d"], activeView: "d" }),
          ),
        ),
      },
      panels: current.panels,
      activeGroup: "top",
    })
    expect(controller.active).toBe(true)
    expect(fromJSON).not.toHaveBeenCalled()
  })

  test("expands with panel reuse and restores a tab opened while compact", () => {
    const { api, toJSON, fromJSON } = compactableApi()
    const controller = compactLayout()
    controller.compact(api)
    const current = compact(["c", "a", "b", "d", "new"], "c")
    toJSON.mockReturnValue(current)

    controller.expand(api)
    controller.expand(api)

    expect(controller.active).toBe(false)
    expect(fromJSON).toHaveBeenCalledTimes(1)
    expect(fromJSON).toHaveBeenCalledWith(
      {
        grid: {
          ...saved.grid,
          root: branch(
            leaf({ id: "left", views: ["a", "b"], activeView: "b" }),
            branch(
              leaf({ id: "top", views: ["c", "new"], activeView: "c" }),
              leaf({ id: "bottom", views: ["d"], activeView: "d" }),
            ),
          ),
        },
        panels: current.panels,
        activeGroup: "top",
      },
      { reuseExistingPanels: true },
    )
  })
})
