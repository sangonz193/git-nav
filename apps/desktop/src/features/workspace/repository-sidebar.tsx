import { useMutation } from "@tanstack/react-query"
import {
  AppWindow,
  CodeXml,
  Ellipsis,
  FolderOpen,
  PanelLeftClose,
  Plus,
  Search,
  Terminal,
  X,
} from "lucide-react"
import { useState, type ComponentType, type ReactNode, type Ref } from "react"

import { Button } from "@workspace/shadcn/components/button"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@workspace/shadcn/components/context-menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/shadcn/components/dropdown-menu"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@workspace/shadcn/components/input-group"
import { toast } from "sonner"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@workspace/shadcn/components/tooltip"
import { cn } from "@workspace/shadcn/lib/utils"
import { invoke, isDesktop } from "@/lib/ipc"
import {
  openRepository,
  openWorktree,
  type WorktreeTarget,
} from "@/lib/navigation"
import { AppMenuButton } from "../app-menu/app-menu"
import {
  repositoryShortcutDigit,
  usesNativeMenu,
} from "../app-menu/app-menu-shortcuts"
import { FolderPicker } from "../launcher/folder-picker"
import { SharingIndicator } from "../sharing/sharing-controls"
import type { Project } from "../repository/project"
import { worktreeBranch } from "../working-tree/working-tree-state"
import { ProjectIcon } from "./project-icon"
import type { ActiveProject } from "./workspace"

type ProjectActions = {
  onOpenInNewWindow: (project: Project) => void
  onRemove: (project: string) => void
  onSelect: (project: Project) => void
}

type MenuComponents = {
  Item: ComponentType<{ children: ReactNode; onSelect: () => void }>
  Separator: ComponentType
}

const DROPDOWN_COMPONENTS = {
  Item: DropdownMenuItem,
  Separator: DropdownMenuSeparator,
}

const CONTEXT_COMPONENTS = {
  Item: ContextMenuItem,
  Separator: ContextMenuSeparator,
}

function projectBranch(project: Project) {
  const home = project.worktrees.find(({ path }) => path === project.path)
  if (!home) return null
  return worktreeBranch(home) ?? "Detached"
}

function reportOpenError(error: unknown) {
  toast.error("Could not open the repository", { description: String(error) })
}

function ProjectMenuItems({
  components: { Item, Separator },
  onOpenInNewWindow,
  onRemove,
  project,
}: Omit<ProjectActions, "onSelect"> & {
  components: MenuComponents
  project: Project
}) {
  const { mutate: openIn } = useMutation({
    mutationFn: (target: WorktreeTarget) => openWorktree(project.path, target),
    onError: reportOpenError,
  })
  return (
    <>
      <Item onSelect={() => openIn("finder")}>
        <FolderOpen />
        Open in File Manager
      </Item>
      <Item onSelect={() => openIn("vscode")}>
        <CodeXml />
        Open in VS Code
      </Item>
      <Item onSelect={() => openIn("terminal")}>
        <Terminal />
        Open in Terminal
      </Item>
      <Separator />
      <Item onSelect={() => onOpenInNewWindow(project)}>
        <AppWindow />
        Open in New Window
      </Item>
      <Separator />
      <Item onSelect={() => onRemove(project.id)}>
        <X />
        Remove from Sidebar
      </Item>
    </>
  )
}

function ProjectItem({
  active,
  onOpenInNewWindow,
  onRemove,
  onSelect,
  project,
  shortcut,
}: ProjectActions & {
  active: boolean
  project: Project
  shortcut: string | null
}) {
  const menu = { onOpenInNewWindow, onRemove, project }
  const branch = projectBranch(project)

  return (
    <li>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className={cn(
              "group flex min-h-8 items-center gap-0.5 rounded-md py-1.5 pr-1 pl-2 text-sm",
              active ?
                "bg-sidebar-accent text-sidebar-accent-foreground"
              : "hover:bg-sidebar-accent/60",
            )}
          >
            <button
              aria-current={active ? "page" : undefined}
              className="flex min-w-0 flex-1 items-center gap-2 self-stretch rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => onSelect(project)}
              title={project.path}
              type="button"
            >
              <ProjectIcon project={project} />
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-medium">{project.name}</span>
                {branch && (
                  <span className="truncate font-mono text-xs text-muted-foreground">
                    {branch}
                  </span>
                )}
              </span>
            </button>
            <div className="relative flex min-w-6 shrink-0 items-center justify-end">
              {shortcut && (
                <kbd className="px-1 font-sans text-xs text-muted-foreground group-focus-within:invisible group-hover:invisible group-has-data-[state=open]:invisible">
                  {shortcut}
                </kbd>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger
                  aria-label={`${project.name} options`}
                  className="absolute right-0 flex size-6 items-center justify-center rounded text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-accent hover:text-accent-foreground focus-visible:opacity-100 data-[state=open]:bg-accent data-[state=open]:text-accent-foreground data-[state=open]:opacity-100"
                >
                  <Ellipsis className="size-3.5" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <ProjectMenuItems
                    components={DROPDOWN_COMPONENTS}
                    {...menu}
                  />
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ProjectMenuItems components={CONTEXT_COMPONENTS} {...menu} />
        </ContextMenuContent>
      </ContextMenu>
    </li>
  )
}

export function RepositorySidebar({
  active,
  filterRef,
  onCollapse,
  projects,
  projectsError,
  ...actions
}: ProjectActions & {
  active: ActiveProject | null
  filterRef?: Ref<HTMLInputElement>
  onCollapse: () => void
  projects: Project[]
  projectsError: string | null
}) {
  const [isPickerOpen, setIsPickerOpen] = useState(false)
  const [query, setQuery] = useState("")
  const needle = query.trim().toLowerCase()
  const matches = projects
    .map((project, index) => ({ project, index }))
    .filter(({ project }) => project.name.toLowerCase().includes(needle))
  const shortcutPrefix =
    isDesktop && usesNativeMenu(navigator.userAgent) ? "⌘" : "Ctrl+"

  const { mutate: chooseDesktopRepository } = useMutation({
    mutationFn: () => invoke<void>("choose_repository"),
    onError: reportOpenError,
  })
  const { mutate: openFolder } = useMutation({
    mutationFn: openRepository,
    onError: reportOpenError,
  })

  function chooseRepository() {
    if (isDesktop) {
      chooseDesktopRepository()
    } else {
      setIsPickerOpen(true)
    }
  }

  return (
    <nav
      aria-label="Projects"
      className="flex h-full flex-col bg-sidebar text-sidebar-foreground"
    >
      <div className="flex h-9 shrink-0 items-center gap-0.5 pr-1.5 pl-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              aria-label="Hide sidebar"
              className="text-muted-foreground"
              onClick={onCollapse}
              size="icon-sm"
              type="button"
              variant="ghost"
            >
              <PanelLeftClose className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Hide sidebar</TooltipContent>
        </Tooltip>
        <span className="flex-1 truncate text-xs font-medium text-muted-foreground">
          Projects
        </span>
        <SharingIndicator />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              aria-label="Add project"
              className="text-muted-foreground"
              onClick={chooseRepository}
              size="icon-sm"
              type="button"
              variant="ghost"
            >
              <Plus className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Add project…</TooltipContent>
        </Tooltip>
        {isDesktop && <AppMenuButton />}
      </div>
      {projectsError && (
        <p className="px-3 py-2 text-xs text-destructive" role="alert">
          Could not load projects. {projectsError}
        </p>
      )}
      <InputGroup className="mx-2 mb-1.5 h-7 w-auto shrink-0">
        <InputGroupAddon>
          <Search />
        </InputGroupAddon>
        <InputGroupInput
          aria-label="Filter projects"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if (event.key === "Enter" && needle && matches[0]) {
              setQuery("")
              actions.onSelect(matches[0].project)
            } else if (event.key === "Escape" && query) {
              event.preventDefault()
              setQuery("")
            }
          }}
          placeholder="Filter projects"
          ref={filterRef}
          value={query}
        />
      </InputGroup>
      <ul className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-1.5 pb-2">
        {matches.map(({ project, index }) => {
          const digit =
            isDesktop ? repositoryShortcutDigit(index, projects.length) : null
          return (
            <ProjectItem
              active={active?.project === project.id}
              key={project.id}
              project={project}
              shortcut={digit === null ? null : `${shortcutPrefix}${digit}`}
              {...actions}
            />
          )
        })}
        {needle && matches.length === 0 && (
          <li className="px-2 py-1.5 text-xs text-muted-foreground">
            No matching projects
          </li>
        )}
      </ul>
      {!isDesktop && (
        <FolderPicker
          onCancel={() => setIsPickerOpen(false)}
          onChoose={(path) => {
            setIsPickerOpen(false)
            openFolder(path)
          }}
          open={isPickerOpen}
        />
      )}
    </nav>
  )
}
