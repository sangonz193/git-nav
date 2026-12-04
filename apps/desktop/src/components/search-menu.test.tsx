import { expect, mock, test } from "bun:test"
import { type HTMLButtonElement, Window } from "happy-dom"
import { act, type ComponentProps } from "react"
import { createRoot } from "react-dom/client"

import { TooltipProvider } from "@workspace/shadcn/components/tooltip"
import { SearchMenu } from "./search-menu"

async function withMenu(
  props: Partial<ComponentProps<typeof SearchMenu>>,
  run: (
    window: Window,
    reopen: () => Promise<void>,
    renderMenu: () => Promise<void>,
  ) => Promise<void>,
) {
  const window = new Window()
  const globals = {
    window,
    document: window.document,
    CustomEvent: window.CustomEvent,
    Event: window.Event,
    HTMLElement: window.HTMLElement,
    ResizeObserver: window.ResizeObserver,
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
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
  const container = window.document.createElement("div")
  window.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const icon = () => null
  const renderMenu = async () =>
    act(() =>
      root.render(
        <TooltipProvider>
          <SearchMenu
            activeIndex={0}
            inputLabel="Find a ref"
            items={[
              { detail: "", icon, key: "main", label: "main" },
              { detail: "", icon, key: "topic", label: "topic" },
            ]}
            onActiveIndexChange={() => {}}
            onClose={() => {}}
            onHighlight={() => {}}
            onQueryChange={() => {}}
            onSelect={() => {}}
            placeholder="Find a ref"
            query=""
            {...props}
          />
        </TooltipProvider>,
      ),
    )
  try {
    await renderMenu()
    await run(
      window,
      async () => {
        await act(() => root.render(null))
        await renderMenu()
      },
      renderMenu,
    )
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
}

test("hover leaves the active row highlighted", async () => {
  await withMenu({}, async (window) => {
    const [main, topic] = window.document.querySelectorAll("[cmdk-item]")
    await act(() => {
      topic.dispatchEvent(
        new window.PointerEvent("pointermove", { bubbles: true }),
      )
    })
    expect(main.getAttribute("aria-selected")).toBe("true")
    expect(topic.getAttribute("aria-selected")).toBe("false")
  })
})

test("Enter on a focused action button allows its native activation", async () => {
  const onSelect = mock()
  const onAction = mock()
  const icon = () => null
  const items = [
    {
      detail: "",
      icon,
      key: "topic",
      label: "topic",
      action: {
        hint: "Compare topic",
        icon,
        label: "Compare",
        onSelect: onAction,
      },
    },
  ]
  await withMenu({ items, onSelect }, async (window) => {
    const button = window.document.querySelector<HTMLButtonElement>(
      '[aria-label="Compare topic"]',
    )!
    await act(() => button.focus())
    expect(window.document.activeElement).toBe(button)
    const enter = new window.KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "Enter",
    })
    await act(() => {
      button.dispatchEvent(enter)
      // Happy DOM does not synthesize the button's click after Enter.
      if (!enter.defaultPrevented) button.click()
    })
    expect(enter.defaultPrevented).toBe(false)
    expect(onAction).toHaveBeenCalledTimes(1)
    expect(onSelect).not.toHaveBeenCalled()
  })
})

test("reopening and typing highlight the first result without navigating", async () => {
  const onHighlight = mock()
  const onSelect = mock()
  const props = {
    activeIndex: 1,
    query: "t",
    onActiveIndexChange(index: number) {
      props.activeIndex = index
    },
    onHighlight,
    onSelect,
  }
  await withMenu(props, async (window, reopen, renderMenu) => {
    props.activeIndex = 1
    await reopen()
    expect(props.activeIndex).toBe(0)
    await renderMenu()
    const [first, second] = window.document.querySelectorAll("[cmdk-item]")
    expect(first.getAttribute("aria-selected")).toBe("true")
    props.activeIndex = 1
    await renderMenu()
    expect(second.getAttribute("aria-selected")).toBe("true")
    props.query = "to"
    await renderMenu()
    expect(props.activeIndex).toBe(0)
    expect(first.getAttribute("aria-selected")).toBe("true")
    expect(onHighlight).not.toHaveBeenCalled()
    expect(onSelect).not.toHaveBeenCalled()
  })
})

test("Home and End keep native cursor movement in the search field", async () => {
  await withMenu({}, async (window) => {
    const field = window.document.querySelector("input")!
    await act(() => field.focus())
    const propagated = mock()
    window.addEventListener("keydown", propagated)
    for (const key of ["Home", "End"]) {
      const event = new window.KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key,
      })
      await act(() => {
        field.dispatchEvent(event)
      })
      expect(event.defaultPrevented).toBe(false)
      expect(propagated).not.toHaveBeenCalled()
    }
  })
})

test("the search field shows the match count and can close the menu", async () => {
  const onClose = mock()
  const props = { query: "", onClose }
  await withMenu(props, async (window, _reopen, renderMenu) => {
    expect(window.document.body.textContent).toContain("1/2")
    props.query = "t"
    await renderMenu()
    expect(window.document.body.textContent).toContain("1/2")
    const close = window.document.querySelector(
      'button[aria-label="Close search"]',
    )!
    await act(() => {
      close.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
