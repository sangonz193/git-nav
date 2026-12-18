import { useMutation } from "@tanstack/react-query"
import { useEffect } from "react"

import { checkForUpdate } from "./updates"

export function UpdateCheck() {
  const { mutate } = useMutation({ mutationFn: checkForUpdate })
  useEffect(() => {
    mutate()
  }, [mutate])

  return null
}
