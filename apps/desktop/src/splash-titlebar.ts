if (document.documentElement.hasAttribute("data-macos-titlebar")) {
  const strip = document.createElement("div")
  strip.id = "macos-titlebar"
  strip.setAttribute("data-tauri-drag-region", "")
  // Radix handles outside pointerdown, while Tauri starts the drag on mousedown.
  strip.addEventListener("pointerdown", (event) => event.stopPropagation())
  document.body.prepend(strip)
}
