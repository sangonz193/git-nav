import { useMutation } from "@tanstack/react-query"
import { listen } from "@tauri-apps/api/event"
import { useEffect, useState } from "react"

import { invoke } from "@/lib/ipc"

type PairingCode = { code: string; expiresInSeconds: number }

export function usePairingCode(setError: (error: string | null) => void) {
  const [announcedSinceCreation, setAnnouncedSinceCreation] = useState<{
    code: string | null
  }>()
  const pairing = useMutation({
    mutationFn: () => invoke<PairingCode>("create_pairing_code"),
    onMutate: () => {
      setError(null)
      setAnnouncedSinceCreation(undefined)
    },
    onError: (message) => setError(String(message)),
  })
  const { data, reset } = pairing

  useEffect(() => {
    if (!data) return
    const timeout = window.setTimeout(reset, data.expiresInSeconds * 1000)
    return () => window.clearTimeout(timeout)
  }, [data, reset])

  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | undefined
    void listen<string | null>("pairing-code-changed", ({ payload }) =>
      setAnnouncedSinceCreation({ code: payload }),
    )
      .then((dispose) => {
        if (disposed) {
          dispose()
        } else {
          unlisten = dispose
        }
      })
      .catch(() => undefined)
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  const isCurrent =
    !announcedSinceCreation || announcedSinceCreation.code === data?.code
  return { ...pairing, data: isCurrent ? data : undefined }
}
