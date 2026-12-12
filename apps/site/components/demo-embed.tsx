"use client"

import { getImageProps } from "next/image"
import { useState } from "react"

const alt = "Git Nav's commit graph with unreferenced commits collapsed"
const { props: desktopPreview } = getImageProps({
  alt,
  fetchPriority: "high",
  height: 1280,
  loading: "eager",
  sizes: "(max-width: 1440px) calc(100vw - 48px), 1392px",
  src: "/screenshots/graph-collapsed.png",
  width: 2880,
})
const { props: phonePreview } = getImageProps({
  alt,
  fetchPriority: "high",
  height: 1688,
  loading: "eager",
  sizes: "calc(100vw - 48px)",
  src: "/screenshots/phone-graph.png",
  width: 780,
})

export function DemoEmbed() {
  const [started, setStarted] = useState(false)

  return (
    <div className="relative h-[min(65svh,34rem)] min-h-72 overflow-hidden rounded-xl border border-border bg-card shadow-2xl shadow-black/40 sm:aspect-[9/4] sm:h-auto">
      {started ?
        <iframe
          className="size-full scheme-light-dark"
          ref={(frame) => frame?.focus()}
          src="/demo"
          title="Git Nav demo"
        />
      : <>
          <picture className="block size-full">
            <source
              media="(min-width: 640px)"
              sizes={desktopPreview.sizes}
              srcSet={desktopPreview.srcSet}
            />
            <img
              {...phonePreview}
              className="size-full object-cover object-top"
            />
          </picture>
          <div className="absolute inset-0 grid place-items-center bg-black/40">
            <button
              className="cursor-pointer rounded-md bg-foreground px-5 py-3 text-sm font-semibold text-background hover:bg-foreground/90 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-foreground"
              onClick={() => setStarted(true)}
              type="button"
            >
              Load demo
            </button>
          </div>
        </>
      }
    </div>
  )
}
