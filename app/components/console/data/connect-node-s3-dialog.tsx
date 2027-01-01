"use client"

import * as React from "react"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldContent, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ConsequenceList } from "@/components/console/consequence-list"
import { FormField, ProblemText, type FieldProblem, problemOf } from "@/components/console/form-field"
import { PendingButton } from "@/components/console/pending-button"
import { CopyCodeBlock } from "@/components/console/views/data-shared"
import { useConsole } from "@/hooks/use-console"
import { closeS3SessionKeepalive, useClearNodeS3Credentials, useOpenS3Session } from "@/hooks/use-data-s3"
import { cliS3Export, type ApiDataClusterNode, type ApiDataS3Session } from "@/lib/guardian/data"

export function ConnectNodeS3Dialog({
  realmId,
  node,
  onConnected,
  onCleared,
  onClose,
}: {
  realmId: string
  node: ApiDataClusterNode
  onConnected: (session: ApiDataS3Session) => void
  onCleared: () => void
  onClose: () => void
}) {
  const g = useConsole()
  const open = useOpenS3Session(realmId)
  const clear = useClearNodeS3Credentials(realmId, node.id)

  const [accessKeyId, setAccessKeyId] = React.useState(node.dataS3AccessKeyId ?? "")
  const [secretAccessKey, setSecretAccessKey] = React.useState("")
  const [save, setSave] = React.useState(false)
  const [confirmClear, setConfirmClear] = React.useState(false)
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)
  const [error, setError] = React.useState("")
  const mountedRef = React.useRef(true)
  const openInFlightRef = React.useRef(false)
  const clearInFlightRef = React.useRef(false)

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      setSecretAccessKey("")
    }
  }, [])

  const clearing = clear.isPending
  const isClearing = () => clear.isPending || clearInFlightRef.current
  const busy = open.isPending || clear.isPending
  const isBusy = () => open.isPending || openInFlightRef.current || clear.isPending || clearInFlightRef.current

  function handleClose() {
    if (isClearing()) return
    setSecretAccessKey("")
    onClose()
  }

  function submit(e: React.FormEvent) {
    e.preventDefault()
    if (isBusy()) return
    const ak = accessKeyId.trim()
    const sk = secretAccessKey.trim()
    if (!ak) return setProblem({ field: "s3-ak", message: "Access key ID is required." })
    if (!sk) return setProblem({ field: "s3-sk", message: "Secret access key is required." })
    setProblem(null)
    setError("")
    // Clear secret from React state immediately before awaiting network.
    setSecretAccessKey("")
    openInFlightRef.current = true
    void open
      .mutateAsync({ nodeId: node.id, accessKeyId: ak, secretAccessKey: sk, save })
      .then(
        (session) => {
          if (!mountedRef.current) {
            closeS3SessionKeepalive(session.realmId, session.sessionId)
            return
          }
          onConnected(session)
        },
        (err: unknown) => {
          if (mountedRef.current) setError(err instanceof Error ? err.message : String(err))
        }
      )
      .finally(() => {
        openInFlightRef.current = false
      })
  }

  return (
    <Dialog open onOpenChange={(o) => !o && handleClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Connect to {node.name} S3 gateway</DialogTitle>
          <DialogDescription>
            Paste the node&apos;s SigV4 keypair from <span className="font-mono">conflux s3 export</span>.
          </DialogDescription>
        </DialogHeader>

        {confirmClear ? (
          <div className="flex flex-col gap-4">
            <ConsequenceList
              items={[
                { key: "now", when: "Now", what: `Deletes the sealed S3 keypair stored for ${node.name} in Postgres.` },
                { key: "host", when: "Host", what: "The node's own S3 gateway credentials on disk are unchanged." },
              ]}
            />
            {clear.error && <ProblemText>{clear.error.message}</ProblemText>}
            <DialogFooter>
              <Button
                variant="outline"
                disabled={clearing}
                focusableWhenDisabled
                className="data-disabled:opacity-50"
                onClick={() => {
                  if (isClearing()) return
                  setConfirmClear(false)
                }}
              >
                Back
              </Button>
              <PendingButton
                variant="destructive"
                pending={clear.isPending}
                pendingLabel="Clearing…"
                focusableWhenDisabled
                className="data-disabled:opacity-50"
                onClick={() => {
                  if (isBusy()) return
                  clearInFlightRef.current = true
                  clear.mutate(undefined, {
                    onSuccess: () => {
                      g.flash(`Cleared saved S3 key on ${node.name}`)
                      onCleared()
                    },
                    onSettled: () => {
                      clearInFlightRef.current = false
                    },
                  })
                }}
              >
                Clear saved key
              </PendingButton>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={submit} className="flex flex-col gap-4">
            <CopyCodeBlock prompt lines={[cliS3Export()]} label="Copy export command" />
            <FormField id="s3-ak" label="Access key ID" hint="Starts with VN…" problem={problemOf(problem, "s3-ak")}>
              {(aria) => (
                <Input
                  autoComplete="off"
                  className="font-mono"
                  value={accessKeyId}
                  onChange={(e) => setAccessKeyId(e.target.value)}
                  {...aria}
                />
              )}
            </FormField>
            <FormField id="s3-sk" label="Secret access key" problem={problemOf(problem, "s3-sk")}>
              {(aria) => (
                <Input
                  type="password"
                  autoComplete="off"
                  className="font-mono"
                  value={secretAccessKey}
                  onChange={(e) => setSecretAccessKey(e.target.value)}
                  {...aria}
                />
              )}
            </FormField>
            <Field orientation="horizontal">
              <Checkbox id="s3-save" checked={save} onCheckedChange={(v) => setSave(v === true)} />
              <FieldContent>
                <FieldLabel htmlFor="s3-save">Save sealed S3 key on this storage node</FieldLabel>
                <p className="text-xs text-muted-foreground">
                  Encrypted at rest with AES-256-GCM (<span className="font-mono">SealService</span>). Enables one-click Explorer reconnects and scoped MCP agents; never returned in plaintext.
                </p>
              </FieldContent>
            </Field>
            {error && <ProblemText>{error}</ProblemText>}
            <DialogFooter>
              {node.hasSavedS3Credentials && (
                <Button
                  type="button"
                  variant="destructive"
                  disabled={busy}
                  focusableWhenDisabled
                  className="sm:mr-auto data-disabled:opacity-50"
                  onClick={() => {
                    if (isBusy()) return
                    setConfirmClear(true)
                  }}
                >
                  Clear saved key
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                disabled={clearing}
                focusableWhenDisabled
                className="data-disabled:opacity-50"
                onClick={handleClose}
              >
                Cancel
              </Button>
              <PendingButton
                type="submit"
                pending={open.isPending}
                pendingLabel="Connecting…"
                focusableWhenDisabled
                className="data-disabled:opacity-50"
              >
                {save ? "Connect and save" : "Connect for session"}
              </PendingButton>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
