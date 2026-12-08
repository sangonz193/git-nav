import { FolderOpen, Plus } from "lucide-react"
import { useMutation } from "@tanstack/react-query"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { useCallback, useState } from "react"

import { Button } from "@workspace/shadcn/components/button"
import { useTabShortcuts } from "@/lib/tab-shortcuts"
import { invoke, isDesktop } from "@/lib/ipc"
import { openRepository } from "@/lib/navigation"
import { FolderPicker } from "./folder-picker"
import { EmptyTile } from "../workspace/empty-tile"

export function Launcher({ hasProjects }: { hasProjects: boolean }) {
  const [error, setError] = useState<string | null>(null)
  const [isPickerOpen, setIsPickerOpen] = useState(false)
  const folderChoice = useMutation({
    mutationFn: () => invoke<void>("choose_repository"),
    onMutate: () => setError(null),
    onError: (message) => setError(String(message)),
  })
  const { mutate: openFolder } = useMutation({
    mutationFn: openRepository,
    onError: (message) => setError(String(message)),
  })
  const isChoosing = folderChoice.isPending

  useTabShortcuts({
    closeTab: useCallback(() => {
      void getCurrentWindow().close()
    }, []),
  })

  function chooseRepository() {
    if (!isDesktop) {
      setIsPickerOpen(true)
      return
    }

    folderChoice.mutate()
  }

  return (
    <main className="h-full bg-sidebar px-0.75 pb-0.75 max-md:p-0">
      <EmptyTile>
        {hasProjects ?
          <p className="text-sm text-muted-foreground">Select a project</p>
        : <section className="flex flex-col items-center gap-4">
            <p className="text-sm text-muted-foreground">
              Open a repository to get started
            </p>
            <Button disabled={isChoosing} onClick={chooseRepository}>
              {isChoosing ?
                <FolderOpen />
              : <Plus />}
              {isChoosing ? "Opening folder picker…" : "Choose folder"}
            </Button>
            {error && <p className="text-sm text-destructive">{error}</p>}
          </section>
        }
      </EmptyTile>
      <FolderPicker
        onCancel={() => setIsPickerOpen(false)}
        onChoose={(path) => {
          setIsPickerOpen(false)
          openFolder(path)
        }}
        open={isPickerOpen}
      />
    </main>
  )
}
