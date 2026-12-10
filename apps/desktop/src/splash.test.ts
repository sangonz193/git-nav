import { expect, test } from "bun:test"
import { Window } from "happy-dom"

const html = await Bun.file(new URL("../index.html", import.meta.url)).text()

function loadSplash({
  android = true,
  installed = true,
  standalone = true,
  prefersColorScheme = "light",
} = {}) {
  const window = new Window({
    url: `https://git-nav.test/${installed ? "?installed" : ""}`,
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
  window.document.write(html)
  return window
}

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
