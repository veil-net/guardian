"use client"

import * as React from "react"
import { cn } from "cn"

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
import { Field, FieldContent } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ConsequenceList } from "@/components/console/consequence-list"
import { FormField, ProblemText, type FieldProblem, problemOf } from "@/components/console/form-field"
import { LabelWithInfo } from "@/components/console/info-tip"
import { PendingButton } from "@/components/console/pending-button"
import { ReasonTooltip, scrollDialog } from "@/components/console/primitives"
import { CopyCodeBlock } from "@/components/console/views/data-shared"
import { useConsole } from "@/hooks/use-console"
import { useMountedRef } from "@/hooks/use-latest"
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
  const mountedRef = useMountedRef()
  const actionRef = React.useRef<"open" | "clear" | null>(null)
  const confirmClearRef = React.useRef(false)

  React.useEffect(() => {
    return () => {
      setSecretAccessKey("")
    }
  }, [])

  const opening = open.isPending
  const clearing = clear.isPending
  const busy = opening || clearing
  const isBusy = () => actionRef.current !== null || open.isPending || clear.isPending

  function enterConfirmClear() {
    if (isBusy()) return
    clear.reset()
    confirmClearRef.current = true
    setConfirmClear(true)
  }

  function exitConfirmClear() {
    if (isBusy()) return
    clear.reset()
    confirmClearRef.current = false
    setConfirmClear(false)
  }

  function handleClose() {
    if (actionRef.current === "clear" || clear.isPending) return
    confirmClearRef.current = false
    setSecretAccessKey("")
    onClose()
  }

  function submit(e: React.FormEvent) {
    e.preventDefault()
    if (actionRef.current !== null || confirmClearRef.current || confirmClear || open.isPending || clear.isPending) {
      return
    }
    const ak = accessKeyId.trim()
    const sk = secretAccessKey.trim()
    if (!ak) return setProblem({ field: "s3-ak", message: "Access key ID is required." })
    if (!sk) return setProblem({ field: "s3-sk", message: "Secret access key is required." })
    setProblem(null)
    setError("")
    // Clear secret from React state immediately before awaiting network.
    setSecretAccessKey("")
    const saving = save
    actionRef.current = "open"
    void open
      .mutateAsync({ nodeId: node.id, accessKeyId: ak, secretAccessKey: sk, save: saving })
      .then(
        (session) => {
          if (!mountedRef.current) {
            if (saving && session.saved) {
              g.flash(`Saved sealed S3 key on ${node.name}.`)
            }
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
        if (actionRef.current === "open") actionRef.current = null
      })
  }

  return (
    <Dialog open onOpenChange={(o) => !o && handleClose()}>
      <DialogContent className={cn(scrollDialog, "sm:max-w-lg")}>
        <DialogHeader className="min-w-0 shrink-0 px-4 pt-4 pr-10">
          <DialogTitle className="min-w-0 leading-snug wrap-anywhere">
            Connect to {node.name} S3 gateway
          </DialogTitle>
          <DialogDescription className="min-w-0 wrap-anywhere">
            Paste the node&apos;s SigV4 keypair from <span className="font-mono">conflux s3 export</span>.
          </DialogDescription>
        </DialogHeader>

        {confirmClear ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
              <ConsequenceList
                items={[
                  { key: "now", when: "Now", what: `Deletes the sealed S3 keypair stored for ${node.name} in Postgres.` },
                  { key: "host", when: "Host", what: "The node's own S3 gateway credentials on disk are unchanged." },
                ]}
              />
              {clear.error && <ProblemText>{clear.error.message}</ProblemText>}
            </div>
            <DialogFooter className="mx-0 mb-0 shrink-0">
              <Button
                variant="outline"
                disabled={busy}
                focusableWhenDisabled
                className="data-disabled:opacity-50"
                onClick={exitConfirmClear}
              >
                Back
              </Button>
              <ReasonTooltip reason={opening ? "Wait for the connection attempt to finish." : null}>
                <PendingButton
                  variant="destructive"
                  disabled={opening}
                  pending={clearing}
                  pendingLabel="Clearing…"
                  focusableWhenDisabled
                  className="data-disabled:opacity-50"
                  onClick={() => {
                    if (isBusy()) return
                    actionRef.current = "clear"
                    clear.mutate(undefined, {
                      onSuccess: () => {
                        if (!mountedRef.current) return
                        g.flash(`Cleared saved S3 key on ${node.name}`)
                        onCleared()
                      },
                      onSettled: () => {
                        if (actionRef.current === "clear") actionRef.current = null
                      },
                    })
                  }}
                >
                  Clear saved key
                </PendingButton>
              </ReasonTooltip>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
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
                  <LabelWithInfo
                    htmlFor="s3-save"
                    infoLabel="About saving sealed S3 key"
                    info="Stores the keypair encrypted at rest so operators can reconnect in the S3 browser and authorize scoped agents without re-pasting the secret. The plaintext key is never returned."
                  >
                    Save sealed S3 key on this storage node
                  </LabelWithInfo>
                </FieldContent>
              </Field>
              {error && <ProblemText>{error}</ProblemText>}
            </div>
            <DialogFooter className="mx-0 mb-0 shrink-0">
              {node.hasSavedS3Credentials && (
                <ReasonTooltip reason={opening ? "Wait for the connection attempt to finish." : null}>
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={opening}
                    focusableWhenDisabled
                    className="sm:mr-auto data-disabled:opacity-50"
                    onClick={enterConfirmClear}
                  >
                    Clear saved key
                  </Button>
                </ReasonTooltip>
              )}
              <Button
                type="button"
                variant="outline"
                onClick={handleClose}
              >
                Cancel
              </Button>
              <PendingButton
                type="submit"
                pending={opening}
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
