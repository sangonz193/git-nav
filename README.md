# Git Nav

[Git Nav](https://git-nav.dev) is a free, open-source Git client for macOS, Windows and Linux.
Explore a collapsible commit graph, compare branches, manage worktrees, stage and commit changes,
and clean up squash-merged branches.

![Git Nav showing Git's own repository, with runs of unreferenced commits collapsed into single rows](apps/site/public/screenshots/graph-collapsed.png)

## Install

```sh
npm install --global git-nav
git nav .
```

That installs the launcher and the binary for your platform, and puts `git nav` on your path.

Prefer an installer? Every release ships a `.dmg` for macOS, an `.exe` for Windows, and `.AppImage`,
`.deb` and `.rpm` for Linux, on both x64 and arm64:
[the latest release](https://github.com/sangonz193/git-nav/releases/latest).

The macOS build is signed and notarized, so it opens straight away. Windows is not signed yet, and
SmartScreen warns on the first launch: choose More info, then Run anyway. Once installed, the app
updates itself from signed releases.

## What it does

- A commit graph carrying branches, remote branches, tags, stashes, worktrees and pull request
  state, with a switch that folds every commit nothing points at into a run you can open in place.
- A diff between any two references, directly or from the point they forked, split or unified, with
  the files you have read marked against the patch you read them at.
- A working tree tab that stages and commits through the index itself, so what you stage in a
  terminal shows up here and the other way round.
- Twenty-one operations, from checkout and merge to rebase, cherry-pick, revert and reset, each one
  predicting its conflicts before it runs and reporting every reference it moved.
- Branch cleanup that recognises a squash merge by content, not by ancestry, and previews what it
  would delete grouped by reason.
- Every worktree beside the repository, openable in Git Nav, an editor, a terminal or the file
  manager.
- One window for all of it: every project sits in a resizable sidebar that ⌘B folds away, ⌘P filters
  the project list, ⌘1 to ⌘9 (Ctrl on Windows and Linux) switch between them, and any of them can
  open in a window of its own. Each tab picks the worktree it shows, so a project's worktrees open
  side by side. The windows open at quit come back on the next launch.

Pull request state reads through the [`gh` CLI](https://cli.github.com), so it uses the GitHub login
you already have. Without it, everything else still works. Remotes are fetched and GitHub is read
once per repository while a window shows it, however many worktrees are open. Automatic fetch uses
noninteractive authentication; HTTPS credential helpers and custom SSH transports are used only
by a manual Fetch.

## Guides

- [Delete squash-merged Git branches](https://git-nav.dev/guides/delete-squash-merged-branches)
- [Use Git worktrees with a Git GUI](https://git-nav.dev/guides/git-worktrees)
- [Compare Git branches: two dots vs. three dots](https://git-nav.dev/guides/compare-git-branches)
- [Stage and commit changes](https://git-nav.dev/guides/stage-and-commit)

See [downloads and requirements](https://git-nav.dev/download) for every supported platform.

## Browser access

`git-nav serve` turns on sharing in the desktop app, so you can reach your repositories from a
tablet or another machine:

```sh
git-nav serve --host 0.0.0.0
```

It prints a URL containing a token; open that once and the token is stored as a cookie. Git Nav
generates and saves a token in its application data `settings.json` the first time you run
`git-nav serve`, then reuses it. Pass `--token` to use a known value for that run, `--port` to
change the port (default 4300), or `--no-token` to disable authentication. Use `git-nav serve --stop`
to turn sharing off. `git-nav serve --foreground` runs only the HTTP server for headless machines
and browser development; because it runs without the desktop app there are no windows to track, so
worktrees never show as open.

A browser without the cookie, such as the browser build installed as an app, opens Git Nav on a
sign-in screen. There it can sign in with a pairing code instead of the link: choose Pair a device in
the desktop app's sharing dialog and enter the code. A code works once and expires after five minutes
or five wrong attempts. Servers started with `--foreground` have no desktop app to show a code, so
their sign-in screen only asks for the link.

`settings.json` also accepts `serve.host`, `serve.port`, and `serve.publicUrl`. `serve.host` accepts
`127.0.0.1` (the default) or `0.0.0.0`; `serve.port` sets the listening port; and `serve.publicUrl`
replaces the printed entry URL, for example when serving through a proxy. The proxy must serve Git
Nav at its root because path prefixes are not supported. Editing `settings.json` is currently the
only way to configure these values.

Repositories, worktrees and the projects in the sidebar are read from the machine running the
server, and the sidebar is shared with the desktop app. Branch deletion and rebasing are exposed over
the network, so leave authentication on unless the port is already protected.

## Development

```sh
bun install
bun run dev
```

`bun run dev` and `bun run tauri dev` only serve the frontend; the HTTP API lives in
`git-nav serve --foreground`. To work on the browser build from another device, start both:

```sh
bun run dev:web
```

That runs the API server and the dev server together, so hot reloading works from a phone or
tablet. The dev server proxies `/api` to `http://127.0.0.1:4300`; set `GIT_NAV_SERVER` to point it
somewhere else.

Build the app and package the current platform binary with:

```sh
bun run build:package
```

To build the desktop app alone, run `bun --filter=desktop run build:app`. On Linux that also
repacks the AppImage so it starts on current Mesa; a bare `tauri build` does not.

See [the deployment guide](docs/deploy.md) for CI releases.

`apps/site` holds [git-nav.dev](https://git-nav.dev). Run it with `bun --filter=site run dev`.

UI components come from shadcn, added at the root of the `desktop` app and placed in
`packages/shadcn/src/components`:

```sh
bunx --bun shadcn@latest add button -c apps/desktop
```

```tsx
import { Button } from "@workspace/shadcn/components/button"
```

## License

[MIT](LICENSE)
