import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"

import { TooltipProvider } from "@workspace/shadcn/components/tooltip"
import { ShowSidebarControls } from "./sidebar-toggle"
import { SidebarToggleContext } from "./sidebar-toggle-context"

describe("hidden sidebar controls", () => {
  test("shows only the toggle, leaving sharing and the application menu in the sidebar", () => {
    const markup = renderToStaticMarkup(
      <TooltipProvider>
        <SidebarToggleContext.Provider
          value={{ collapsed: true, isMobile: false, toggle() {} }}
        >
          <ShowSidebarControls className="mr-1" />
        </SidebarToggleContext.Provider>
      </TooltipProvider>,
    )

    expect(markup).toContain('aria-label="Show sidebar"')
    expect(markup).not.toContain('aria-label="Application menu"')
    expect(markup).toContain('class="flex items-center gap-0.5 mr-1"')
  })

  test("leaves controls in the sidebar when it is visible", () => {
    expect(
      renderToStaticMarkup(
        <SidebarToggleContext.Provider
          value={{ collapsed: false, isMobile: false, toggle() {} }}
        >
          <ShowSidebarControls />
        </SidebarToggleContext.Provider>,
      ),
    ).toBe("")
  })

  test("keeps the toggle on a narrow screen, where the sidebar opens over the content", () => {
    expect(
      renderToStaticMarkup(
        <TooltipProvider>
          <SidebarToggleContext.Provider
            value={{ collapsed: false, isMobile: true, toggle() {} }}
          >
            <ShowSidebarControls />
          </SidebarToggleContext.Provider>
        </TooltipProvider>,
      ),
    ).toContain('aria-label="Show sidebar"')
  })

  test("renders nothing outside a workspace", () => {
    expect(renderToStaticMarkup(<ShowSidebarControls />)).toBe("")
  })
})
