import { describe, expect, test } from "bun:test"
import { Window } from "happy-dom"

import {
  ownsHorizontalSwipe,
  sidebarSwipeIntent,
  sidebarSwipeOpen,
  sidebarSwipeProgress,
  sidebarSwipeVelocity,
} from "./use-sidebar-swipe"

test("horizontal gestures yield to touch-action none and scrollable content", async () => {
  const window = new Window()
  const globals = {
    Element: window.Element,
    getComputedStyle: window.getComputedStyle.bind(window),
  }
  const previous = Object.keys(globals).map(
    (name) =>
      [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { configurable: true, value })
  }
  try {
    const control = window.document.createElement("div")
    const child = window.document.createElement("span")
    control.append(child)
    window.document.body.append(control)
    const path = [child, control, window.document] as unknown as EventTarget[]

    child.style.touchAction = "none"
    expect(ownsHorizontalSwipe(path, false)).toBe(true)

    child.style.touchAction = "auto"
    control.style.touchAction = "none"
    expect(ownsHorizontalSwipe(path, false)).toBe(true)
    expect(ownsHorizontalSwipe(path, true)).toBe(false)

    control.style.touchAction = "pan-x"
    expect(ownsHorizontalSwipe(path, false)).toBe(false)

    control.style.overflowX = "auto"
    Object.defineProperties(control, {
      clientWidth: { value: 100 },
      scrollWidth: { value: 250 },
    })
    expect(ownsHorizontalSwipe(path, false)).toBe(false)
    expect(ownsHorizontalSwipe(path, true)).toBe(true)
    control.scrollLeft = 50
    expect(ownsHorizontalSwipe(path, false)).toBe(true)
  } finally {
    for (const [name, descriptor] of previous) {
      if (descriptor) {
        Object.defineProperty(globalThis, name, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, name)
      }
    }
    await window.happyDOM.close()
  }
})

describe("sidebar swipe intent", () => {
  test("waits for a clearly horizontal move in the direction of travel", () => {
    expect(sidebarSwipeIntent(11, 0, false)).toBe("wait")
    expect(sidebarSwipeIntent(18, 12, false)).toBe("wait")
    expect(sidebarSwipeIntent(18, 11, false)).toBe("drag")
    expect(sidebarSwipeIntent(-18, 11, true)).toBe("drag")
  })

  test("ignores mostly vertical swipes and swipes in the wrong direction", () => {
    expect(sidebarSwipeIntent(12, -24, false)).toBe("ignore")
    expect(sidebarSwipeIntent(-12, 24, true)).toBe("ignore")
    expect(sidebarSwipeIntent(-18, 0, false)).toBe("ignore")
    expect(sidebarSwipeIntent(18, 0, true)).toBe("ignore")
  })
})

test("sidebar swipe progress follows travel in both directions and clamps to the sheet width", () => {
  expect(sidebarSwipeProgress(60, 240, false)).toBe(0.25)
  expect(sidebarSwipeProgress(-60, 240, true)).toBe(0.75)
  expect(sidebarSwipeProgress(300, 240, false)).toBe(1)
  expect(sidebarSwipeProgress(-300, 240, true)).toBe(0)
  expect(sidebarSwipeProgress(-10, 240, false)).toBe(0)
  expect(sidebarSwipeProgress(10, 240, true)).toBe(1)
})

test("a slow swipe settles back unless it travels past half the sheet width", () => {
  expect(sidebarSwipeOpen(0.5, 0.2, false)).toBe(false)
  expect(sidebarSwipeOpen(0.51, 0.2, false)).toBe(true)
  expect(sidebarSwipeOpen(0.5, -0.2, true)).toBe(true)
  expect(sidebarSwipeOpen(0.49, -0.2, true)).toBe(false)
})

test("a fast flick commits before halfway when it goes in the intended direction", () => {
  expect(sidebarSwipeOpen(0.2, 0.5, false)).toBe(true)
  expect(sidebarSwipeOpen(0.2, -0.5, false)).toBe(false)
  expect(sidebarSwipeOpen(0.8, -0.5, true)).toBe(false)
  expect(sidebarSwipeOpen(0.8, 0.5, true)).toBe(true)
})

test("flick velocity uses recent signed travel and expires after a pause", () => {
  const samples = [
    { x: 220, time: 0 },
    { x: 160, time: 100 },
    { x: 120, time: 140 },
  ]
  expect(sidebarSwipeVelocity(samples, { x: 120, time: 160 })).toBeCloseTo(
    -0.67,
  )
  expect(sidebarSwipeVelocity(samples, { x: 120, time: 230 })).toBe(0)
  expect(sidebarSwipeVelocity(samples, { x: 120, time: 140 })).toBe(-1)
})
