import { failed } from "./mutations"
import { refName } from "./repository"

const fastForwardHelp =
  "hint: See the 'Note about fast-forwards' in 'git push --help' for details."

const pushAdvice = {
  "fetch first": [
    "hint: Updates were rejected because the remote contains work that you do not",
    "hint: have locally. This is usually caused by another repository pushing to",
    "hint: the same ref. If you want to integrate the remote changes, use",
    "hint: 'git pull' before pushing again.",
    fastForwardHelp,
  ],
  "remote ref updated since checkout": [
    "hint: Updates were rejected because the tip of the remote-tracking branch has",
    "hint: been updated since the last checkout. If you want to integrate the",
    "hint: remote changes, use 'git pull' before pushing again.",
    fastForwardHelp,
  ],
  "already exists": [
    "hint: Updates were rejected because the tag already exists in the remote.",
  ],
  "stale info": [],
}

export function pushFailed(url: string, message: string) {
  return failed(`${message}\nerror: failed to push some refs to '${url}'`)
}

export function pushRejected(
  url: string,
  destination: string,
  reason: keyof typeof pushAdvice | "non-fast-forward",
  currentBranch: boolean,
  deletion: boolean,
) {
  const label = refName(destination)
  const advice =
    reason !== "non-fast-forward" ? pushAdvice[reason]
    : currentBranch ?
      [
        "hint: Updates were rejected because the tip of your current branch is behind",
        "hint: its remote counterpart. If you want to integrate the remote changes,",
        "hint: use 'git pull' before pushing again.",
        fastForwardHelp,
      ]
    : [
        "hint: Updates were rejected because a pushed branch tip is behind its remote",
        "hint: counterpart. If you want to integrate the remote changes, use 'git pull'",
        "hint: before pushing again.",
        fastForwardHelp,
      ]
  return failed(
    [
      `To ${url}`,
      ` ! [rejected]        ${deletion ? "(delete)" : label} -> ${label} (${reason})`,
      `error: failed to push some refs to '${url}'`,
      ...advice,
    ].join("\n"),
  )
}
