import { expect, test } from "bun:test"
import { Window } from "happy-dom"
import { createServer } from "vite"

import { appConfig } from "../vite"
import type { MacosTitlebarState } from "./lib/appearance"

const index = await Bun.file(new URL("../index.html", import.meta.url)).text()

async function transformHtml(mode: string) {
  const server = await createServer({
    ...appConfig(),
    cacheDir: "node_modules/.vite-test",
    configFile: false,
    mode,
    logLevel: "silent",
    server: { middlewareMode: true, ws: false, watch: null },
  })
  try {
    return await server.transformIndexHtml("/index.html", index)
  } finally {
    await server.close()
  }
}

const html = {
  production: await transformHtml("production"),
  demo: await transformHtml("demo"),
}

function loadSplash({
  android = true,
  installed = true,
  standalone = true,
  prefersColorScheme = "light",
  mode = "production",
  search = "",
  initializationScript = "",
} = {}) {
  const params = new URLSearchParams(search)
  if (installed) params.set("installed", "")
  const window = new Window({
    url: `https://git-nav.test/?${params}`,
    settings: {
      enableJavaScriptEvaluation: true,
      disableJavaScriptFileLoading: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      navigator: { userAgent: android ? "Android" : "Macintosh" },
      device: { prefersColorScheme },
    },
  })
  const matchMedia = window.matchMedia.bind(window)
  window.matchMedia = (query) =>
    matchMedia(
      query === "(display-mode: standalone)" ?
        standalone ? "all"
        : "not all"
      : query,
    )
  window.eval(initializationScript)
  window.document.write(mode === "demo" ? html.demo : html.production)
  return window
}

test.each(["production", "demo"])(
  "%s starts with an inline classic script in the head",
  async (mode) => {
    const window = loadSplash({ mode })
    try {
      const { head } = window.document
      expect(head.firstElementChild?.getAttribute("charset")).toBe("UTF-8")
      const bootstrap = head.firstElementChild?.nextElementSibling
      expect(bootstrap?.localName).toBe("script")
      expect(bootstrap?.textContent).toContain("prefers-color-scheme")
      for (const attribute of ["type", "src", "async", "defer"]) {
        expect(bootstrap?.hasAttribute(attribute)).toBe(false)
      }
    } finally {
      await window.happyDOM.close()
    }
  },
)

function themeColor(window: Window) {
  return [...window.document.querySelectorAll("meta")].find((meta) => {
    const media = meta.getAttribute("media")
    return (
      meta.name === "theme-color" &&
      (!media || window.matchMedia(media).matches)
    )
  })?.content
}

test.each([
  ["light", "#fafafa"],
  ["dark", "#070707"],
])(
  "restores the %s theme color when the installed splash is removed",
  async (prefersColorScheme, color) => {
    const window = loadSplash({ prefersColorScheme })
    try {
      await window.happyDOM.waitUntilComplete()
      expect(themeColor(window)).toBe("#131313")

      window.document.getElementById("splash")?.remove()
      await window.happyDOM.waitUntilComplete()
      expect(themeColor(window)).toBe(color)
    } finally {
      await window.happyDOM.close()
    }
  },
)

test.each([
  ["an Android browser tab", { standalone: false }],
  ["a desktop PWA", { android: false }],
  ["an installed reload", { installed: false }],
])("keeps the system theme color for %s", async (_launch, options) => {
  const window = loadSplash(options)
  try {
    expect(themeColor(window)).toBe("#fafafa")
  } finally {
    await window.happyDOM.close()
  }
})

function expectTheme(window: Window, theme: "light" | "dark") {
  const root = window.document.documentElement
  expect(root.classList.contains(theme)).toBe(true)
  expect(root.classList.contains(theme === "dark" ? "light" : "dark")).toBe(
    false,
  )
  expect(window.getComputedStyle(root).colorScheme).toBe(theme)
}

test.each([
  ["demo", "translucent", true],
  ["production", "translucent=false", true],
  ["demo", "", false],
])("%s sets translucency from ?%s", async (mode, search, translucent) => {
  const window = loadSplash({ mode, search })
  try {
    expect(
      window.document.documentElement.hasAttribute("data-translucent"),
    ).toBe(translucent)
  } finally {
    await window.happyDOM.close()
  }
})

test.each([
  ["light", "oklch(1 0 0)", "oklch(0.205 0 0)", "oklch(0.985 0 0)"],
  ["dark", "oklch(0.185 0 0)", "oklch(0.922 0 0)", "oklch(0.205 0 0)"],
] as const)(
  "keeps the %s splash mark readable over a transparent backdrop",
  async (prefersColorScheme, surface, markColor, glyphColor) => {
    for (const translucent of [false, true]) {
      const window = loadSplash({
        installed: false,
        mode: "demo",
        prefersColorScheme,
        search: translucent ? "translucent" : "",
      })
      try {
        const { document } = window
        const root = document.documentElement
        expectTheme(window, prefersColorScheme)
        const style = window.getComputedStyle(root)
        expect(style.getPropertyValue("--splash-surface")).toBe(surface)
        expect(style.getPropertyValue("--splash-mark")).toBe(markColor)
        expect(style.getPropertyValue("--splash-glyph")).toBe(glyphColor)
        // Happy DOM reads the OKLCH tokens but does not resolve them on background-color.
        root.style.setProperty("--splash-surface", "red")
        const splash = document.getElementById("splash")!
        expect(window.getComputedStyle(splash).backgroundColor).toBe(
          translucent ? "transparent" : "red",
        )
        if (translucent) {
          for (const element of [root, document.body]) {
            expect(window.getComputedStyle(element).backgroundColor).toBe(
              "transparent",
            )
          }
        }
        root.classList.toggle("dark", prefersColorScheme === "light")
        expect(window.getComputedStyle(root).colorScheme).toBe(
          prefersColorScheme,
        )
      } finally {
        await window.happyDOM.close()
      }
    }
  },
)

test.each(["light", "dark"])(
  "defines the selection tint in the %s translucent theme",
  async (prefersColorScheme) => {
    const window = loadSplash({ prefersColorScheme, search: "translucent" })
    try {
      const { document } = window
      const style = document.createElement("style")
      style.textContent = await Bun.file(
        new URL("./App.css", import.meta.url),
      ).text()
      document.head.append(style)
      const root = document.documentElement
      const foreground = prefersColorScheme === "dark" ? "white" : "black"
      root.style.setProperty("--foreground", foreground)
      for (const token of [
        "--accent",
        "--muted",
        "--secondary",
        "--sidebar-accent",
      ]) {
        expect(window.getComputedStyle(root).getPropertyValue(token)).toBe(
          `color-mix(in oklch, ${foreground} 12%, transparent)`,
        )
      }
    } finally {
      await window.happyDOM.close()
    }
  },
)

test("native windows can set translucency before the splash", async () => {
  const window = loadSplash({
    initializationScript: "window.__GIT_NAV_TRANSLUCENT__ = true",
  })
  try {
    expect(
      window.document.documentElement.hasAttribute("data-translucent"),
    ).toBe(true)
  } finally {
    await window.happyDOM.close()
  }
})

const macosWindow = "window.__GIT_NAV_MACOS_TITLEBAR__ = true"

function nativeTitlebarState(zoom: number, fullscreen: boolean) {
  const state = { zoom, fullscreen } satisfies MacosTitlebarState
  return `window.__GIT_NAV_TITLEBAR_STATE__ = ${JSON.stringify(state)}`
}

test.each([
  ["production", "", false],
  ["production", "window.__GIT_NAV_TRANSLUCENT__ = true", false],
  ["demo", macosWindow, false],
  ["production", macosWindow, true],
])(
  "%s splash creates a drag strip only for a native macOS window",
  async (mode, initializationScript, hasStrip) => {
    const window = loadSplash({
      mode,
      initializationScript,
      search: "translucent",
    })
    try {
      const strip = window.document.querySelector("[data-tauri-drag-region]")
      expect(Boolean(strip)).toBe(hasStrip)
      expect(
        window
          .getComputedStyle(window.document.documentElement)
          .getPropertyValue("--titlebar-height"),
      ).toBe("0px")
      expect(
        window.document
          .getElementById("root")
          ?.classList.contains("pt-(--titlebar-height)"),
      ).toBe(true)
      if (strip) {
        expect(window.getComputedStyle(strip).display).toBe("none")
        expect(window.getComputedStyle(window.document.body).visibility).toBe(
          "hidden",
        )
      }
    } finally {
      await window.happyDOM.close()
    }
  },
)

test.each([false, true])(
  "applies the initial live zoom and fullscreen (%s) before showing the splash",
  async (fullscreen) => {
    const window = loadSplash({
      initializationScript: `${macosWindow}; ${nativeTitlebarState(1.6, fullscreen)}`,
    })
    try {
      const { document } = window
      const root = document.documentElement
      const strip = document.getElementById("macos-titlebar")!
      expect(window.getComputedStyle(strip).display).toBe(
        fullscreen ? "none" : "block",
      )
      expect(root.style.getPropertyValue("--titlebar-height")).toBe(
        fullscreen ? "0px" : "20px",
      )
      expect(window.getComputedStyle(document.body).visibility).not.toBe(
        "hidden",
      )

      window.eval(
        `${nativeTitlebarState(2, false)}; window.dispatchEvent(new Event("macos-titlebar-change"))`,
      )
      expect(root.style.getPropertyValue("--titlebar-height")).toBe("16px")
      expect(root.dataset.macosTitlebar).toBe("visible")

      window.eval(
        `${nativeTitlebarState(2, true)}; window.dispatchEvent(new Event("macos-titlebar-change"))`,
      )
      expect(root.dataset.macosTitlebar).toBe("fullscreen")
      expect(root.style.getPropertyValue("--titlebar-height")).toBe("0px")
    } finally {
      await window.happyDOM.close()
    }
  },
)

test.each(["demo", "production"])(
  "%s updates the theme when the color preference changes",
  async (mode) => {
    const window = loadSplash({ mode })
    try {
      expectTheme(window, "light")
      const themeChanges: string[] = []
      const root = window.document.documentElement
      window.addEventListener("themechange", () => {
        themeChanges.push(window.getComputedStyle(root).colorScheme)
      })
      for (const theme of ["dark", "light"] as const) {
        window.happyDOM.settings.device.prefersColorScheme = theme
        window.dispatchEvent(new window.Event("resize"))
        expectTheme(window, theme)
      }
      expect(themeChanges).toEqual(["dark", "light"])
    } finally {
      await window.happyDOM.close()
    }
  },
)
