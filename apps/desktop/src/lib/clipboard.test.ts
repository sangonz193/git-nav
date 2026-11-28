import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Window } from "happy-dom"

import { copyToClipboard } from "./clipboard"

describe("copyToClipboard over plain HTTP", () => {
  const window = new Window({ url: "http://localhost" })
  const document = window.document
  const names = ["document", "navigator"]
  const previous = names.map(
    (name) =>
      [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  let copied: string[]
  let allowed: boolean

  beforeEach(() => {
    copied = []
    allowed = true
    const replaced = [document, {}]
    names.forEach((name, index) =>
      Object.defineProperty(globalThis, name, {
        configurable: true,
        value: replaced[index],
      }),
    )
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: () => {
        if (!allowed) return false
        let data = ""
        const event = new window.Event("copy", {
          bubbles: true,
          cancelable: true,
        })
        Object.assign(event, {
          clipboardData: {
            setData: (_: string, text: string) => (data = text),
          },
        })
        ;(document.activeElement ?? document.body).dispatchEvent(event)
        if (event.defaultPrevented) copied.push(data)
        return false
      },
    })
  })

  afterEach(() => {
    for (const [name, descriptor] of previous) {
      if (descriptor) {
        Object.defineProperty(globalThis, name, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, name)
      }
    }
  })

  test("copies the exact value while another element holds focus", async () => {
    const item = document.createElement("button")
    document.body.append(item)
    item.focus()
    document.addEventListener("focusin", () => item.focus())

    await copyToClipboard("src/a\rfile.ts")

    expect(copied).toEqual(["src/a\rfile.ts"])
    expect(document.activeElement).toBe(item)
  })

  test("fails when the browser refuses to copy", async () => {
    allowed = false
    await expect(copyToClipboard("src/a file.ts")).rejects.toThrow(
      "The browser blocked clipboard access.",
    )
  })
})
