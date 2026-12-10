import {
  Copy,
  LoaderCircle,
  MonitorSmartphone,
  QrCode,
  Settings,
  Smartphone,
  SquarePen,
  X,
} from "lucide-react"
import { useMutation } from "@tanstack/react-query"
import { QRCodeSVG } from "qrcode.react"
import { useEffect, useState } from "react"

import { Button } from "@workspace/shadcn/components/button"
import {
  NativeSelect,
  NativeSelectOption,
} from "@workspace/shadcn/components/native-select"
import { Checkbox } from "@workspace/shadcn/components/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/shadcn/components/dialog"
import { Input } from "@workspace/shadcn/components/input"
import { toast } from "sonner"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@workspace/shadcn/components/tooltip"
import { invoke, isDesktop } from "@/lib/ipc"
import { latestMutationError } from "@/lib/mutation-error"
import { loadSettings, saveSetting } from "@/lib/settings"
import { copyToClipboard } from "@/lib/clipboard"
import {
  defaultSharingSettings,
  displayedSharingSettings,
  repairedSharingPort,
  sharingPort,
  sharingPublicUrl,
  sharingSettings,
  type SharingSettings,
  type SharingState,
  useSharingState,
} from "./sharing-state"
import { usePairingCode } from "./pairing-code"

function entryUrl(state: SharingState | null) {
  return state?.entryUrls[0] ?? ""
}

function IconButton({
  children,
  label,
  onClick,
}: {
  children: React.ReactNode
  label: string
  onClick: () => void
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          aria-label={label}
          onClick={onClick}
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

function SharingSettingsDialog({
  onOpenChange,
  open,
  state,
}: {
  onOpenChange: (open: boolean) => void
  open: boolean
  state: SharingState | null
}) {
  const [settings, setSettings] = useState<SharingSettings>(
    defaultSharingSettings,
  )
  const [savedSettings, setSavedSettings] = useState<SharingSettings>(
    defaultSharingSettings,
  )
  const [portInput, setPortInput] = useState(
    String(defaultSharingSettings.port),
  )
  const [inputError, setInputError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [startsAtLogin, setStartsAtLogin] = useState(false)
  const portRepair = useMutation({
    mutationFn: (port: number) => saveSetting("serve.port", port),
  })
  const { mutate: repairPort } = portRepair

  useEffect(() => {
    if (!open || !isDesktop) return
    void loadSettings()
      .then((stored) => {
        const displayed = displayedSharingSettings(
          sharingSettings(stored),
          state,
        )
        setSettings(displayed)
        setSavedSettings(displayed)
        setPortInput(String(displayed.port))
        const repairedPort = repairedSharingPort(stored, state)
        if (repairedPort !== null) repairPort(repairedPort)
      })
      .catch((message: unknown) => setLoadError(String(message)))
    void invoke<boolean>("autostart_enabled")
      .then(setStartsAtLogin)
      .catch((message: unknown) => setLoadError(String(message)))
  }, [open, state, repairPort])

  const autostartUpdate = useMutation({
    mutationFn: (enabled: boolean) => invoke("set_autostart", { enabled }),
    onSuccess: (_, enabled) => setStartsAtLogin(enabled),
  })
  const settingUpdate = useMutation({
    mutationFn: async ({
      key,
      value,
      sharing,
    }: {
      key: keyof SharingSettings
      value: SharingSettings[keyof SharingSettings]
      sharing: boolean
      next: SharingSettings
    }) => {
      const settingKey = {
        host: "serve.host",
        port: "serve.port",
        publicUrl: "serve.publicUrl",
        startSharing: "serve.startSharing",
      }[key]
      if (sharing && key !== "startSharing") {
        // The backend restarts from the running configuration with only this
        // setting replaced, so command-line overrides for the others survive.
        await invoke<SharingState>("update_sharing_setting", {
          key: settingKey,
          value,
        })
        if (key === "port") {
          toast.success("Sharing restarted", {
            description: `Now using port ${value}.`,
          })
        }
      } else {
        await saveSetting(settingKey, value)
      }
    },
    onMutate: ({ next }) => setSettings(next),
    onSuccess: (_, { next }) => setSavedSettings(next),
  })
  const isSaving =
    portRepair.isPending || autostartUpdate.isPending || settingUpdate.isPending
  const error =
    inputError ??
    latestMutationError(portRepair, autostartUpdate, settingUpdate) ??
    loadError

  function updateSetting<Key extends keyof SharingSettings>(
    key: Key,
    value: SharingSettings[Key],
  ) {
    if (value === savedSettings[key]) return
    settingUpdate.mutate({
      key,
      value,
      sharing: state?.sharing === true,
      next: { ...settings, [key]: value },
    })
  }

  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next) setLoadError(null)
        onOpenChange(next)
      }}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Network sharing settings</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4">
          <label className="grid gap-1.5">
            <span className="font-medium">Port</span>
            <Input
              disabled={isSaving}
              max={65535}
              min={1024}
              onBlur={() => {
                const port = sharingPort(Number(portInput))
                if (port === null) {
                  setInputError(
                    "The port must be a number between 1024 and 65535.",
                  )
                  return
                }
                setInputError(null)
                updateSetting("port", port)
              }}
              onChange={(event) => setPortInput(event.target.value)}
              type="number"
              value={portInput}
            />
          </label>
          <label className="grid gap-1.5">
            <span className="font-medium">Reachable from</span>
            <NativeSelect
              className="w-full"
              disabled={isSaving}
              onChange={(event) =>
                updateSetting(
                  "host",
                  event.target.value as SharingSettings["host"],
                )
              }
              value={settings.host}
            >
              <NativeSelectOption value="0.0.0.0">
                This network
              </NativeSelectOption>
              <NativeSelectOption value="127.0.0.1">
                This computer only
              </NativeSelectOption>
            </NativeSelect>
          </label>
          <label className="flex items-start gap-2">
            <Checkbox
              checked={settings.startSharing}
              disabled={isSaving}
              onCheckedChange={(checked) =>
                updateSetting("startSharing", checked === true)
              }
            />
            <span className="grid gap-0.5">
              <span className="font-medium">
                Start sharing when Git Nav opens
              </span>
              <span className="text-muted-foreground">Off by default.</span>
            </span>
          </label>
          <label className="flex items-start gap-2">
            <Checkbox
              checked={startsAtLogin}
              disabled={isSaving}
              onCheckedChange={(checked) =>
                autostartUpdate.mutate(checked === true)
              }
            />
            <span className="grid gap-0.5">
              <span className="font-medium">Start Git Nav at login</span>
              <span className="text-muted-foreground">
                Launches Git Nav at login. Enable sharing on open separately.
              </span>
            </span>
          </label>
          <label className="grid gap-1.5">
            <span className="font-medium">Public URL</span>
            <Input
              disabled={isSaving}
              onBlur={(event) => {
                const publicUrl = sharingPublicUrl(event.target.value)
                if (publicUrl === null) {
                  setInputError(
                    "The public URL must be an http or https address.",
                  )
                  return
                }
                setInputError(null)
                updateSetting("publicUrl", publicUrl)
              }}
              onChange={(event) =>
                setSettings((current) => ({
                  ...current,
                  publicUrl: event.target.value,
                }))
              }
              placeholder="https://git-nav.example"
              type="url"
              value={settings.publicUrl}
            />
            <span className="text-xs text-muted-foreground">
              A path in this URL is ignored.
            </span>
          </label>
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
      </DialogContent>
    </Dialog>
  )
}

function SharingQrDialog({
  onOpenChange,
  onSettings,
  open,
  showStop = false,
  state,
}: {
  onOpenChange: (open: boolean) => void
  onSettings: () => void
  open: boolean
  showStop?: boolean
  state: SharingState | null
}) {
  const url = entryUrl(state)
  const pairing = usePairingCode()
  const pairingCode = pairing.data

  function changeOpen(next: boolean) {
    if (!next) pairing.reset()
    onOpenChange(next)
  }

  const rotation = useMutation({
    mutationFn: () => invoke<SharingState>("rotate_sharing_token"),
  })
  const stop = useMutation({
    mutationFn: () => invoke<SharingState>("stop_sharing"),
    onSuccess: () => changeOpen(false),
  })
  const error = latestMutationError(pairing, rotation, stop)
  const isRotating = rotation.isPending
  const isStopping = stop.isPending

  return (
    <Dialog onOpenChange={changeOpen} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Open Git Nav on another device</DialogTitle>
          <DialogDescription>
            Scanning this code opens the shared Git Nav.
          </DialogDescription>
        </DialogHeader>
        {url && (
          <div className="grid justify-items-center gap-3">
            <div className="rounded-lg bg-white p-3">
              <QRCodeSVG size={240} value={url} />
            </div>
            <p className="w-full text-center font-mono text-xs break-all">
              {url}
            </p>
          </div>
        )}
        {state && state.entryUrls.length > 1 && (
          <div className="grid gap-1">
            <p className="font-medium">Other network addresses</p>
            {state.entryUrls.slice(1).map((otherUrl) => (
              <p
                className="font-mono text-xs break-all text-muted-foreground"
                key={otherUrl}
              >
                {otherUrl}
              </p>
            ))}
          </div>
        )}
        {state?.pairing && (
          <>
            {pairingCode && (
              <div className="grid justify-items-center gap-1">
                <p className="font-mono text-2xl font-semibold tracking-[0.3em]">
                  {pairingCode.code}
                </p>
                <p className="text-center text-sm text-muted-foreground">
                  Enter this code on the device's sign-in screen. It works once
                  and expires in {Math.round(pairingCode.expiresInSeconds / 60)}{" "}
                  minutes.
                </p>
              </div>
            )}
            <Button
              disabled={pairing.isPending || isRotating || isStopping}
              onClick={() => pairing.mutate()}
              type="button"
              variant="outline"
            >
              {pairing.isPending ?
                <LoaderCircle className="animate-spin" />
              : <Smartphone />}
              {pairingCode ? "New code" : "Pair a device"}
            </Button>
          </>
        )}
        <p className="text-sm text-muted-foreground">
          Creating a new link invalidates existing browser cookies.
        </p>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button
            disabled={isRotating || isStopping}
            onClick={() => {
              changeOpen(false)
              onSettings()
            }}
            type="button"
            variant="outline"
          >
            <Settings />
            Settings
          </Button>
          <Button
            disabled={isRotating || isStopping}
            onClick={() => rotation.mutate()}
            type="button"
            variant="outline"
          >
            {isRotating ?
              <LoaderCircle className="animate-spin" />
            : <SquarePen />}
            {isRotating ? "Creating…" : "New link"}
          </Button>
          {showStop && (
            <Button
              disabled={isStopping || isRotating}
              onClick={() => stop.mutate()}
              type="button"
              variant="outline"
            >
              {isStopping ?
                <LoaderCircle className="animate-spin" />
              : <X />}
              {isStopping ? "Stopping…" : "Stop"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function SharingDialogs({
  qrOpen,
  setQrOpen,
  settingsOpen,
  setSettingsOpen,
  showStop = false,
  state,
}: {
  qrOpen: boolean
  setQrOpen: (open: boolean) => void
  settingsOpen: boolean
  setSettingsOpen: (open: boolean) => void
  showStop?: boolean
  state: SharingState | null
}) {
  return (
    <>
      <SharingQrDialog
        onOpenChange={setQrOpen}
        onSettings={() => setSettingsOpen(true)}
        open={qrOpen}
        showStop={showStop}
        state={state}
      />
      <SharingSettingsDialog
        onOpenChange={setSettingsOpen}
        open={settingsOpen}
        state={state}
      />
    </>
  )
}

export function NetworkSharingRow() {
  const state = useSharingState()
  const [qrOpen, setQrOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const sharingChange = useMutation({
    mutationFn: (command: "start_sharing" | "stop_sharing") =>
      invoke<SharingState>(command),
  })
  const linkCopy = useMutation({
    mutationFn: copyToClipboard,
    onSuccess: () => toast.success("Link copied"),
  })
  const error = latestMutationError(sharingChange, linkCopy)
  const isChanging = sharingChange.isPending

  if (!isDesktop) return null

  const sharing = state?.sharing === true
  const url = entryUrl(state)

  return (
    <div className="rounded-xl border bg-muted/50 p-4">
      <div className="flex items-start gap-3">
        <MonitorSmartphone
          className={`mt-0.5 size-5 shrink-0 ${sharing ? "text-primary" : "text-muted-foreground"}`}
        />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">
            {sharing ? "Sharing on the network" : "Share on the network"}
          </p>
          {!sharing && (
            <p className="text-sm text-muted-foreground">
              Open Git Nav from another device on your network.
            </p>
          )}
          {sharing && (
            <div className="mt-2 flex min-w-0 items-center gap-1">
              <p className="min-w-0 flex-1 truncate font-mono text-xs">{url}</p>
              <IconButton
                label="Copy link"
                onClick={() => linkCopy.mutate(url)}
              >
                <Copy />
              </IconButton>
              <IconButton label="Show QR code" onClick={() => setQrOpen(true)}>
                <QrCode />
              </IconButton>
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <IconButton
            label="Network sharing settings"
            onClick={() => setSettingsOpen(true)}
          >
            <Settings />
          </IconButton>
          <Button
            disabled={isChanging}
            onClick={() =>
              sharingChange.mutate(sharing ? "stop_sharing" : "start_sharing")
            }
            size="sm"
            type="button"
            variant={sharing ? "outline" : "default"}
          >
            {isChanging && <LoaderCircle className="animate-spin" />}
            {isChanging ?
              sharing ?
                "Stopping…"
              : "Starting…"
            : sharing ?
              "Stop"
            : "Start"}
          </Button>
        </div>
      </div>
      {sharing && (
        <p className="mt-3 text-xs text-muted-foreground">
          Anyone with the link can browse and modify your repositories.
        </p>
      )}
      {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
      <SharingDialogs
        qrOpen={qrOpen}
        setQrOpen={setQrOpen}
        setSettingsOpen={setSettingsOpen}
        settingsOpen={settingsOpen}
        state={state}
      />
    </div>
  )
}

export function NetworkSharingDialog({
  onOpenChange,
  open,
}: {
  onOpenChange: (open: boolean) => void
  open: boolean
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Network sharing</DialogTitle>
        </DialogHeader>
        <NetworkSharingRow />
      </DialogContent>
    </Dialog>
  )
}

export function SharingIndicator() {
  const state = useSharingState()
  const [qrOpen, setQrOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)

  if (!isDesktop) return null

  return (
    <>
      {state?.sharing === true && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              aria-label="Sharing on the network"
              className="rounded-full text-muted-foreground hover:text-foreground"
              onClick={() => setQrOpen(true)}
              size="xs"
              type="button"
              variant="secondary"
            >
              <MonitorSmartphone className="size-3.5" />
              Sharing
            </Button>
          </TooltipTrigger>
          <TooltipContent>Sharing on the network</TooltipContent>
        </Tooltip>
      )}
      {/* Stopping sharing unmounts the icon, so the dialogs render beside it rather than inside. */}
      <SharingDialogs
        qrOpen={qrOpen}
        setQrOpen={setQrOpen}
        setSettingsOpen={setSettingsOpen}
        settingsOpen={settingsOpen}
        showStop
        state={state}
      />
    </>
  )
}
