import { expect, test } from "bun:test"

import { GRAPH_GUTTER, LANE_WIDTH, type Commit } from "./commit-graph"
import { drawCommitGraph, type CommitGraphDrawing } from "./commit-graph-canvas"
import {
  appendGraphRows,
  graphLayout,
  layoutCommitY,
  rowIndexOfCommit,
  type GraphRow,
} from "./commit-graph-view"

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
    avatarUrl: null,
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

  const layout = graphLayout(commits, rows, () => true)
  try {
    drawCommitGraph({
      canvas,
      commits,
      height: layout.at(-1)!,
      items: (rows ?? commits).map((_, index) => ({
        index,
        start: layout[index],
      })),
      layout,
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
      laneWidth: LANE_WIDTH / 2,
      width: 75,
      squashMergeEdges: [
        {
          branchLane: 9,
          branchY: 78,
          isLocal: false,
          targetLane: 0,
          targetY: 26,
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
    { command: "moveTo", values: [sourceX, 78] },
    {
      command: "bezierCurveTo",
      values: [sourceX, 104, targetX, 104, targetX, 130],
    },
  ]
  expect(
    paths.filter((path) => JSON.stringify(path) === JSON.stringify(mergeEdge)),
  ).toHaveLength(1)
  expect(paths).not.toContainEqual([
    { command: "moveTo", values: [targetX, 78] },
    { command: "lineTo", values: [targetX, 130] },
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
    { command: "moveTo", values: [x, 26] },
    { command: "lineTo", values: [x, 78] },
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
      { command: "moveTo", values: [mainX, 26] },
      { command: "lineTo", values: [mainX, 60] },
    ],
    [
      { command: "moveTo", values: [mainX, 26] },
      {
        command: "bezierCurveTo",
        values: [mainX, 43, branchX, 43, branchX, 60],
      },
    ],
    [
      { command: "moveTo", values: [mainX, 60] },
      { command: "lineTo", values: [mainX, 84] },
    ],
    [
      { command: "moveTo", values: [branchX, 60] },
      { command: "lineTo", values: [branchX, 84] },
    ],
    [
      { command: "moveTo", values: [mainX, 84] },
      { command: "lineTo", values: [mainX, 110] },
    ],
    [
      { command: "moveTo", values: [branchX, 84] },
      { command: "lineTo", values: [branchX, 110] },
    ],
    [
      { command: "moveTo", values: [mainX, 110] },
      { command: "lineTo", values: [mainX, 152] },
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
    { command: "moveTo", values: [GRAPH_GUTTER, 60] },
    { command: "lineTo", values: [GRAPH_GUTTER, 84] },
  ]
  const folded = [
    { command: "moveTo", values: [GRAPH_GUTTER + LANE_WIDTH, 60] },
    { command: "lineTo", values: [GRAPH_GUTTER + LANE_WIDTH, 84] },
  ]
  expect(paths).toContainEqual(passing)
  expect(dashed).not.toContainEqual(passing)
  expect(dashed).toContainEqual(folded)
})

test("draws a line that ends inside a collapsed run down to the run's split", () => {
  const commits = [
    commit({
      hash: "tip",
      refs: ["refs/heads/main"],
      parentLanes: [0],
      activeLanes: [true],
    }),
    commit({
      hash: "hidden",
      incomingLanes: [0],
      parentLanes: [0],
      activeLanes: [true],
    }),
    commit({ hash: "root", incomingLanes: [0] }),
  ]
  const { rows } = appendGraphRows(
    null,
    commits,
    (commit) => commit.refs.length > 0,
    () => false,
  )

  const { dashed, paths } = strokesFor(commits, rows)
  expect(paths).toEqual([
    [
      { command: "moveTo", values: [GRAPH_GUTTER, 26] },
      { command: "lineTo", values: [GRAPH_GUTTER, 60] },
    ],
  ])
  expect(dashed).toEqual([])
})

test("draws a line crossing a collapsed run past its lane mask down to the run's split", () => {
  const activeLanes = Array.from(
    { length: 32 },
    (_, lane) => lane === 0 || lane === 31,
  )
  const commits = [
    commit({
      hash: "above",
      refs: ["refs/heads/main"],
      parentLanes: [0],
      activeLanes,
    }),
    commit({
      hash: "hidden",
      incomingLanes: [0],
      parentLanes: [0],
      activeLanes,
    }),
    commit({
      hash: "below",
      refs: ["refs/heads/below"],
      incomingLanes: [0],
      activeLanes,
    }),
  ]
  const { rows } = appendGraphRows(
    null,
    commits,
    (commit) => commit.refs.length > 0,
    () => false,
  )

  const { dashed, paths } = strokesFor(commits, rows)
  const x = GRAPH_GUTTER + 31 * LANE_WIDTH
  expect(paths.filter((path) => path[0]?.values[0] === x)).toEqual([
    [
      { command: "moveTo", values: [x, 26] },
      { command: "lineTo", values: [x, 60] },
    ],
    [
      { command: "moveTo", values: [x, 84] },
      { command: "lineTo", values: [x, 110] },
    ],
    [
      { command: "moveTo", values: [x, 110] },
      { command: "lineTo", values: [x, 152] },
    ],
  ])
  expect(dashed).toContainEqual([
    { command: "moveTo", values: [GRAPH_GUTTER, 60] },
    { command: "lineTo", values: [GRAPH_GUTTER, 84] },
  ])
})

test("meets a squash merge edge on a folded commit with the run's join at the split", () => {
  const commits = [
    commit({
      hash: "squash",
      refs: ["refs/heads/main"],
      parentLanes: [0],
      activeLanes: [true, true],
    }),
    commit({
      hash: "feature",
      lane: 1,
      incomingLanes: [1],
      parentLanes: [0],
      activeLanes: [true],
    }),
    commit({ hash: "base", refs: ["refs/heads/base"], incomingLanes: [0] }),
  ]
  const { rows } = appendGraphRows(
    null,
    commits,
    (commit) => commit.refs.length > 0,
    () => false,
  )
  const layout = graphLayout(commits, rows, () => true)
  const commitY = (index: number) =>
    layoutCommitY(layout, rows, rowIndexOfCommit(rows, index))

  const { dashed, paths } = strokesFor(commits, rows, [], {
    squashMergeEdges: [
      {
        branchLane: 1,
        branchY: commitY(1),
        isLocal: false,
        targetLane: 0,
        targetY: commitY(0),
      },
    ],
  })

  const mainX = GRAPH_GUTTER
  const branchX = GRAPH_GUTTER + LANE_WIDTH
  expect(dashed).toContainEqual([
    { command: "moveTo", values: [branchX, 60] },
    { command: "bezierCurveTo", values: [branchX, 43, mainX, 43, mainX, 26] },
  ])
  expect(dashed).toContainEqual([
    { command: "moveTo", values: [branchX, 60] },
    { command: "bezierCurveTo", values: [branchX, 72, mainX, 72, mainX, 84] },
  ])
  expect(paths).toContainEqual([
    { command: "moveTo", values: [branchX, 26] },
    { command: "lineTo", values: [branchX, 60] },
  ])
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
      { command: "moveTo", values: [mainX, 26] },
      { command: "lineTo", values: [mainX, 110] },
    ],
    [
      { command: "moveTo", values: [branchX, 26] },
      { command: "lineTo", values: [branchX, 110] },
    ],
    [
      { command: "moveTo", values: [mainX, 110] },
      { command: "lineTo", values: [mainX, 152] },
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
    { command: "moveTo", values: [mainX, 60] },
    { command: "bezierCurveTo", values: [mainX, 72, branchX, 72, branchX, 84] },
  ])
  expect(paths).toContainEqual([
    { command: "moveTo", values: [branchX, 84] },
    { command: "lineTo", values: [branchX, 110] },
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
    { command: "moveTo", values: [branchX, 60] },
    { command: "bezierCurveTo", values: [branchX, 72, mainX, 72, mainX, 84] },
  ])
  expect(paths).not.toContainEqual([
    { command: "moveTo", values: [branchX, 60] },
    { command: "lineTo", values: [branchX, 84] },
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
    { command: "moveTo", values: [branchX, 60] },
    { command: "lineTo", values: [branchX, 84] },
  ]
  const mergeEdge = [
    { command: "moveTo", values: [mainX, 60] },
    { command: "bezierCurveTo", values: [mainX, 72, branchX, 72, branchX, 84] },
  ]
  const pushed = draw()
  expect(pushed.paths).toContainEqual(passing)
  expect(pushed.dashed).not.toContainEqual(passing)
  expect(pushed.dashed).toContainEqual([
    { command: "moveTo", values: [mainX, 60] },
    { command: "lineTo", values: [mainX, 84] },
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
      { command: "moveTo", values: [GRAPH_GUTTER + lane * LANE_WIDTH, 8] },
      {
        command: "bezierCurveTo",
        values: [
          GRAPH_GUTTER + lane * LANE_WIDTH,
          20,
          GRAPH_GUTTER,
          20,
          GRAPH_GUTTER,
          32,
        ],
      },
    ])
  },
)
