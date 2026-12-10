import { expect, test } from "bun:test"
import { createDemoBackend } from "./backend"
import { createRepository } from "./repository"
import { commitObject, gitObject, tagObject, treeObject } from "./objects"

test("hashes Git objects with byte lengths and Git tree order", () => {
  const blob = gitObject("blob", "café\n")
  expect(blob.oid).toBe("572eb43fe8e34fb87d01c69e01151ff696022924")

  const tree = treeObject([
    {
      mode: "40000",
      name: "doc",
      oid: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
    },
    { mode: "100755", name: "doc.txt", oid: blob.oid },
  ])
  expect(tree.oid).toBe("2d5172c410db226a0c8a390bbd2069189619ea38")

  const author = {
    name: "Ada Lovelace",
    email: "ada@example.com",
    timestamp: 1730000000,
    timezone: "+0530",
  }
  const commit = commitObject({
    tree: tree.oid,
    parents: [],
    author,
    committer: author,
    message: "Add café notes\n",
  })
  expect(commit.oid).toBe("b55e1298df7bea4770c9b0a12593472461de010f")
  expect(tagObject("v1.0", commit.oid, author, "First release\n").oid).toBe(
    "d3d017c8d175887ce50e4aa3170c50dcd946a680",
  )
})

test("reports the name of unavailable commands", async () => {
  const invoke = createDemoBackend(createRepository("/demo/test"))
  await expect(invoke("new_window", {})).rejects.toThrow(
    "new_window is not available in the demo yet",
  )
})
