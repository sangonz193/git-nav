import { describe, expect, test } from "bun:test"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fileURLToPath } from "node:url"
import { renderToStaticMarkup } from "react-dom/server"

import { SignInScreen } from "./sign-in"

function markup(pairing: boolean) {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <SignInScreen pairing={pairing} />
    </QueryClientProvider>,
  )
}

describe("sign-in screen", () => {
  test("asks for a pairing code when the desktop app can show one", () => {
    const page = markup(true)

    expect(page).toMatch(/autocomplete="one-time-code"/i)
    expect(page).toContain("open the sharing dialog and choose Pair a device")
    expect(page).toContain("Or open the sharing link that includes the token.")
  })

  test("only points to the sharing link when pairing is unavailable", () => {
    const page = markup(false)

    expect(page).not.toContain("<input")
    expect(page).toContain("Open the sharing link that includes the token.")
    expect(page).toContain("git-nav serve")
  })

  test("signs in without reloading and signs out on a rejected request", async () => {
    const child = Bun.spawn(
      [
        process.execPath,
        fileURLToPath(
          new URL("./test-fixtures/sign-in-flow.tsx", import.meta.url),
        ),
      ],
      {
        cwd: fileURLToPath(new URL("../../../../", import.meta.url)),
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    expect({ code, stdout, stderr }).toEqual({
      code: 0,
      stdout: "",
      stderr: "",
    })
  })
})
