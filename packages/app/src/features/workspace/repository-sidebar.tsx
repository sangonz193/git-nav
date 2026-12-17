import type { Project } from "@workspace/ipc/generated/Project"
import type { ActiveProject } from "@workspace/ipc/generated/ActiveProject"
import { useMutation } from "@tanstack/react-query"
import { Command as CommandPrimitive } from "cmdk"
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
  Command,
  CommandItem,
  CommandList,
} from "@workspace/shadcn/components/command"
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
import { invoke, isDemo, isDesktop } from "@/lib/ipc"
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
import { worktreeBranch } from "../working-tree/working-tree-state"
import { ProjectIcon } from "./project-icon"
import {
  CONTEXT_MENU_MIN_WIDTH,
  DROPDOWN_MENU_MIN_WIDTH,
} from "@/lib/menu-width"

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

function matchingProjects(projects: Project[], query: string) {
  const needle = query.trim().toLowerCase()
  return projects
    .map((project, index) => ({ project, index }))
    .filter(({ project }) => project.name.toLowerCase().includes(needle))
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
      {!isDemo && (
        <>
          <Separator />
          <Item onSelect={() => onOpenInNewWindow(project)}>
            <AppWindow />
            Open in New Window
          </Item>
        </>
      )}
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
  highlight,
  onOpenInNewWindow,
  onRemove,
  onSelect,
  project,
  shortcut,
}: ProjectActions & {
  active: boolean
  highlight: boolean
  project: Project
  shortcut: string | null
}) {
  const menu = { onOpenInNewWindow, onRemove, project }
  const branch = projectBranch(project)

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <CommandItem
          aria-current={active ? "page" : undefined}
          className={cn(
            "group min-h-8 gap-0.5 rounded-md py-1.5 pr-1 pl-2",
            active ?
              "bg-sidebar-accent text-sidebar-accent-foreground data-selected:bg-sidebar-accent data-selected:text-sidebar-accent-foreground"
            : "hover:bg-sidebar-accent/60",
            !active &&
              (highlight ?
                "data-selected:bg-sidebar-accent/60 translucent:data-selected:bg-sidebar-accent"
              : "data-selected:bg-transparent"),
          )}
          onSelect={() => onSelect(project)}
          title={project.path}
          value={project.id}
        >
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <ProjectIcon project={project} />
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-medium">{project.name}</span>
              {branch && (
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {branch}
                </span>
              )}
            </span>
          </span>
          {/* Menu item clicks bubble here through the portal, and must not open the project. */}
          <div
            className="relative flex min-w-6 shrink-0 items-center justify-end"
            onClick={(event) => event.stopPropagation()}
          >
            {shortcut && (
              <kbd className="px-1 font-sans text-xs text-muted-foreground group-focus-within:invisible group-hover:invisible group-has-data-[state=open]:invisible">
                {shortcut}
              </kbd>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  aria-label={`${project.name} options`}
                  className="absolute right-0 text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
                  size="icon-xs"
                  variant="ghost"
                >
                  <Ellipsis className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className={DROPDOWN_MENU_MIN_WIDTH}
              >
                <ProjectMenuItems components={DROPDOWN_COMPONENTS} {...menu} />
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </CommandItem>
      </ContextMenuTrigger>
      <ContextMenuContent className={CONTEXT_MENU_MIN_WIDTH}>
        <ProjectMenuItems components={CONTEXT_COMPONENTS} {...menu} />
      </ContextMenuContent>
    </ContextMenu>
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
  const [highlighted, setHighlighted] = useState("")
  const [listFocused, setListFocused] = useState(false)
  const matches = matchingProjects(projects, query)
  const shortcutPrefix =
    isDesktop && usesNativeMenu(navigator.userAgent) ? "⌘" : "Ctrl+"

  const { mutate: chooseDesktopRepository } = useMutation({
    mutationFn: () => invoke("choose_repository"),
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
      className="flex h-full flex-col bg-(--workspace-surface) text-sidebar-foreground"
    >
      <div className="flex h-9 shrink-0 items-center gap-0.5 pr-1.5 pl-2 md:pr-[3px]">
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
      <Command
        className="h-auto min-h-0 w-full flex-1 overflow-visible rounded-none! bg-transparent p-0 text-sidebar-foreground"
        label="Filter projects"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setListFocused(false)
          }
        }}
        onFocus={() => setListFocused(true)}
        onValueChange={setHighlighted}
        shouldFilter={false}
        value={highlighted}
        vimBindings={false}
      >
        <InputGroup className="mx-2 mb-1.5 h-9 w-auto shrink-0 md:mr-[3px] md:h-7">
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <CommandPrimitive.Input
            asChild
            onValueChange={(value) => {
              setQuery(value)
              setHighlighted(
                matchingProjects(projects, value)[0]?.project.id ?? "",
              )
            }}
            value={query}
          >
            <InputGroupInput
              aria-label="Filter projects"
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229)
                  return
                if (event.key === "Home" || event.key === "End") {
                  event.stopPropagation()
                } else if (event.key === "Escape" && query) {
                  event.preventDefault()
                  setQuery("")
                }
              }}
              placeholder="Filter projects"
              ref={filterRef}
            />
          </CommandPrimitive.Input>
          {isDesktop && !query && (
            <InputGroupAddon align="inline-end">
              <kbd className="font-sans text-xs">{shortcutPrefix}P</kbd>
            </InputGroupAddon>
          )}
        </InputGroup>
        <CommandList
          className="max-h-none flex-1 px-1.5 pb-2 [scrollbar-width:thin]! md:pr-0 [&_[cmdk-list-sizer]]:flex [&_[cmdk-list-sizer]]:flex-col [&_[cmdk-list-sizer]]:gap-0.5 [&::-webkit-scrollbar]:block!"
          label="Projects"
        >
          {matches.map(({ project, index }) => {
            const digit =
              isDesktop ? repositoryShortcutDigit(index, projects.length) : null
            return (
              <ProjectItem
                active={active?.project === project.id}
                highlight={listFocused}
                key={project.id}
                project={project}
                shortcut={digit === null ? null : `${shortcutPrefix}${digit}`}
                {...actions}
                onSelect={(target) => {
                  setQuery("")
                  actions.onSelect(target)
                }}
              />
            )
          })}
          {query.trim() && matches.length === 0 && (
            <div className="px-2 py-1.5 text-xs text-muted-foreground">
              No matching projects
            </div>
          )}
        </CommandList>
      </Command>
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
