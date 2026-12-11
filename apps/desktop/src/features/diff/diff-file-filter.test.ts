import { expect, test } from "bun:test"
import { fileURLToPath } from "node:url"

test("shows full totals in the filter popover only while files are hidden", async () => {
  const child = Bun.spawn(
    [
      process.execPath,
      fileURLToPath(
        new URL("./test-fixtures/diff-file-filter.tsx", import.meta.url),
      ),
    ],
    { stdout: "pipe", stderr: "pipe" },
  )
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  expect({ code, stdout, stderr }).toEqual({ code: 0, stdout: "", stderr: "" })
})
