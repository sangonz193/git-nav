import {
  CheckIcon,
  ChevronDown,
  ChevronRight,
  Copy,
  Folder,
  FolderOpen,
  FoldVertical,
  UnfoldVertical,
} from "lucide-react"
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react"

import { Button } from "@workspace/shadcn/components/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@workspace/shadcn/components/tooltip"
import { cn } from "@workspace/shadcn/lib/utils"
import { Hinted } from "@/components/hinted"
import { showErrorToast } from "@/lib/error-toast"
import { copyToClipboard } from "@/lib/clipboard"
import {
  fileName,
  formatBytes,
  IMAGE_PREVIEW_LIMIT,
  isImagePath,
  isSvgPath,
  markLineBreaks,
  movedPath,
  svgContent,
  type ChangedFile,
} from "./diff-panel-state"
import { FileStat, FileStatusLetter } from "./file-stat"
import {
  isEmptyFile,
  isLargeDiff,
  isSvgFile,
  statusLetter,
  type BinaryContent,
  type DiffData,
  type DiffEntry,
  type FileTreeNode,
} from "./diff-files"

type FileTreeProps = {
  activeKey: string | null
  isDimmed?: (file: ChangedFile) => boolean
  keyOf: (file: ChangedFile) => string
  leading?: (file: ChangedFile) => ReactNode
  onSelect: (file: ChangedFile) => void
}

export function FileTree({
  files,
  ...props
}: FileTreeProps & { files: FileTreeNode[] }) {
  return files.map((node) => (
    <FileTreeNode key={node.path} level={0} node={node} {...props} />
  ))
}

function FileTreeNode({
  level,
  node,
  ...props
}: FileTreeProps & { level: number; node: FileTreeNode }) {
  const [open, setOpen] = useState(true)
  const { activeKey, isDimmed, keyOf, leading, onSelect } = props
  const paddingLeft = 6 + level * 14

  if (node.file) {
    const file = node.file
    const key = keyOf(file)
    return (
      <div
        className={cn(
          "diff-file",
          key === activeKey && "is-selected",
          isDimmed?.(file) && "is-viewed",
        )}
        key={key}
        style={{ paddingLeft }}
      >
        {leading?.(file)}
        <button
          className="diff-file-button"
          onClick={() => onSelect(file)}
          type="button"
        >
          <FileStatusLetter letter={statusLetter(file)} />
          <span className="truncate">{node.name}</span>
          {!file.isBinary && (
            <FileStat additions={file.additions} deletions={file.deletions} />
          )}
        </button>
      </div>
    )
  }

  return (
    <div className="diff-folder">
      <button
        aria-expanded={open}
        className="diff-folder-button"
        onClick={() => setOpen((current) => !current)}
        style={{ paddingLeft }}
        type="button"
      >
        {open ?
          <ChevronDown className="size-3" />
        : <ChevronRight className="size-3" />}
        {open ?
          <FolderOpen className="size-3.5" />
        : <Folder className="size-3.5" />}
        <span className="truncate">{node.name}</span>
      </button>
      {open && (
        <div className="diff-folder-children">
          {node.children.map((child) => (
            <FileTreeNode
              key={child.path}
              level={level + 1}
              node={child}
              {...props}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function BinaryDiff({
  newImage,
  newBinary,
  newPath,
  oldImage,
  oldBinary,
  oldPath,
}: {
  newImage: boolean
  newBinary: BinaryContent | null
  newPath: string | null
  oldImage: boolean
  oldBinary: BinaryContent | null
  oldPath: string | null
}) {
  if (!oldBinary?.image && !newBinary?.image && !oldImage && !newImage) {
    const sizes = [oldBinary, newBinary]
      .filter((content) => content !== null)
      .map((content) => formatBytes(content.size))
    const tooLargeToPreview = [
      { content: oldBinary, path: oldPath },
      { content: newBinary, path: newPath },
    ].some(
      ({ content, path }) =>
        content !== null &&
        isImagePath(path) &&
        content.size > IMAGE_PREVIEW_LIMIT,
    )
    return (
      <p className="diff-file-card-notice">
        {tooLargeToPreview ? "Too large to preview" : "Binary file changed"}
        <span className="text-xs">{sizes.join(" → ")}</span>
      </p>
    )
  }
  return (
    <div className="diff-binary-preview">
      {oldBinary && (
        <ImageSide content={oldBinary} imageType={oldImage} side="old" />
      )}
      {newBinary && (
        <ImageSide content={newBinary} imageType={newImage} side="new" />
      )}
    </div>
  )
}

function ImageSide({
  content,
  imageType,
  side,
}: {
  content: BinaryContent
  imageType: boolean
  side: "old" | "new"
}) {
  // A downscaled preview is served for a large photograph, so its own size is only a fallback.
  const [naturalDimensions, setNaturalDimensions] = useState<string | null>(
    null,
  )
  const dimensions = content.dimensions ?? naturalDimensions
  const [decoded, setDecoded] = useState(false)
  const [previewFailed, setPreviewFailed] = useState(false)
  // Each reread serves the same image under a new URL, so keying by it would blink the image out on every refresh.
  const [shownImage, setShownImage] = useState(content.image)
  if (shownImage !== content.image) {
    setShownImage(content.image)
    setPreviewFailed(false)
    setNaturalDimensions(null)
  }
  return (
    <figure className={`diff-binary-side is-${side}`}>
      {content.image && !previewFailed ?
        <div className="diff-binary-image">
          <img
            alt={side === "old" ? "Before" : "After"}
            className={cn(decoded && "is-loaded")}
            decoding="async"
            onError={() => setPreviewFailed(true)}
            onLoad={(event) => {
              const image = event.currentTarget
              setNaturalDimensions(
                `${image.naturalWidth}×${image.naturalHeight}`,
              )
              // load fires before a large photo is decoded, so revealing it here would paint nothing
              // for a while and then pop; decode() resolves once there are pixels to fade in.
              image.decode().then(
                () => setDecoded(true),
                () => setDecoded(true),
              )
            }}
            src={content.image}
          />
        </div>
      : <p className="diff-file-card-notice">
          {!previewFailed && imageType && content.size > IMAGE_PREVIEW_LIMIT ?
            "Too large to preview"
          : "No preview"}
        </p>
      }
      <figcaption>
        {formatBytes(content.size)}
        {dimensions && ` · ${dimensions}`}
      </figcaption>
    </figure>
  )
}

// A card whose diff is still loading already knows it will show images, so the frame is painted at
// once and only the pixels arrive later.
function ImagePlaceholderPreview({
  newImage,
  oldImage,
}: {
  newImage: boolean
  oldImage: boolean
}) {
  return (
    <div className="diff-binary-preview">
      {oldImage && <ImagePlaceholderSide side="old" />}
      {newImage && <ImagePlaceholderSide side="new" />}
    </div>
  )
}

function ImagePlaceholderSide({ side }: { side: "old" | "new" }) {
  return (
    <figure className={`diff-binary-side is-${side}`}>
      <div className="diff-binary-image" />
      <figcaption>&nbsp;</figcaption>
    </figure>
  )
}

function ImageErrorPreview({
  message,
  newImage,
  oldImage,
}: {
  message: string
  newImage: boolean
  oldImage: boolean
}) {
  return (
    <div className="diff-binary-preview">
      {oldImage && <ImageErrorSide message={message} side="old" />}
      {newImage && <ImageErrorSide message={message} side="new" />}
    </div>
  )
}

function ImageErrorSide({
  message,
  side,
}: {
  message: string
  side: "old" | "new"
}) {
  return (
    <figure className={`diff-binary-side is-${side}`}>
      <p className="diff-file-card-notice text-destructive">{message}</p>
      <figcaption>&nbsp;</figcaption>
    </figure>
  )
}

function CopyPathButton({ path }: { path: string }) {
  const [copied, setCopied] = useState(false)
  const reset = useRef(0)
  useEffect(() => () => window.clearTimeout(reset.current), [])

  async function copyPath() {
    try {
      await copyToClipboard(path)
      setCopied(true)
      window.clearTimeout(reset.current)
      reset.current = window.setTimeout(() => setCopied(false), 1500)
    } catch (message) {
      showErrorToast("Could not copy to the clipboard.", message)
    }
  }

  return (
    <Hinted hint="Copy path">
      <Button
        aria-label="Copy path"
        onClick={() => void copyPath()}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        {copied ?
          <CheckIcon className="text-muted-foreground" />
        : <Copy className="text-muted-foreground" />}
      </Button>
    </Hinted>
  )
}

function FileCardPath({ file }: { file: ChangedFile }) {
  const moved = movedPath(file)
  if (!moved) {
    return (
      <span className="diff-file-card-path">
        {markLineBreaks(fileName(file))}
      </span>
    )
  }
  return (
    <span className="diff-file-card-path is-moved">
      {moved.prefix && <MovedPart>{markLineBreaks(moved.prefix)}</MovedPart>}
      <span className="diff-moved-rest">
        <MovedPart className="is-changed">
          <span className="text-muted-foreground">
            {"{"}
            <bdi>{markLineBreaks(moved.from)}</bdi> →{" "}
          </span>
          <bdi>{markLineBreaks(moved.to)}</bdi>
          <span className="text-muted-foreground">{"}"}</span>
        </MovedPart>
        {moved.suffix && <MovedPart>{markLineBreaks(moved.suffix)}</MovedPart>}
      </span>
    </span>
  )
}

function MovedPart({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <span className={cn("diff-moved-part", className)}>
      <span dir="ltr">{children}</span>
    </span>
  )
}

function MoveHint({
  children,
  file,
}: {
  children: ReactNode
  file: ChangedFile
}) {
  if (!movedPath(file)) {
    return children
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent className="[overflow-wrap:anywhere] whitespace-pre-wrap">
        <span>
          <bdi>{file.oldPath}</bdi> → <bdi>{file.newPath}</bdi>
        </span>
      </TooltipContent>
    </Tooltip>
  )
}

export function FileCardHeader({
  action,
  allExpanded,
  canExpandAll,
  collapsed,
  file,
  onToggleAllExpanded,
  onToggleCollapsed,
}: {
  action?: ReactNode
  allExpanded: boolean
  canExpandAll: boolean
  collapsed: boolean
  file: ChangedFile
  onToggleAllExpanded: () => void
  onToggleCollapsed: () => void
}) {
  const path = fileName(file)
  return (
    <header className="diff-file-card-header">
      <div className="diff-file-card-controls">
        <MoveHint file={file}>
          <button
            aria-expanded={!collapsed}
            className="diff-file-card-toggle"
            onClick={onToggleCollapsed}
            type="button"
          >
            {collapsed ?
              <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
            : <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
            }
            <FileStatusLetter letter={statusLetter(file)} />
            <FileCardPath file={file} />
          </button>
        </MoveHint>
        <CopyPathButton path={path} />
        {canExpandAll && (
          <Hinted
            hint={allExpanded ? "Collapse unchanged lines" : "Expand all lines"}
          >
            <Button
              aria-label={
                allExpanded ? "Collapse unchanged lines" : "Expand all lines"
              }
              aria-pressed={allExpanded}
              onClick={onToggleAllExpanded}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              {allExpanded ?
                <FoldVertical className="text-muted-foreground" />
              : <UnfoldVertical className="text-muted-foreground" />}
            </Button>
          </Hinted>
        )}
      </div>
      {!file.isBinary && (
        <FileStat additions={file.additions} deletions={file.deletions} />
      )}
      {action}
    </header>
  )
}

// Stands in for the header of a card far from the screen, laid out the same but without the controls, whose
// tooltips and checkbox cost far more to mount across thousands of cards.
export function StaticFileCardHeader({
  allExpanded,
  canExpandAll,
  collapsed,
  file,
  markDisabled,
  markLabel,
  marked,
}: {
  allExpanded: boolean
  canExpandAll: boolean
  collapsed: boolean
  file: ChangedFile
  markDisabled: boolean
  markLabel: string
  marked: boolean
}) {
  return (
    <header className="diff-file-card-header">
      <div className="diff-file-card-controls">
        <span className="diff-file-card-toggle">
          {collapsed ?
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
          : <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />}
          <FileStatusLetter letter={statusLetter(file)} />
          <FileCardPath file={file} />
        </span>
        <span
          aria-hidden="true"
          className="inline-flex size-6 shrink-0 items-center justify-center"
        >
          <Copy className="size-3 text-muted-foreground" />
        </span>
        {canExpandAll && (
          <span
            aria-hidden="true"
            className="inline-flex size-6 shrink-0 items-center justify-center"
          >
            {allExpanded ?
              <FoldVertical className="size-3 text-muted-foreground" />
            : <UnfoldVertical className="size-3 text-muted-foreground" />}
          </span>
        )}
      </div>
      {!file.isBinary && (
        <FileStat additions={file.additions} deletions={file.deletions} />
      )}
      <span className="diff-file-card-mark">
        {markLabel}
        <span
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input dark:bg-input/30",
            marked &&
              "border-primary bg-primary text-primary-foreground dark:bg-primary",
            markDisabled && "opacity-50",
          )}
        >
          {marked && <CheckIcon className="size-3.5" />}
        </span>
      </span>
    </header>
  )
}

export function UnchangedFileNotice({
  data,
  onShowFile,
}: {
  data: DiffData
  onShowFile: () => void
}) {
  if (isEmptyFile(data)) {
    return <p className="diff-file-card-notice">Empty file</p>
  }
  const normalized = (content: string | null) =>
    data.stripTrailingCr ? content?.replaceAll("\r\n", "\n") : content
  return (
    <p className="diff-file-card-notice">
      {normalized(data.oldFile.content) === normalized(data.newFile.content) ?
        "No content changes"
      : "Only whitespace changed"}
      <Button onClick={onShowFile} size="xs" type="button" variant="outline">
        Show file
      </Button>
    </p>
  )
}

export function FileCardBody({
  children,
  entry,
  expanded,
  file,
  onExpand,
  placeholderHeight,
}: {
  children: ReactNode
  entry: DiffEntry | undefined
  expanded: boolean
  file: ChangedFile
  onExpand: () => void
  placeholderHeight: number
}) {
  const svg = useMemo(
    () =>
      entry?.state === "loaded" ?
        {
          newBinary:
            isSvgPath(file.newPath) ?
              svgContent(entry.data.newFile.content)
            : null,
          oldBinary:
            isSvgPath(file.oldPath) ?
              svgContent(entry.data.oldFile.content)
            : null,
        }
      : { newBinary: null, oldBinary: null },
    [entry, file],
  )
  const oldImage = isImagePath(file.oldPath)
  const newImage = isImagePath(file.newPath)

  if (isLargeDiff(file) && !expanded) {
    return (
      <p className="diff-file-card-notice">
        Large diff with {(file.additions + file.deletions).toLocaleString()}{" "}
        changed lines
        <Button onClick={onExpand} size="xs" type="button" variant="outline">
          Show diff
        </Button>
      </p>
    )
  }
  if (entry?.state === "binary") {
    return (
      <BinaryDiff
        newBinary={entry.newBinary}
        newImage={newImage}
        newPath={file.newPath}
        oldBinary={entry.oldBinary}
        oldImage={oldImage}
        oldPath={file.oldPath}
      />
    )
  }
  if (entry?.state === "error") {
    if (
      file.isBinary ?
        oldImage || newImage
      : isSvgFile(file) && !isLargeDiff(file)
    ) {
      return (
        <ImageErrorPreview
          message={entry.message}
          newImage={newImage}
          oldImage={oldImage}
        />
      )
    }
    return (
      <p className="diff-file-card-notice text-destructive">{entry.message}</p>
    )
  }
  if (entry?.state === "loaded") {
    return (
      <>
        {(svg.oldBinary || svg.newBinary) && (
          <BinaryDiff
            newBinary={svg.newBinary}
            newImage
            newPath={file.newPath}
            oldBinary={svg.oldBinary}
            oldImage
            oldPath={file.oldPath}
          />
        )}
        {children}
      </>
    )
  }
  if (file.isBinary && (oldImage || newImage)) {
    return <ImagePlaceholderPreview newImage={newImage} oldImage={oldImage} />
  }
  return <div style={{ height: placeholderHeight }} />
}
