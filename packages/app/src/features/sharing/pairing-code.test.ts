import { describe, expect, test } from "bun:test"
import { fileURLToPath } from "node:url"

describe("pairing code", () => {
  test("shows a new code until a later announcement replaces or discards it, whether it arrives before or after the response", async () => {
    const child = Bun.spawn(
      [
        process.execPath,
        fileURLToPath(
          new URL("./test-fixtures/pairing-code.tsx", import.meta.url),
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
