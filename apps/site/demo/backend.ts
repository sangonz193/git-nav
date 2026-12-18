import type { Command } from "@workspace/ipc/commands"
import { createDispatcher } from "./handlers"
import { cleanupHandlers } from "./cleanup"
import { branchHistoryHandlers } from "./branch-history"
import { diffHandlers } from "./diff"
import { graphHandlers } from "./graph"
import { historyHandlers } from "./history"
import { mergePredictionHandlers } from "./merge-prediction"
import { indexHandlers } from "./index-writes"
import { pullRequestHandlers } from "./pull-requests"
import { refHandlers } from "./refs-writes"
import { remoteWriteHandlers } from "./remote-writes"
import { replayHandlers } from "./replay"
import type { Repository } from "./repository"
import { inertHandlers, sessionHandlers } from "./session"
import { stashHandlers } from "./stash-writes"
import { watchHandlers } from "./watch"
import { worktreeHandlers } from "./worktrees"

export { imageUrl } from "./diff"

type DesktopOnly =
  | "autostart_enabled"
  | "choose_repository"
  | "command_line_link"
  | "create_pairing_code"
  | "install_command_line_link"
  | "new_window"
  | "open_repository_in_new_window"
  | "open_url"
  | "rotate_sharing_token"
  | "set_autostart"
  | "sharing_state"
  | "start_sharing"
  | "stop_sharing"
  | "update_command"
  | "update_sharing_setting"
  | "zoom"

type CommandCoverage<Handlers> = Record<
  | Exclude<Command, keyof Handlers | DesktopOnly>
  | Exclude<keyof Handlers | DesktopOnly, Command>
  | Extract<keyof Handlers, DesktopOnly>,
  never
>

export function createDemoBackend(repo: Repository) {
  const session = sessionHandlers(repo)
  const handlers = {
    ...graphHandlers(repo),
    ...historyHandlers(repo),
    ...diffHandlers(repo),
    ...worktreeHandlers(repo),
    ...indexHandlers(repo),
    ...refHandlers(repo),
    ...mergePredictionHandlers(repo),
    ...branchHistoryHandlers(repo),
    ...replayHandlers(repo),
    ...cleanupHandlers(repo),
    ...remoteWriteHandlers(repo),
    ...pullRequestHandlers(repo),
    ...session,
    ...stashHandlers(repo),
    ...watchHandlers(repo, (key) => session.settings()[key]),
    ...inertHandlers,
  }
  return createDispatcher(handlers satisfies CommandCoverage<typeof handlers>)
}
