import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { GitBranch, LoaderCircle } from "lucide-react"
import { useEffect, useState, type ReactNode } from "react"

import { Button } from "@workspace/shadcn/components/button"
import { Input } from "@workspace/shadcn/components/input"
import { onUnauthorized } from "@/lib/ipc"
import { pairDevice, sessionQuery } from "./session"

export function SessionGate({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const session = useQuery(sessionQuery)

  useEffect(
    () =>
      onUnauthorized(() => void queryClient.invalidateQueries(sessionQuery)),
    [queryClient],
  )

  if (session.isPending) return null
  if (session.data?.authenticated === false) {
    return <SignInScreen pairing={session.data.pairing} />
  }
  return children
}

export function SignInScreen({ pairing }: { pairing: boolean }) {
  useEffect(() => document.getElementById("splash")?.remove(), [])

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-6">
      <section className="flex w-full max-w-xs flex-col items-center gap-6 text-center">
        <div className="flex size-11 items-center justify-center rounded-[14px] bg-primary text-primary-foreground">
          <GitBranch className="size-5.5" />
        </div>
        <div className="grid gap-1.5">
          <h1 className="text-lg font-semibold">Sign in to Git Nav</h1>
          {pairing ?
            <p className="text-sm text-muted-foreground">
              On the computer running Git Nav, open the sharing dialog and
              choose Pair a device.
            </p>
          : <p className="text-sm text-muted-foreground">
              Open the sharing link that includes the token.{" "}
              <code className="font-mono">git-nav serve</code> prints it when it
              starts.
            </p>
          }
        </div>
        {pairing && (
          <>
            <PairingForm />
            <p className="text-sm text-muted-foreground">
              Or open the sharing link that includes the token.
            </p>
          </>
        )}
      </section>
    </main>
  )
}

function PairingForm() {
  const queryClient = useQueryClient()
  const [code, setCode] = useState("")
  const signIn = useMutation({
    mutationFn: pairDevice,
    onSuccess: async () => {
      // A session check started before pairing would answer signed out.
      await queryClient.cancelQueries(sessionQuery)
      // Requests the app made while signed out failed; it starts over with an empty cache.
      queryClient.removeQueries({
        predicate: (query) => query.queryKey[0] !== sessionQuery.queryKey[0],
      })
      queryClient.setQueryData(
        sessionQuery.queryKey,
        (session) => session && { ...session, authenticated: true },
      )
    },
  })

  return (
    <form
      className="grid w-full gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        signIn.mutate(code)
      }}
    >
      <Input
        aria-invalid={signIn.isError}
        aria-label="Pairing code"
        autoCapitalize="characters"
        autoComplete="one-time-code"
        autoCorrect="off"
        autoFocus
        className="h-9 text-center font-mono text-lg tracking-[0.3em] uppercase md:text-lg"
        onChange={(event) => {
          setCode(event.target.value.toUpperCase())
          signIn.reset()
        }}
        spellCheck={false}
        value={code}
      />
      {signIn.isError && (
        <p className="text-sm text-destructive" role="alert">
          {signIn.error.message}
        </p>
      )}
      <Button
        disabled={signIn.isPending || code.trim() === ""}
        size="lg"
        type="submit"
      >
        {signIn.isPending && <LoaderCircle className="animate-spin" />}
        Sign in
      </Button>
    </form>
  )
}
