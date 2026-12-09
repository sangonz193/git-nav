import { useEffect, useState } from "react"

export function useVisibleViewport() {
  const [visible, setVisible] = useState<{ covered: number; height: number }>()

  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const update = () =>
      setVisible({
        covered: Math.max(
          0,
          window.innerHeight - viewport.offsetTop - viewport.height,
        ),
        height: viewport.height,
      })
    // iOS lays the page out without the keyboard a frame before reporting it, so leaving a field settles at once.
    const settle = (event: FocusEvent) => {
      if (
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement
      ) {
        setVisible({ covered: 0, height: window.screen.height })
      }
    }
    update()
    viewport.addEventListener("resize", update)
    viewport.addEventListener("scroll", update)
    document.addEventListener("focusout", settle)
    return () => {
      viewport.removeEventListener("resize", update)
      viewport.removeEventListener("scroll", update)
      document.removeEventListener("focusout", settle)
    }
  }, [])

  return visible
}
