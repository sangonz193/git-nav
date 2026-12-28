import { readFile } from "node:fs/promises"
import { ImageResponse } from "next/og"

export const size = { width: 180, height: 180 }
export const contentType = "image/png"

export default async function AppleIcon() {
  const icon = await readFile(new URL("./icon.svg", import.meta.url))

  return new ImageResponse(
    <div
      style={{
        // Fills the SVG's rounded corners, since iOS and Google apply their own mask.
        background: "linear-gradient(#242424, #0f0f0f)",
        display: "flex",
        height: "100%",
        width: "100%",
      }}
    >
      <img
        alt=""
        height={size.height}
        src={`data:image/svg+xml;base64,${icon.toString("base64")}`}
        width={size.width}
      />
    </div>,
    size,
  )
}
