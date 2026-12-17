import { afterEach, describe, expect, test } from "bun:test"
import { Window } from "happy-dom"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"

import {
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  sidebarKeyboardWidth,
  useSidebar,
} from "./use-sidebar"

const storageDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  "localStorage",
)

afterEach(() => {
  if (storageDescriptor) {
    Object.defineProperty(globalThis, "localStorage", storageDescriptor)
  } else {
    Reflect.deleteProperty(globalThis, "localStorage")
  }
})

function SidebarState() {
  const { collapsed, width } = useSidebar()
  return <div data-collapsed={collapsed} data-width={width} />
}

function storedSidebar(width: string | null, collapsed = "false") {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) =>
        key.endsWith("sidebar-width") ? width : collapsed,
    },
  })
  return renderToStaticMarkup(<SidebarState />)
}

describe("sidebar storage", () => {
  test("uses defaults when accessing storage is blocked", () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("Storage blocked")
      },
    })
    const markup = renderToStaticMarkup(<SidebarState />)
    expect(markup).toContain(`data-width="${SIDEBAR_DEFAULT_WIDTH}"`)
    expect(markup).toContain('data-collapsed="false"')
  })

  test("uses defaults when reading storage is blocked", () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem() {
          throw new Error("Storage blocked")
        },
      },
    })
    const markup = renderToStaticMarkup(<SidebarState />)
    expect(markup).toContain(`data-width="${SIDEBAR_DEFAULT_WIDTH}"`)
    expect(markup).toContain('data-collapsed="false"')
  })

  test("restores and clamps stored widths", () => {
    expect(storedSidebar("320", "true")).toContain('data-width="320"')
    expect(storedSidebar("320", "true")).toContain('data-collapsed="true"')
    expect(storedSidebar("100")).toContain(`data-width="${SIDEBAR_MIN_WIDTH}"`)
    expect(storedSidebar("900")).toContain(`data-width="${SIDEBAR_MAX_WIDTH}"`)
    for (const width of [null, "0", "-1", "invalid"]) {
      expect(storedSidebar(width)).toContain(
        `data-width="${SIDEBAR_DEFAULT_WIDTH}"`,
      )
    }
  })
})

describe("sidebar handle keyboard", () => {
  test("leaves a hidden sidebar hidden on ArrowLeft", () => {
    expect(sidebarKeyboardWidth("ArrowLeft", true, 240)).toBeNull()
    expect(sidebarKeyboardWidth("ArrowRight", true, 240)).toBe(
      SIDEBAR_MIN_WIDTH,
    )
  })

  test("resizes a visible sidebar and leaves other keys alone", () => {
    expect(sidebarKeyboardWidth("ArrowLeft", false, 240)).toBe(224)
    expect(sidebarKeyboardWidth("ArrowRight", false, 240)).toBe(256)
    expect(sidebarKeyboardWidth("ArrowLeft", false, SIDEBAR_MIN_WIDTH)).toBe(
      SIDEBAR_MIN_WIDTH,
    )
    expect(sidebarKeyboardWidth("Enter", false, 240)).toBeNull()
  })
})

test("the sidebar uses the 768px breakpoint on first render and after resizing", async () => {
  const window = new Window()
  window.happyDOM.setViewport({ width: 767 })
  const globals = {
    window,
    document: window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const previous = Object.keys(globals).map(
    (name) =>
      [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value,
    })
  }
  const root = createRoot(window.document.body as unknown as HTMLElement)
  const renders: boolean[] = []
  function SidebarMobileState() {
    const { isMobile } = useSidebar()
    renders.push(isMobile)
    return <div data-mobile={isMobile} />
  }
  const mobile = () =>
    window.document.querySelector("[data-mobile]")?.getAttribute("data-mobile")
  try {
    await act(() => root.render(<SidebarMobileState />))
    expect(renders[0]).toBe(true)

    await act(() => window.happyDOM.setViewport({ width: 766 }))
    await act(() => window.happyDOM.setViewport({ width: 768 }))
    expect(mobile()).toBe("false")

    await act(() => window.happyDOM.setViewport({ width: 767 }))
    expect(mobile()).toBe("true")
  } finally {
    await act(() => root.unmount())
    await window.happyDOM.close()
    for (const [name, descriptor] of previous) {
      if (descriptor) {
        Object.defineProperty(globalThis, name, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, name)
      }
    }
  }
})
