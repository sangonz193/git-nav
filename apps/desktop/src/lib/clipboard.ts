// The clipboard API only exists in secure contexts, so a browser reaching the shared app over plain HTTP
// writes the value from a copy event instead, leaving focus and selection untouched.
export async function copyToClipboard(value: string) {
  if (navigator.clipboard) {
    await navigator.clipboard.writeText(value)
    return
  }
  let copied = false
  const write = (event: ClipboardEvent) => {
    event.clipboardData!.setData("text/plain", value)
    event.preventDefault()
    copied = true
  }
  document.addEventListener("copy", write, { capture: true })
  try {
    // WebKit returns false when nothing is selected even though the copy event ran.
    document.execCommand("copy")
  } finally {
    document.removeEventListener("copy", write, { capture: true })
  }
  if (!copied) {
    throw new Error("The browser blocked clipboard access.")
  }
}
