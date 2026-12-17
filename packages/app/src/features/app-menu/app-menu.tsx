import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Download,
  Ellipsis,
  SquareTerminal,
  Maximize,
  MonitorSmartphone,
  RefreshCw,
  Rows3,
  ZoomIn,
  ZoomOut,
} from "lucide-react"
import { useEffect, useState, type ReactNode } from "react"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/shadcn/components/dropdown-menu"
import { toast } from "sonner"
import { Button } from "@workspace/shadcn/components/button"
import type { CommandLineLinkState } from "@workspace/ipc/generated/CommandLineLinkState"
import { invoke, isDesktop } from "@/lib/ipc"
import { commandLineLinkOptions } from "./command-line-link"
import { NetworkSharingDialog } from "../sharing/sharing-controls"
import {
  checkForUpdateNow,
  installAvailableUpdate,
  useAppVersion,
  useAvailableUpdate,
} from "../updates"
import {
  desktopAppShortcut,
  usesNativeMenu,
  type DesktopAppCommand,
} from "./app-menu-shortcuts"

const COMMAND_LINE_LINK_LABELS: Record<
  Exclude<CommandLineLinkState, "unsupported">,
  string
> = {
  elsewhere: "Install Command Line Tool",
  installed: "Command Line Tool Installed",
  missing: "Install Command Line Tool",
}

function reportCommandError(error: unknown) {
  toast.error("Could not run the command.", { description: String(error) })
}

function runDesktopCommand(command: DesktopAppCommand) {
  switch (command) {
    case "new-window":
      return invoke("new_window")
    case "choose-repository":
      return invoke("choose_repository")
    case "zoom-in":
      return invoke("zoom", { direction: "in" })
    case "zoom-out":
      return invoke("zoom", { direction: "out" })
    case "actual-size":
      return invoke("zoom", { direction: "actual-size" })
  }
}

export function AppKeyboardShortcuts() {
  const { mutate: runCommand } = useMutation({
    mutationFn: runDesktopCommand,
    onError: reportCommandError,
  })
  useEffect(() => {
    if (!isDesktop) {
      return
    }
    const nativeMenu = usesNativeMenu(navigator.userAgent)
    function onKeyDown(event: KeyboardEvent) {
      const command = desktopAppShortcut(event, nativeMenu)
      if (!command) {
        return
      }
      event.preventDefault()
      runCommand(command)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [runCommand])
  return null
}

function Shortcut({ children }: { children: ReactNode }) {
  return (
    <span className="ml-auto pl-6 text-xs tracking-widest text-muted-foreground">
      {children}
    </span>
  )
}

export function AppMenuButton() {
  const [isSharingOpen, setIsSharingOpen] = useState(false)
  const availableUpdate = useAvailableUpdate()
  const version = useAppVersion()
  const client = useQueryClient()
  const [menuOpen, setMenuOpen] = useState(false)
  const { data, isError } = useQuery({
    ...commandLineLinkOptions,
    enabled: menuOpen,
  })
  const commandLine = isError ? null : data
  const { mutate: runCommand } = useMutation({
    mutationFn: runDesktopCommand,
    onError: reportCommandError,
  })
  const { mutate: checkForUpdate } = useMutation({
    mutationFn: checkForUpdateNow,
  })
  const { mutate: installUpdate } = useMutation({
    mutationFn: installAvailableUpdate,
  })
  const shortcutPrefix = usesNativeMenu(navigator.userAgent) ? "⌘" : "Ctrl+"

  const installCommandLineTool = useMutation({
    mutationFn: () => invoke("install_command_line_link"),
    onSuccess: async (link) => {
      await client.cancelQueries(commandLineLinkOptions)
      client.setQueryData(commandLineLinkOptions.queryKey, link)
      toast("Command line tool installed", {
        description: `Run git nav . from ${link.path ?? "your shell"}.`,
      })
    },
    onError: (error) =>
      toast("Could not install the command line tool", {
        description: String(error),
      }),
  })

  return (
    <>
      <DropdownMenu onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={
              availableUpdate ?
                `Application menu, update to ${availableUpdate} available`
              : "Application menu"
            }
            className="relative text-muted-foreground"
            size="icon-sm"
            variant="ghost"
          >
            <Ellipsis className="size-4" />
            {availableUpdate && (
              <span className="absolute top-1 right-1 size-1.5 rounded-full bg-primary" />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => runCommand("new-window")}>
            <Rows3 />
            New Window
            <Shortcut>{shortcutPrefix}N</Shortcut>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setIsSharingOpen(true)}>
            <MonitorSmartphone />
            Share on Network…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => runCommand("zoom-in")}>
            <ZoomIn />
            Zoom In
            <Shortcut>{shortcutPrefix}=</Shortcut>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => runCommand("zoom-out")}>
            <ZoomOut />
            Zoom Out
            <Shortcut>{shortcutPrefix}-</Shortcut>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => runCommand("actual-size")}>
            <Maximize />
            Actual Size
            <Shortcut>{shortcutPrefix}0</Shortcut>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {availableUpdate && (
            <DropdownMenuItem onSelect={() => installUpdate()}>
              <Download />
              Install Update {availableUpdate}
            </DropdownMenuItem>
          )}
          {commandLine && commandLine.state !== "unsupported" && (
            <DropdownMenuItem
              disabled={
                commandLine.state === "installed" ||
                installCommandLineTool.isPending
              }
              onSelect={() => installCommandLineTool.mutate()}
            >
              <SquareTerminal />
              {COMMAND_LINE_LINK_LABELS[commandLine.state]}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => checkForUpdate()}>
            <RefreshCw />
            Check for Updates…
          </DropdownMenuItem>
          <DropdownMenuItem disabled>
            {version ? `Version ${version}` : "Git Nav"}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <NetworkSharingDialog
        onOpenChange={setIsSharingOpen}
        open={isSharingOpen}
      />
    </>
  )
}
