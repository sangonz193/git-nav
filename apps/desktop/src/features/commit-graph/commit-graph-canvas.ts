import {
  GRAPH_GUTTER,
  GRAPH_WIDTH,
  LANE_WIDTH,
  laneColor,
  parentEdgeColor,
  startsLane,
  type Commit,
} from "./commit-graph"
import {
  isRunHeader,
  layoutRowHeight,
  RUN_SPLIT,
  type GraphLayout,
  type GraphRow,
} from "./commit-graph-view"

// Unpushed work keeps the colour of the branch it belongs to and gives up some of its weight instead.
const UNPUSHED_ALPHA = 0.45
// A collapsed run stands for commits that are not drawn, so the lines touching those commits are broken rather than solid.
const COLLAPSED_DASH = [2, 3]
// Fading each stroke on its own would darken every place two of them overlap, so they are collected on one
// layer at full strength and that layer is faded once.
let unpushedLayer: HTMLCanvasElement | null = null

type SquashMergeEdge = {
  branchLane: number
  branchY: number
  isLocal: boolean
  targetLane: number
  targetY: number
}

export type CommitGraphDrawing = {
  canvas: HTMLCanvasElement
  commits: Commit[]
  items: { index: number; start: number }[]
  layout: GraphLayout
  pixelRatio: number
  top: number
  height: number
  rows: GraphRow[] | null
  squashMergeEdges: SquashMergeEdge[]
  unpushed?: Set<string>
  unpushedLanes?: number[]
  width?: number
  laneWidth?: number
}

function unpushedContext(
  pixelWidth: number,
  pixelHeight: number,
  ratio: number,
  width: number,
  height: number,
) {
  unpushedLayer ??= document.createElement("canvas")
  if (
    unpushedLayer.width !== pixelWidth ||
    unpushedLayer.height !== pixelHeight
  ) {
    unpushedLayer.width = pixelWidth
    unpushedLayer.height = pixelHeight
  }
  const context = unpushedLayer.getContext("2d")
  if (!context) {
    return null
  }
  context.setTransform(ratio, 0, 0, ratio, 0, 0)
  context.clearRect(0, 0, width, height)
  context.lineCap = "round"
  return context
}

export function drawCommitGraph({
  canvas,
  commits,
  items,
  layout,
  pixelRatio: ratio,
  top,
  height,
  rows,
  squashMergeEdges,
  unpushed,
  unpushedLanes,
  width = GRAPH_WIDTH,
  laneWidth = LANE_WIDTH,
}: CommitGraphDrawing) {
  const rowHeight = (row: number) => layoutRowHeight(layout, row)
  const pixelHeight = Math.max(1, Math.ceil(height * ratio))
  const pixelWidth = Math.ceil(width * ratio)
  const laneScale = laneWidth / LANE_WIDTH
  const compact = laneWidth < LANE_WIDTH
  // A half-pixel offset puts both edges of the 1px strokes on pixel boundaries at 1x.
  const gutter = GRAPH_GUTTER * laneScale - (compact ? 0.5 : 0)
  const laneX = (lane: number) => gutter + lane * laneWidth
  const dotRadius = compact ? 3.5 : 4

  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth
    canvas.height = pixelHeight
    canvas.style.width = `${width}px`
    canvas.style.height = `${height}px`
  }
  const context = canvas.getContext("2d")
  if (!context) {
    return
  }

  context.setTransform(ratio, 0, 0, ratio, 0, 0)
  context.clearRect(0, 0, width, height)
  context.lineCap = "round"

  const local = unpushedContext(pixelWidth, pixelHeight, ratio, width, height)
  let hasLocal = false
  const layerFor = (isLocal: boolean) => {
    hasLocal ||= isLocal && Boolean(local)
    return isLocal && local ? local : context
  }

  const layers = [context, local].filter((layer) => layer !== null)
  for (const layer of layers) {
    layer.lineWidth = 1.5 * laneScale
    layer.setLineDash([3, 4])
  }
  for (const {
    branchLane,
    branchY: branchStart,
    isLocal,
    targetLane,
    targetY: targetStart,
  } of squashMergeEdges) {
    const branchY = branchStart - top
    const targetY = targetStart - top
    if (Math.max(branchY, targetY) < 0 || Math.min(branchY, targetY) > height) {
      continue
    }
    const branchX = laneX(branchLane)
    const targetX = laneX(targetLane)
    const middleY = (branchY + targetY) / 2
    // The edge belongs to the branch that was squashed away, so it carries that branch's weight.
    const layer = layerFor(isLocal)
    layer.strokeStyle = laneColor(branchLane)
    layer.beginPath()
    layer.moveTo(branchX, branchY)
    layer.bezierCurveTo(branchX, middleY, targetX, middleY, targetX, targetY)
    layer.stroke()
  }
  for (const layer of layers) {
    layer.setLineDash([])
    layer.lineWidth = 2 * laneScale
  }

  for (const item of items) {
    const row = rows?.[item.index]
    const commitIndex = row ? row.index : item.index
    const commit = commits[commitIndex]
    if (!commit || (rows && !row) || isRunHeader(row)) {
      continue
    }

    const rowTop = item.start - top
    const startX = laneX(commit.lane)
    const isLocal = unpushed?.has(commit.hash) ?? false

    if (row && row.hidden > 0) {
      const splitY = rowTop + RUN_SPLIT
      const footY = rowTop + rowHeight(item.index)
      const localLanes = unpushedLanes?.[commitIndex] ?? 0
      for (let lane = 0; lane < 31; lane += 1) {
        if (!(row.lanes & (1 << lane))) {
          continue
        }
        const target = layerFor(Boolean(localLanes & (1 << lane)))
        const x = laneX(lane)
        target.setLineDash(
          (row.folded ?? 0) & (1 << lane) ? COLLAPSED_DASH : [],
        )
        target.strokeStyle = laneColor(lane)
        target.beginPath()
        target.moveTo(x, splitY)
        target.lineTo(x, footY)
        target.stroke()
        target.setLineDash([])
      }
      const lastIndex = commitIndex + row.hidden - 1
      const middleY = (splitY + footY) / 2
      for (const { from, merge, opens, to } of row.joins ?? []) {
        const branchLane = opens ? to : from
        const branchLanes =
          unpushedLanes?.[opens ? lastIndex : commitIndex - 1] ?? 0
        const target = layerFor(
          merge === undefined ?
            branchLane < 31 && Boolean(branchLanes & (1 << branchLane))
          : (unpushed?.has(commits[merge].hash) ?? false),
        )
        const fromX = laneX(from)
        const toX = laneX(to)
        target.setLineDash(COLLAPSED_DASH)
        target.strokeStyle = laneColor(branchLane)
        target.beginPath()
        target.moveTo(fromX, splitY)
        target.bezierCurveTo(fromX, middleY, toX, middleY, toX, footY)
        target.stroke()
        target.setLineDash([])
      }
      continue
    }

    // The header of a revealed run sits between two commits that are next to each other in the history, so
    // the lines joining them are drawn straight through it.
    const aboveHeader = rows !== null && isRunHeader(rows[item.index - 1])
    const belowHeader = rows !== null && isRunHeader(rows[item.index + 1])
    const aboveRun =
      (rows?.[item.index - (aboveHeader ? 2 : 1)]?.hidden ?? 0) > 0
    const belowRun = (rows?.[item.index + 1]?.hidden ?? 0) > 0
    const startY = rowTop + rowHeight(item.index) / 2
    const rowBottom = rowTop + rowHeight(item.index)
    const topY =
      rowTop -
      (aboveHeader ? rowHeight(item.index - 1) : 0) -
      (aboveRun ? 0 : rowHeight(item.index - (aboveHeader ? 2 : 1)) / 2)
    const endY =
      belowRun ?
        rowBottom + RUN_SPLIT
      : rowBottom +
        (belowHeader ? rowHeight(item.index + 1) : 0) +
        rowHeight(item.index + (belowHeader ? 2 : 1)) / 2
    const topMiddleY = (topY + startY) / 2
    const bottomMiddleY = (startY + endY) / 2

    const previousCommit = commits[commitIndex - 1]
    const previousActiveLanes = previousCommit?.activeLanes ?? []

    const previousLanes = unpushedLanes?.[commitIndex - 1] ?? 0
    for (let lane = 0; lane < previousActiveLanes.length; lane += 1) {
      if (!previousActiveLanes[lane]) {
        continue
      }
      const incoming = commit.incomingLanes.includes(lane)
      // The last commit of a run draws nothing, so the row under it carries every line that commit left.
      if (
        !aboveRun &&
        (!incoming || startsLane(commits, commitIndex - 1, lane))
      ) {
        continue
      }
      const target = layerFor(Boolean(previousLanes & (1 << lane)))
      const x = laneX(lane)
      target.strokeStyle = laneColor(lane)
      target.beginPath()
      target.moveTo(x, topY)
      if (incoming && x !== startX) {
        target.bezierCurveTo(x, topMiddleY, startX, topMiddleY, startX, startY)
      } else {
        target.lineTo(x, startY)
      }
      target.stroke()
    }

    const activeLanes = unpushedLanes?.[commitIndex] ?? 0
    // The first commit of a run has no place to be joined at, so the lines heading for it run straight down.
    const nextCommit = belowRun ? undefined : commits[commitIndex + 1]
    for (let lane = 0; lane < commit.activeLanes.length; lane += 1) {
      if (
        !commit.activeLanes[lane] ||
        startsLane(commits, commitIndex, lane) ||
        nextCommit?.incomingLanes.includes(lane)
      ) {
        continue
      }
      const target = layerFor(Boolean(activeLanes & (1 << lane)))
      const x = laneX(lane)
      target.strokeStyle = laneColor(lane)
      target.beginPath()
      target.moveTo(x, startY)
      target.lineTo(x, endY)
      target.stroke()
    }

    const own = layerFor(isLocal)
    for (const [index, parentLane] of commit.parentLanes.entries()) {
      const endLane =
        nextCommit?.incomingLanes.includes(parentLane) ?
          nextCommit.lane
        : parentLane
      const endX = laneX(endLane)
      own.strokeStyle = parentEdgeColor(commit, index, endLane)
      own.beginPath()
      own.moveTo(startX, startY)
      if (startX === endX) {
        own.lineTo(endX, endY)
      } else {
        own.bezierCurveTo(
          startX,
          bottomMiddleY,
          endX,
          bottomMiddleY,
          endX,
          endY,
        )
      }
      own.stroke()
    }

    own.fillStyle = laneColor(commit.lane)
    own.beginPath()
    own.arc(startX, startY, dotRadius, 0, Math.PI * 2)
    own.fill()

    // The canvas sits above the rows, so punching the centre out lets the row background read through as a hollow node.
    if (isLocal) {
      own.save()
      own.globalCompositeOperation = "destination-out"
      own.beginPath()
      own.arc(startX, startY, 2, 0, Math.PI * 2)
      own.fill()
      own.restore()
    }
  }

  if (local && hasLocal) {
    context.globalAlpha = UNPUSHED_ALPHA
    context.drawImage(local.canvas, 0, 0, width, height)
    context.globalAlpha = 1
  }
}
