declare const __SPLASH_DEMO__: boolean

;(() => {
  const root = document.documentElement
  const params = new URLSearchParams(window.location.search)
  const systemTheme = window.matchMedia("(prefers-color-scheme: dark)")

  function applyTheme() {
    const theme = systemTheme.matches ? "dark" : "light"
    if (root.classList.contains(theme)) return
    root.classList.toggle("light", theme === "light")
    root.classList.toggle("dark", theme === "dark")
    window.dispatchEvent(new Event("themechange"))
  }

  applyTheme()
  root.toggleAttribute(
    "data-translucent",
    params.has("translucent") || window.__GIT_NAV_TRANSLUCENT__ === true,
  )
  if (!__SPLASH_DEMO__ && window.__GIT_NAV_MACOS_TITLEBAR__ === true) {
    root.dataset.macosTitlebar = "pending"
    const titlebarHeight = 32
    const syncTitlebar = () => {
      const state = window.__GIT_NAV_TITLEBAR_STATE__
      if (!state) return
      const height = state.fullscreen ? 0 : titlebarHeight / state.zoom
      root.style.setProperty("--titlebar-height", `${height}px`)
      root.dataset.macosTitlebar = state.fullscreen ? "fullscreen" : "visible"
    }
    window.addEventListener("macos-titlebar-change", syncTitlebar)
    syncTitlebar()
  }
  systemTheme.addEventListener("change", applyTheme)

  // Only a launch from the home screen comes in behind the system splash; a reload shows the loading mark.
  if (params.has("installed")) {
    // Safari, the only browser with navigator.standalone, launches on its own screen, not on background_color.
    if (!("standalone" in navigator)) {
      document.documentElement.classList.add("installed")
      if (
        /Android/.test(navigator.userAgent) &&
        window.matchMedia("(display-mode: standalone)").matches
      ) {
        const splashTheme = document.createElement("meta")
        splashTheme.name = "theme-color"
        splashTheme.content = "#131313"
        document.head.append(splashTheme)

        const observer = new MutationObserver((mutations) => {
          const splashRemoved = mutations.some(({ removedNodes }) =>
            Array.from(removedNodes).some(
              (node) => node instanceof Element && node.id === "splash",
            ),
          )
          if (splashRemoved) {
            observer.disconnect()
            splashTheme.remove()
          }
        })
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
        })
      }
    }
    params.delete("installed")
    const search = params.size ? `?${params}` : ""
    window.history.replaceState(
      null,
      "",
      window.location.pathname + search + window.location.hash,
    )
  }
})()
