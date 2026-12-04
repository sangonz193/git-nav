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
import { invoke, isDesktop } from "@/lib/ipc"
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

type CommandLineLink = {
  path: string | null
  state: "elsewhere" | "installed" | "missing" | "unsupported"
}

function runDesktopCommand(command: DesktopAppCommand) {
  switch (command) {
    case "new-window":
      return invoke<void>("new_window")
    case "choose-repository":
      return invoke<void>("choose_repository")
    case "zoom-in":
      return invoke<void>("zoom", { direction: "in" })
    case "zoom-out":
      return invoke<void>("zoom", { direction: "out" })
    case "actual-size":
      return invoke<void>("zoom", { direction: "actual-size" })
  }
}

export function AppKeyboardShortcuts() {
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
      runDesktopCommand(command).catch((error) => {
        toast.error("Could not run the command.", {
          description: String(error),
        })
      })
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])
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
  const [commandLine, setCommandLine] = useState<CommandLineLink | null>(null)
  const shortcutPrefix = usesNativeMenu(navigator.userAgent) ? "⌘" : "Ctrl+"

  function reportCommandError(error: unknown) {
    toast.error("Could not run the command.", { description: String(error) })
  }

  async function installCommandLineTool() {
    try {
      const link = await invoke<CommandLineLink>("install_command_line_link")
      setCommandLine(link)
      toast("Command line tool installed", {
        description: `Run git nav . from ${link.path ?? "your shell"}.`,
      })
    } catch (error) {
      toast("Could not install the command line tool", {
        description: String(error),
      })
    }
  }

  return (
    <>
      <DropdownMenu
        onOpenChange={(open) => {
          if (!open) return
          invoke<CommandLineLink>("command_line_link")
            .then(setCommandLine)
            .catch(() => setCommandLine(null))
        }}
      >
        <DropdownMenuTrigger
          aria-label={
            availableUpdate ?
              `Application menu, update to ${availableUpdate} available`
            : "Application menu"
          }
          className="relative flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground data-[state=open]:bg-accent data-[state=open]:text-accent-foreground"
        >
          <Ellipsis className="size-4" />
          {availableUpdate && (
            <span className="absolute top-1 right-1 size-1.5 rounded-full bg-primary" />
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onSelect={() =>
              runDesktopCommand("new-window").catch(reportCommandError)
            }
          >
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
          <DropdownMenuItem
            onSelect={() =>
              runDesktopCommand("zoom-in").catch(reportCommandError)
            }
          >
            <ZoomIn />
            Zoom In
            <Shortcut>{shortcutPrefix}=</Shortcut>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() =>
              runDesktopCommand("zoom-out").catch(reportCommandError)
            }
          >
            <ZoomOut />
            Zoom Out
            <Shortcut>{shortcutPrefix}-</Shortcut>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() =>
              runDesktopCommand("actual-size").catch(reportCommandError)
            }
          >
            <Maximize />
            Actual Size
            <Shortcut>{shortcutPrefix}0</Shortcut>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {availableUpdate && (
            <DropdownMenuItem onSelect={() => void installAvailableUpdate()}>
              <Download />
              Install Update {availableUpdate}
            </DropdownMenuItem>
          )}
          {commandLine && commandLine.state !== "unsupported" && (
            <DropdownMenuItem
              disabled={commandLine.state === "installed"}
              onSelect={() => void installCommandLineTool()}
            >
              <SquareTerminal />
              {commandLine.state === "installed" ?
                "Command Line Tool Installed"
              : "Install Command Line Tool"}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => void checkForUpdateNow()}>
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
