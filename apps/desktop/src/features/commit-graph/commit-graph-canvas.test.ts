import { expect, test } from "bun:test"

import { GRAPH_GUTTER, LANE_WIDTH, type Commit } from "./commit-graph"
import { drawCommitGraph, type CommitGraphDrawing } from "./commit-graph-canvas"
import type { GraphRow } from "./commit-graph-view"

type Path = { command: string; values: number[] }

function commit(overrides: Partial<Commit>): Commit {
  return {
    hash: "commit",
    parents: [],
    author: "Ada",
    date: "2026-01-01T00:00:00Z",
    refs: [],
    subject: "commit",
    lane: 0,
    parentLanes: [],
    laneCount: 1,
    incomingLanes: [],
    activeLanes: [],
    ...overrides,
  }
}

function strokesFor(
  commits: Commit[],
  rows: GraphRow[] | null = null,
  unpushedLanes: number[] = [],
  drawing: Partial<CommitGraphDrawing> = {},
) {
  const dots: number[][] = []
  const paths: Path[][] = []
  const dashed: Path[][] = []
  const strokeWidths: number[] = []
  let path: Path[] = []
  let dash: number[] = []
  const context = {
    lineWidth: 0,
    beginPath() {
      path = []
    },
    moveTo(...values: number[]) {
      path.push({ command: "moveTo", values })
    },
    lineTo(...values: number[]) {
      path.push({ command: "lineTo", values })
    },
    bezierCurveTo(...values: number[]) {
      path.push({ command: "bezierCurveTo", values })
    },
    drawImage() {
      paths.push([{ command: "drawImage", values: [] }])
    },
    arc(x: number, y: number, radius: number) {
      dots.push([x, y, radius])
    },
    clearRect() {},
    fill() {},
    restore() {},
    save() {},
    setLineDash(segments: number[]) {
      dash = segments
    },
    setTransform() {},
    stroke() {
      paths.push(path)
      strokeWidths.push(this.lineWidth)
      if (dash.length > 0) {
        dashed.push(path)
      }
    },
  }
  const canvas = {
    getContext: () => context,
    height: 0,
    style: {},
    width: 0,
  } as unknown as HTMLCanvasElement
  const previousDocument = globalThis.document
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { createElement: () => canvas },
  })

  try {
    drawCommitGraph({
      canvas,
      commits,
      height: (rows ?? commits).length * 32,
      items: (rows ?? commits).map((_, index) => ({
        index,
        start: index * 32,
      })),
      pixelRatio: 1,
      rows,
      top: 0,
      squashMergeEdges: [],
      unpushedLanes,
      ...drawing,
    })
  } finally {
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: previousDocument,
    })
  }

  return { dashed, dots, paths, strokeWidths }
}

function pathsFor(...args: Parameters<typeof strokesFor>) {
  return strokesFor(...args).paths
}

test("fits the tenth compact lane with pixel-aligned strokes and readable dots", () => {
  const { dashed, dots, paths, strokeWidths } = strokesFor(
    [
      commit({ hash: "target", parentLanes: [9] }),
      commit({ hash: "branch", lane: 9 }),
    ],
    null,
    [],
    {
      headerHeight: 0,
      laneWidth: LANE_WIDTH / 2,
      rowHeight: 52,
      items: [
        { index: 0, start: 0 },
        { index: 1, start: 52 },
      ],
      height: 104,
      width: 75,
      squashMergeEdges: [
        {
          branchLane: 9,
          branchRow: 1,
          isLocal: false,
          targetLane: 0,
          targetRow: 0,
        },
      ],
    },
  )

  const squash = [
    { command: "moveTo", values: [71.5, 78] },
    { command: "bezierCurveTo", values: [71.5, 52, 8.5, 52, 8.5, 26] },
  ]
  expect(paths).toEqual([
    squash,
    [
      { command: "moveTo", values: [8.5, 26] },
      { command: "bezierCurveTo", values: [8.5, 52, 71.5, 52, 71.5, 78] },
    ],
  ])
  expect(dashed).toEqual([squash])
  expect(strokeWidths).toEqual([0.75, 1])
  expect(dots).toEqual([
    [8.5, 26, 3.5],
    [71.5, 78, 3.5],
  ])
})

test("does not redraw a merge parent lane as an incoming connector", () => {
  const paths = pathsFor([
    commit({ hash: "above", lane: 1, activeLanes: [false, true, true] }),
    commit({
      hash: "merge",
      lane: 0,
      parentLanes: [0, 1],
      incomingLanes: [1, 2],
      activeLanes: [true, true],
    }),
    commit({
      hash: "branch",
      lane: 1,
      incomingLanes: [1],
      activeLanes: [true, true],
    }),
  ])

  const sourceX = GRAPH_GUTTER
  const targetX = GRAPH_GUTTER + LANE_WIDTH
  const mergeEdge = [
    { command: "moveTo", values: [sourceX, 48] },
    {
      command: "bezierCurveTo",
      values: [sourceX, 64, targetX, 64, targetX, 80],
    },
  ]
  expect(
    paths.filter((path) => JSON.stringify(path) === JSON.stringify(mergeEdge)),
  ).toHaveLength(1)
  expect(paths).not.toContainEqual([
    { command: "moveTo", values: [targetX, 48] },
    { command: "lineTo", values: [targetX, 80] },
  ])
})

test("does not redraw a newly opened lane when it continues on the same lane", () => {
  const paths = pathsFor([
    commit({
      hash: "previous",
      lane: 0,
      parentLanes: [0],
      activeLanes: [true],
    }),
    commit({ hash: "next", lane: 0, incomingLanes: [0], activeLanes: [true] }),
  ])

  const x = GRAPH_GUTTER
  const continuation = [
    { command: "moveTo", values: [x, 16] },
    { command: "lineTo", values: [x, 48] },
  ]
  expect(
    paths.filter(
      (path) => JSON.stringify(path) === JSON.stringify(continuation),
    ),
  ).toHaveLength(1)
})

test("opens a lane above a collapsed run without a second line beside it", () => {
  const paths = pathsFor(
    [
      commit({
        hash: "merge",
        lane: 0,
        parentLanes: [0, 1],
        activeLanes: [true, true],
      }),
      commit({
        hash: "hidden",
        lane: 0,
        parentLanes: [0],
        incomingLanes: [0],
        activeLanes: [true, true],
      }),
      commit({
        hash: "below",
        lane: 1,
        incomingLanes: [1],
        activeLanes: [true],
      }),
    ],
    [
      { hidden: 0, index: 0, lanes: 0 },
      { hidden: 1, index: 1, lanes: 3 },
      { hidden: 0, index: 2, lanes: 0 },
    ],
  )

  const mainX = GRAPH_GUTTER
  const branchX = GRAPH_GUTTER + LANE_WIDTH
  expect(paths).toEqual([
    [
      { command: "moveTo", values: [mainX, 16] },
      { command: "lineTo", values: [mainX, 48] },
    ],
    [
      { command: "moveTo", values: [mainX, 16] },
      {
        command: "bezierCurveTo",
        values: [mainX, 32, branchX, 32, branchX, 48],
      },
    ],
    [
      { command: "moveTo", values: [mainX, 48] },
      { command: "lineTo", values: [mainX, 64] },
    ],
    [
      { command: "moveTo", values: [branchX, 48] },
      { command: "lineTo", values: [branchX, 64] },
    ],
    [
      { command: "moveTo", values: [mainX, 64] },
      { command: "lineTo", values: [mainX, 80] },
    ],
    [
      { command: "moveTo", values: [branchX, 64] },
      { command: "lineTo", values: [branchX, 80] },
    ],
    [
      { command: "moveTo", values: [mainX, 80] },
      { command: "lineTo", values: [mainX, 112] },
    ],
  ])
})

test("breaks only the lines a collapsed run folds commits on", () => {
  const { dashed, paths } = strokesFor(
    [
      commit({ hash: "above", lane: 1, activeLanes: [true, true] }),
      commit({
        hash: "hidden",
        lane: 1,
        incomingLanes: [1],
        parentLanes: [1],
        activeLanes: [true, true],
      }),
      commit({ hash: "below", lane: 1, activeLanes: [true, true] }),
    ],
    [
      { hidden: 0, index: 0, lanes: 0 },
      { folded: 2, hidden: 1, index: 1, lanes: 3 },
      { hidden: 0, index: 2, lanes: 0 },
    ],
  )

  const passing = [
    { command: "moveTo", values: [GRAPH_GUTTER, 48] },
    { command: "lineTo", values: [GRAPH_GUTTER, 64] },
  ]
  const folded = [
    { command: "moveTo", values: [GRAPH_GUTTER + LANE_WIDTH, 48] },
    { command: "lineTo", values: [GRAPH_GUTTER + LANE_WIDTH, 64] },
  ]
  expect(paths).toContainEqual(passing)
  expect(dashed).not.toContainEqual(passing)
  expect(dashed).toContainEqual(folded)
})

test("draws straight through the header of a revealed run", () => {
  const paths = pathsFor(
    [
      commit({
        hash: "above",
        lane: 0,
        parentLanes: [0],
        activeLanes: [true, true],
      }),
      commit({
        hash: "revealed",
        lane: 1,
        incomingLanes: [1],
        activeLanes: [true],
      }),
    ],
    [
      { hidden: 0, index: 0, lanes: 0 },
      { hidden: 0, index: 1, lanes: 0, revealed: 1 },
      { hidden: 0, index: 1, lanes: 0 },
    ],
  )

  const mainX = GRAPH_GUTTER
  const branchX = GRAPH_GUTTER + LANE_WIDTH
  expect(paths).toEqual([
    [
      { command: "moveTo", values: [mainX, 16] },
      { command: "lineTo", values: [mainX, 80] },
    ],
    [
      { command: "moveTo", values: [branchX, 16] },
      { command: "lineTo", values: [branchX, 80] },
    ],
    [
      { command: "moveTo", values: [mainX, 80] },
      { command: "lineTo", values: [mainX, 112] },
    ],
  ])
})

test("joins a branch opened inside a collapsed run to the lane that merged it", () => {
  const paths = pathsFor(
    [
      commit({ hash: "above", lane: 0, parentLanes: [0], activeLanes: [true] }),
      commit({
        hash: "merge",
        lane: 0,
        parentLanes: [0, 1],
        incomingLanes: [0],
        activeLanes: [true, true],
      }),
      commit({
        hash: "branch",
        lane: 1,
        incomingLanes: [1],
        activeLanes: [true],
      }),
    ],
    [
      { hidden: 0, index: 0, lanes: 0 },
      {
        hidden: 1,
        index: 1,
        joins: [{ from: 0, opens: true, to: 1 }],
        lanes: 1,
      },
      { hidden: 0, index: 2, lanes: 0 },
    ],
  )

  const mainX = GRAPH_GUTTER
  const branchX = GRAPH_GUTTER + LANE_WIDTH
  expect(paths).toContainEqual([
    { command: "moveTo", values: [mainX, 48] },
    { command: "bezierCurveTo", values: [mainX, 56, branchX, 56, branchX, 64] },
  ])
  expect(paths).toContainEqual([
    { command: "moveTo", values: [branchX, 64] },
    { command: "lineTo", values: [branchX, 80] },
  ])
})

test("joins a branch closed inside a collapsed run to the lane it forked from", () => {
  const paths = pathsFor(
    [
      commit({ hash: "above", activeLanes: [true, true] }),
      commit({
        hash: "fork",
        incomingLanes: [0, 1],
        parentLanes: [0],
        activeLanes: [true],
      }),
      commit({ hash: "below", activeLanes: [true] }),
    ],
    [
      { hidden: 0, index: 0, lanes: 0 },
      {
        hidden: 1,
        index: 1,
        joins: [{ from: 1, opens: false, to: 0 }],
        lanes: 1,
      },
      { hidden: 0, index: 2, lanes: 0 },
    ],
  )

  const mainX = GRAPH_GUTTER
  const branchX = GRAPH_GUTTER + LANE_WIDTH
  expect(paths).toContainEqual([
    { command: "moveTo", values: [branchX, 48] },
    { command: "bezierCurveTo", values: [branchX, 56, mainX, 56, mainX, 64] },
  ])
  expect(paths).not.toContainEqual([
    { command: "moveTo", values: [branchX, 48] },
    { command: "lineTo", values: [branchX, 64] },
  ])
})

test("keeps a line merged inside a collapsed run solid and dashes the merge into it", () => {
  const draw = (unpushed?: Set<string>) =>
    strokesFor(
      [
        commit({ hash: "above", activeLanes: [true, true] }),
        commit({
          hash: "merge",
          parentLanes: [0, 1],
          incomingLanes: [0],
          activeLanes: [true, true],
        }),
        commit({ hash: "below", activeLanes: [true, true] }),
      ],
      [
        { hidden: 0, index: 0, lanes: 0 },
        {
          folded: 1,
          hidden: 1,
          index: 1,
          joins: [{ from: 0, merge: 1, opens: true, to: 1 }],
          lanes: 3,
        },
        { hidden: 0, index: 2, lanes: 0 },
      ],
      [0, 0, 0],
      { unpushed },
    )

  const mainX = GRAPH_GUTTER
  const branchX = GRAPH_GUTTER + LANE_WIDTH
  const passing = [
    { command: "moveTo", values: [branchX, 48] },
    { command: "lineTo", values: [branchX, 64] },
  ]
  const mergeEdge = [
    { command: "moveTo", values: [mainX, 48] },
    { command: "bezierCurveTo", values: [mainX, 56, branchX, 56, branchX, 64] },
  ]
  const pushed = draw()
  expect(pushed.paths).toContainEqual(passing)
  expect(pushed.dashed).not.toContainEqual(passing)
  expect(pushed.dashed).toContainEqual([
    { command: "moveTo", values: [mainX, 48] },
    { command: "lineTo", values: [mainX, 64] },
  ])
  expect(pushed.dashed).toContainEqual(mergeEdge)

  // Neither line is unpushed, so only the merge being unpushed can move its edge to the faded layer.
  const local = draw(new Set(["merge"]))
  expect(local.paths).not.toContainEqual(mergeEdge)
  expect(local.paths).toContainEqual([{ command: "drawImage", values: [] }])
})

test.each([31, 32, 33])(
  "a join on lane %i does not wrap into the unpushed mask",
  (lane) => {
    const paths = pathsFor(
      [commit({ hash: "above" }), commit({ hash: "hidden" })],
      [
        {
          hidden: 1,
          index: 1,
          joins: [{ from: lane, opens: false, to: 0 }],
          lanes: 0,
        },
      ],
      [-1, 0],
    )

    expect(paths).not.toContainEqual([{ command: "drawImage", values: [] }])
    expect(paths).toContainEqual([
      { command: "moveTo", values: [GRAPH_GUTTER + lane * LANE_WIDTH, 16] },
      {
        command: "bezierCurveTo",
        values: [
          GRAPH_GUTTER + lane * LANE_WIDTH,
          24,
          GRAPH_GUTTER,
          24,
          GRAPH_GUTTER,
          32,
        ],
      },
    ])
  },
)

test("places squash merge edges past the header the rows are drawn under", () => {
  const commits = [commit({ hash: "target" }), commit({ hash: "branch" })]
  const edge = {
    branchLane: 1,
    branchRow: 1,
    isLocal: false,
    targetLane: 0,
    targetRow: 0,
  }
  const branchX = GRAPH_GUTTER + LANE_WIDTH
  const startOf = (paths: Path[][]) =>
    paths.find(
      (path) => path[0]?.command === "moveTo" && path[0].values[0] === branchX,
    )?.[0].values[1]

  expect(
    startOf(pathsFor(commits, null, [], { squashMergeEdges: [edge] })),
  ).toBe(32 + 32 + 16)
  expect(
    startOf(
      pathsFor(commits, null, [], {
        headerHeight: 0,
        rowHeight: 52,
        squashMergeEdges: [edge],
      }),
    ),
  ).toBe(52 + 26)
})
