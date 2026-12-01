import { useId, type ComponentProps } from "react"

// Radix describes its trigger by the tooltip only while that is open, and the tooltip spells out the same status.
export function ChipButton({
  "aria-describedby": tooltip,
  children,
  status,
  ...props
}: ComponentProps<"button"> & { status: string | null }) {
  const statusId = useId()
  return (
    <button
      aria-describedby={tooltip ?? (status ? statusId : undefined)}
      {...props}
    >
      {children}
      {status && (
        <span hidden id={statusId}>
          {status}
        </span>
      )}
    </button>
  )
}
