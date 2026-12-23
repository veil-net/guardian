"use client"

import * as React from "react"
import { KeyRoundIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Dialog, DialogContent } from "@/components/ui/dialog"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { ChoiceList } from "@/components/console/choice-list"
import { FormField, problemOf, type FieldProblem } from "@/components/console/form-field"
import { LabelWithInfo } from "@/components/console/info-tip"
import { softBadge, StatusDot } from "@/components/console/primitives"
import { SIGNER_DOWN } from "@/components/console/protect/vocabulary"
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import { useLatest } from "@/hooks/use-latest"
import { useCommissionNode } from "@/hooks/use-nodes"
import { useConsole } from "@/hooks/use-console"
import { lowestFree } from "@/lib/guardian/address"
import {
  CARRIER_LABEL,
  DEFAULT_GENESIS_FALLBACK,
  describeFallback,
  fallbackProblem,
  previewFallbackEndpoints,
  TLS_LABEL,
  toFallbackPayload,
} from "@/lib/guardian/fallback"
import { daysLeft, fdate, plural } from "@/lib/guardian/format"
import { splitList, taintsProblem } from "@/lib/guardian/taints"
import { timeLeftTone, toneBadge } from "@/lib/guardian/tone"
import type { FallbackCarriers, FallbackTls, NodeFallback, OverlayRealm } from "@/lib/guardian/types"
import type { Overlay } from "@/stores/ui"

type CommissionOverlay = Extract<Overlay, { kind: "commission" }>

const NAME = /^[A-Za-z0-9 _-]{1,64}$/

const toInt = (ip: string) => ip.split(".").reduce((a, o) => a * 256 + Number(o), 0)

function inRange(ip: string, cidr: string) {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return false
  const [base, bits] = cidr.split("/")
  const mask = bits === "0" ? 0 : (0xffffffff << (32 - Number(bits))) >>> 0
  return ((toInt(ip) & mask) >>> 0) === ((toInt(base) & mask) >>> 0)
}

const MEMBER_STEPS: Step[] = [
  { id: "realm", label: "Realm" },
  { id: "identity", label: "Identity" },
  { id: "options", label: "Options" },
  { id: "review", label: "Review" },
]

const GENESIS_STEPS: Step[] = [
  { id: "realm", label: "Realm" },
  { id: "identity", label: "Identity" },
  { id: "fallback", label: "Stream fallback" },
  { id: "options", label: "Options" },
  { id: "review", label: "Review" },
]

export function CommissionDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const [shown, forget] = useLatest(modal?.kind === "commission" ? modal : null)
  return (
    <Dialog
      open={modal?.kind === "commission"}
      onOpenChange={(open) => !open && g.closeModal()}
      onOpenChangeComplete={(open) => !open && forget()}
    >
      <DialogContent className={stepsDialog}>
        {shown && <CommissionForm key={shown.realmId} overlay={shown} />}
      </DialogContent>
    </Dialog>
  )
}

/**
 * Commissioning, one group of decisions at a time: where the node goes, what
 * it is called and where it sits, what it exports, then every choice once more
 * before anything is signed. Each step is checked before the next, with the
 * API's own rules, so the last one fails only on what only the API can say.
 */
function CommissionForm({ overlay }: { overlay: CommissionOverlay }) {
  const g = useConsole()
  // The compartment offered is the realm's own, named for it — none in the
  // guardian realm, whose nodes carry no data — and it follows the realm picked
  // until the operator writes their own.
  const offered = (realmId: string) => {
    const r = g.realmById(realmId)
    return r && r.depth > 0 ? r.name : ""
  }
  const [ownTaints, setOwnTaints] = React.useState(false)
  const [f, setF] = React.useState({
    realm: overlay.realmId,
    name: "",
    pub: "",
    taints: offered(overlay.realmId),
    addr: "",
    desc: "",
  })
  const [gateway, setGateway] = React.useState(false)
  const [exit, setExit] = React.useState(false)
  const [fb, setFb] = React.useState<{
    carriers: FallbackCarriers
    listenPort: string
    tls: FallbackTls
    domain: string
    path: string
  }>({
    carriers: DEFAULT_GENESIS_FALLBACK.carriers,
    listenPort: String(DEFAULT_GENESIS_FALLBACK.listenPort),
    tls: DEFAULT_GENESIS_FALLBACK.tls,
    domain: "",
    path: DEFAULT_GENESIS_FALLBACK.path,
  })
  // On by default: every node guardian commissions observes its traffic — its
  // flow records and the PQC inventory, the API's `flows` — unless the operator
  // says otherwise here. The block is seeded at enrolment, so this is the one
  // place it is decided without editing the machine.
  const [flows, setFlows] = React.useState(true)
  const [dataNode, setDataNode] = React.useState(false)
  const [dataZone, setDataZone] = React.useState("")
  const [dataS3Endpoint, setDataS3Endpoint] = React.useState("")
  const [error, setError] = React.useState("")
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)
  const commission = useCommissionNode()
  const set = (k: keyof typeof f) => (v: string) => {
    if (k === "taints") setOwnTaints(true)
    setF((s) => ({ ...s, [k]: v, ...(k === "realm" && !ownTaints ? { taints: offered(v) } : {}) }))
    setError("")
    setProblem(null)
  }
  const field = (k: keyof typeof f) => ({
    value: f[k],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(k)(e.target.value),
  })

  const cr = g.realms.find((r) => r.id === f.realm) ?? g.realms[0]
  const genesis = cr.depth === 0
  const stepList = genesis ? GENESIS_STEPS : MEMBER_STEPS
  const steps = useSteps(stepList.length)
  const stepId = stepList[steps.at]?.id ?? "realm"
  // As the API will allocate it: active nodes only, within the realm's range.
  const nextAddr =
    lowestFree(
      cr.cidr,
      g.nodes.filter((n) => n.realm === cr.id && n.status === "active" && n.address).map((n) => n.address!)
    ) ?? "none free"
  const addr = f.addr.trim() || nextAddr
  const delegation = daysLeft(cr.notAfter)

  const normalizedFallback = (): NodeFallback => toFallbackPayload(fb)

  /** What is wrong with the identity step, and in which field, or null: the API's rules, before anything is asked. */
  function identityProblem(): FieldProblem | null {
    const name = f.name.trim()
    const sameRealm = g.nodes.filter((n) => n.realm === cr.id && n.status === "active")
    const at = (field: string, message: string) => ({ field, message })
    if (!name) return at("c-name", "Enter a name for the node.")
    if (!NAME.test(name)) return at("c-name", "Use letters, numbers, spaces, hyphens and underscores (up to 64 characters).")
    if (sameRealm.some((n) => n.name.toLowerCase() === name.toLowerCase())) return at("c-name", `An active node named ${name} already exists in this realm.`)
    if (genesis && !f.pub.trim()) return at("c-pub", "Enter the public address the genesis node will listen on.")
    if (!genesis) {
      const bad = taintsProblem(splitList(f.taints))
      if (bad) return at("c-taints", bad)
      if (!gateway) {
        if (f.addr.trim() && !inRange(f.addr.trim(), cr.cidr)) return at("c-addr", `${f.addr.trim()} is outside the ${cr.name} range ${cr.cidr}.`)
        if (sameRealm.some((n) => n.address === addr)) return at("c-addr", `${addr} is already in use in ${cr.name}. It can be reused in another sub-realm.`)
      }
    }
    return null
  }

  function optionsProblem(): FieldProblem | null {
    if (!dataNode) return null
    const zone = dataZone.trim()
    if (zone && (/[\x00-\x1f\x7f]/.test(zone) || new TextEncoder().encode(zone).length > 64)) {
      return { field: "c-data-zone", message: "Use up to 64 bytes with no control characters." }
    }
    const s3 = dataS3Endpoint.trim()
    if (s3) {
      if (
        s3.length > 128 ||
        /[\x00-\x1f\x7f\s/@?#]/.test(s3) ||
        (!/^overlay:([1-9]\d{0,4})$/i.test(s3) &&
          !/^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]):([1-9]\d{0,4})$/.test(s3))
      ) {
        return { field: "c-data-s3", message: "Use overlay:<port> or <ip>:<port> without URLs, credentials, or paths." }
      }
      const port = Number(s3.slice(s3.lastIndexOf(":") + 1))
      if (port < 1 || port > 65535) {
        return { field: "c-data-s3", message: "Port must be between 1 and 65535." }
      }
    }
    return null
  }

  function stepProblem(atIndex: number): FieldProblem | null {
    const id = stepList[atIndex]?.id
    if (id === "identity") return identityProblem()
    if (id === "fallback") return fallbackProblem(fb)
    if (id === "options") return optionsProblem()
    return null
  }

  async function submit() {
    if (g.signerDown) return setError(SIGNER_DOWN)
    const idProblem = identityProblem()
    if (idProblem) {
      steps.go(1)
      return setProblem(idProblem)
    }
    if (genesis) {
      const fbProblem = fallbackProblem(fb)
      if (fbProblem) {
        steps.go(2)
        return setProblem(fbProblem)
      }
    }
    const optProblem = optionsProblem()
    if (optProblem) {
      steps.go(optionsStepIndex)
      return setProblem(optProblem)
    }
    const taints = splitList(f.taints)
    const asked = g.state.modal
    try {
      // The API allocates the lowest free address when none is given for standard members.
      const res = await commission.mutateAsync({
        realmId: cr.id,
        body: {
          name: f.name.trim(),
          description: f.desc.trim() || undefined,
          publicAddr: genesis ? f.pub.trim() : undefined,
          address: !genesis && !gateway ? f.addr.trim() || undefined : undefined,
          taints: genesis || !taints.length ? undefined : taints,
          flows,
          ...(dataNode
            ? {
                dataNode: true,
                ...(dataZone.trim() ? { dataZone: dataZone.trim() } : {}),
                ...(dataS3Endpoint.trim() ? { dataS3Endpoint: dataS3Endpoint.trim() } : {}),
              }
            : {}),
          ...(genesis
            ? { fallback: normalizedFallback() }
            : gateway
              ? { gateway: true, ...(exit ? { exit: true } : {}) }
              : {}),
        },
      })
      // The manifest goes to the dialog that asked for it, if it is still open.
      // Otherwise it is dropped unseen: the node is commissioned all the same,
      // and its sheet fetches the manifest again, on the record.
      if (g.replaceModalIf(asked, { kind: "manifest", nodeId: res.node.id, reissue: false, manifest: res.manifest })) g.closeNode()
      else g.flash(`${res.node.name} commissioned. Download its manifest from the node details.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const fbPreview = previewFallbackEndpoints(f.pub, normalizedFallback())
  const optionsStepIndex = stepList.findIndex((s) => s.id === "options")
  const fallbackStepIndex = stepList.findIndex((s) => s.id === "fallback")

  return (
    <StepsForm
      title="Commission node"
      description="Generates and signs the node’s identity, delivered as one manifest file."
      steps={stepList}
      flow={steps}
      check={stepProblem}
      onSubmit={() => void submit()}
      submitLabel="Commission and sign"
      pendingLabel="Signing…"
      pending={commission.isPending}
      blocked={g.signerDown ? SIGNER_DOWN : undefined}
      error={error}
      setError={setError}
      setProblem={setProblem}
    >
      {stepId === "realm" && (
        <RealmStep
          realms={g.realms.filter((r) => g.canOperateRealm(r.id))}
          value={f.realm}
          onChange={set("realm")}
          label={g.realmLabel}
        />
      )}

      {stepId === "identity" && (
        <FieldGroup>
          <FormField id="c-name" label="Name" hint="Letters, numbers, spaces, - and _. Up to 64." problem={problemOf(problem, "c-name")}>
            {(aria) => <Input {...aria} {...field("name")} placeholder={genesis ? "genesis-4" : "gateway-3"} autoComplete="off" autoFocus />}
          </FormField>
          {genesis ? (
            <FormField
              id="c-pub"
              label="Public address"
              info={{
                label: "About the public address",
                text: "Every manifest from this guardian lists it as a bootstrap node. The UDP listener runs on the node; this stack opens no port for it.",
              }}
              hint="host:port, reachable over UDP."
              problem={problemOf(problem, "c-pub")}
            >
              {(aria) => <Input {...aria} className="font-mono" {...field("pub")} placeholder="genesis-4.example.gov:4700" />}
            </FormField>
          ) : (
            <>
              <ChoiceList
                name="c-shape"
                legend="Member shape"
                info={{
                  label: "About member shapes",
                  text: "Standard members receive an overlay IPv4 address and join the realm directly. Forward-only gateways skip IPv4 allocation and forward traffic for subnets or internet exit (conflux up --gateway).",
                }}
                value={gateway ? "gateway" : "standard"}
                onChange={(v) => {
                  const gw = v === "gateway"
                  setGateway(gw)
                  if (!gw) setExit(false)
                  else setF((s) => ({ ...s, addr: "" }))
                  setError("")
                  setProblem(null)
                }}
                choices={[
                  {
                    value: "standard",
                    title: "Standard member",
                    detail: `Gets an overlay IPv4 from ${cr.cidr} and joins the realm directly.`,
                  },
                  {
                    value: "gateway",
                    title: "Forward-only gateway",
                    detail: "No overlay IPv4; forwards subnet or internet exit traffic.",
                  },
                ]}
              />
              {gateway && (
                <Field orientation="horizontal">
                  <Checkbox id="c-exit" checked={exit} onCheckedChange={(v) => setExit(v === true)} />
                  <FieldContent>
                    <LabelWithInfo
                      htmlFor="c-exit"
                      infoLabel="About internet exit"
                      info="Marks this gateway as an internet exit in its manifest so conflux enrol prints the --serve-exit --gateway command. conflux still requires the explicit flag when starting."
                    >
                      Offer internet exit
                    </LabelWithInfo>
                    <FieldDescription>Prints the --serve-exit --gateway start command after enrolment.</FieldDescription>
                  </FieldContent>
                </Field>
              )}
              <FormField
                id="c-taints"
                label="Compartments"
                info={{
                  label: "About compartments",
                  text: "Nodes exchange data only when one carries every compartment the other carries. Left empty, conflux generates its own, which suits a single node but not a fleet.",
                }}
                hint="Comma-separated. Defaults to the realm’s name."
                problem={problemOf(problem, "c-taints")}
              >
                {(aria) => <Input {...aria} className="font-mono" {...field("taints")} placeholder={cr.name} />}
              </FormField>
              {!gateway && (
                <FormField
                  id="c-addr"
                  label="Overlay address"
                  optional
                  info={{ label: "About the overlay address", text: "Set one for a node already referenced in firewall rules." }}
                  hint={`Leave empty for the lowest free address in ${cr.cidr}.`}
                  problem={problemOf(problem, "c-addr")}
                >
                  {(aria) => <Input {...aria} className="font-mono" {...field("addr")} placeholder={`Lowest free: ${nextAddr}`} />}
                </FormField>
              )}
            </>
          )}
        </FieldGroup>
      )}

      {stepId === "fallback" && (
        <FieldGroup>
          <FormField
            id="c-fb-carriers"
            label="Stream-fallback carriers"
            info={{
              label: "About stream fallback",
              text: "Lets members reach this genesis node over TCP (TLS and/or HTTPS) when UDP is blocked. Editable later from the node details.",
            }}
          >
            {() => (
              <NativeSelect
                id="c-fb-carriers"
                className="w-full"
                value={fb.carriers}
                onChange={(e) => {
                  setFb((s) => ({ ...s, carriers: e.target.value as FallbackCarriers }))
                  setError("")
                  setProblem(null)
                }}
              >
                {(["both", "tls", "https", "none"] as const).map((c) => (
                  <NativeSelectOption key={c} value={c}>
                    {CARRIER_LABEL[c]}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </FormField>
          {fb.carriers !== "none" && (
            <>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FormField id="c-fb-tls" label="Outer TLS">
                  {() => (
                    <NativeSelect
                      id="c-fb-tls"
                      className="w-full"
                      value={fb.tls}
                      onChange={(e) => {
                        const tls = e.target.value as FallbackTls
                        setFb((s) => ({
                          ...s,
                          tls,
                          listenPort: tls === "acme" ? "443" : s.listenPort,
                          domain: tls === "self-signed" ? "" : s.domain,
                        }))
                        setError("")
                        setProblem(null)
                      }}
                    >
                      {(["self-signed", "acme"] as const).map((t) => (
                        <NativeSelectOption key={t} value={t}>
                          {TLS_LABEL[t]}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  )}
                </FormField>
                <FormField
                  id="c-fb-port"
                  label="TCP port"
                  hint={fb.tls === "acme" ? "Locked to 443 for ACME TLS-ALPN-01." : "1–65535, default 443."}
                  problem={problemOf(problem, "c-fb-port")}
                >
                  {(aria) => (
                    <Input
                      {...aria}
                      className="font-mono"
                      inputMode="numeric"
                      value={fb.listenPort}
                      disabled={fb.tls === "acme"}
                      onChange={(e) => {
                        setFb((s) => ({ ...s, listenPort: e.target.value }))
                        setError("")
                        setProblem(null)
                      }}
                    />
                  )}
                </FormField>
              </div>
              {fb.tls === "acme" && (
                <FormField
                  id="c-fb-domain"
                  label="ACME domain"
                  hint="Fully qualified DNS name pointing at this node."
                  problem={problemOf(problem, "c-fb-domain")}
                >
                  {(aria) => (
                    <Input
                      {...aria}
                      className="font-mono"
                      value={fb.domain}
                      placeholder="genesis-4.example.gov"
                      onChange={(e) => {
                        setFb((s) => ({ ...s, domain: e.target.value }))
                        setError("")
                        setProblem(null)
                      }}
                    />
                  )}
                </FormField>
              )}
              {(fb.carriers === "https" || fb.carriers === "both") && (
                <FormField
                  id="c-fb-path"
                  label="HTTPS path"
                  hint="Subpath starting with /, default /anchor."
                  problem={problemOf(problem, "c-fb-path")}
                >
                  {(aria) => (
                    <Input
                      {...aria}
                      className="font-mono"
                      value={fb.path}
                      placeholder="/anchor"
                      onChange={(e) => {
                        setFb((s) => ({ ...s, path: e.target.value }))
                        setError("")
                        setProblem(null)
                      }}
                    />
                  )}
                </FormField>
              )}
              <div className="flex flex-col gap-1 bg-muted px-3 py-2.5 text-xs">
                <span className="text-foreground/60">Advertised to the fleet</span>
                {fbPreview.map((url) => (
                  <span key={url} className="font-mono wrap-anywhere">
                    {url}
                  </span>
                ))}
              </div>
            </>
          )}
        </FieldGroup>
      )}

      {stepId === "options" && (
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="c-desc">
              Description <span className="font-normal text-muted-foreground">optional</span>
            </FieldLabel>
            <Input id="c-desc" {...field("desc")} placeholder="Location and responsible team" autoFocus />
          </Field>
          <Field orientation="horizontal">
            <Checkbox id="c-flows" checked={flows} onCheckedChange={(v) => setFlows(v === true)} />
            <FieldContent>
              <LabelWithInfo
                htmlFor="c-flows"
                infoLabel="About observing traffic"
                info={`The node starts with conflux ${genesis ? "seed" : "up"} --observe. It records which services and applications the node reaches, on the host network and the overlay, never their content: flow records and the PQC inventory. To turn it off later, run conflux ${genesis ? "seed" : "up"} --no-observe on the node; to turn it on later, use the command the PQC inventory shows.`}
              >
                Observe traffic
              </LabelWithInfo>
              <FieldDescription>Auditors see its connections, traffic volume and quantum risk, never the content.</FieldDescription>
            </FieldContent>
          </Field>
          <Field orientation="horizontal">
            <Checkbox
              id="c-datanode"
              checked={dataNode}
              onCheckedChange={(v) => {
                const next = v === true
                setDataNode(next)
                if (!next) {
                  setDataZone("")
                  setDataS3Endpoint("")
                }
                setError("")
                setProblem(null)
              }}
            />
            <FieldContent>
              <LabelWithInfo
                htmlFor="c-datanode"
                infoLabel="About storage nodes"
                info={`Adds dataNode: true to the manifest so conflux enrol prints the ${genesis || gateway ? "--data" : "conflux datanode"} start command. S3 credentials stay on the node and are never stored by Guardian.`}
              >
                Storage node (PQC RAID)
              </LabelWithInfo>
              <FieldDescription>Contributes erasure-coded encrypted shard storage to the realm.</FieldDescription>
            </FieldContent>
          </Field>
          {dataNode && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormField
                id="c-data-zone"
                label="Site / zone"
                optional
                hint="Failure-domain label (max 64 bytes)."
                problem={problemOf(problem, "c-data-zone")}
              >
                {(aria) => (
                  <Input
                    {...aria}
                    className="font-mono"
                    value={dataZone}
                    onChange={(e) => {
                      setDataZone(e.target.value)
                      setError("")
                      setProblem(null)
                    }}
                    placeholder="hq-rack-a"
                  />
                )}
              </FormField>
              <FormField
                id="c-data-s3"
                label="S3 endpoint hint"
                optional
                hint="Display-only overlay:<port> or <ip>:<port>. Never credentials."
                problem={problemOf(problem, "c-data-s3")}
              >
                {(aria) => (
                  <Input
                    {...aria}
                    className="font-mono"
                    value={dataS3Endpoint}
                    onChange={(e) => {
                      setDataS3Endpoint(e.target.value)
                      setError("")
                      setProblem(null)
                    }}
                    placeholder="overlay:9000"
                  />
                )}
              </FormField>
            </div>
          )}
        </FieldGroup>
      )}

      {stepId === "review" && (
        <StepsReview
          label="What will be signed"
          onEdit={(i) => {
            setError("")
            steps.go(i)
          }}
          rows={[
            ["Realm", `${g.realmLabel(cr)} · ${genesis ? "Genesis" : "Member"}`, 0],
            ["Name", f.name.trim(), 1],
            ...(genesis
              ? ([
                  ["Mode", "Seed · Relay", 0],
                  ["Public address", f.pub.trim(), 1],
                  ["Stream fallback", describeFallback(normalizedFallback()), fallbackStepIndex],
                ] as [string, string, number][])
              : ([
                  [
                    "Mode",
                    gateway ? (exit ? "Forward-only gateway · Internet exit" : "Forward-only gateway") : "Standard member",
                    1,
                  ],
                  ["Compartments", splitList(f.taints).join(", ") || "Generated by conflux", 1],
                  [
                    "Overlay address",
                    gateway ? "None · gateway mode" : f.addr.trim() || `${nextAddr} · lowest free`,
                    1,
                  ],
                ] as [string, string, number][])),
            ["Description", f.desc.trim() || "—", optionsStepIndex],
            ["Observe traffic", flows ? "On · flow records and PQC inventory" : "Off", optionsStepIndex],
            [
              "Storage node",
              dataNode ? (dataZone.trim() ? `On · ${dataZone.trim()}` : "On · PQC RAID data node") : "Off",
              optionsStepIndex,
            ],
            ...(dataNode && dataS3Endpoint.trim()
              ? ([["S3 endpoint hint", dataS3Endpoint.trim(), optionsStepIndex]] as [string, string, number][])
              : []),
          ]}
        >
          {!genesis && delegation <= 30 && (
            <div className="flex gap-2.5 bg-foreground/8 px-3 py-2.5 text-xs/relaxed">
              <StatusDot tone={timeLeftTone(delegation)} className="mt-1 size-2" />
              <span>
                Its credential is capped by the {cr.name} delegation, which ends on {fdate(cr.notAfter)} (in {plural(Math.max(0, delegation), "day")}).
              </span>
            </div>
          )}
          <div className="flex gap-2.5 bg-muted px-3 py-2.5 text-xs/relaxed">
            <KeyRoundIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span>The manifest contains the node’s secret. It is shown once after signing; later downloads are logged.</span>
          </div>
        </StepsReview>
      )}
    </StepsForm>
  )
}

/** Where the node goes, as one choice among the realms the chain allows. Its role follows from the pick. */
function RealmStep({
  realms,
  value,
  onChange,
  label,
}: {
  realms: OverlayRealm[]
  value: string
  onChange: (id: string) => void
  label: (r: OverlayRealm) => string
}) {
  const g = useConsole()
  return (
    <ChoiceList
      name="c-realm"
      legend="Realm"
      info={{
        label: "About realms and roles",
        text: "The guardian realm holds genesis nodes: publicly reachable, relaying for every sub-realm, carrying no user data. A sub-realm holds member nodes, which exchange data only within it.",
      }}
      value={value}
      onChange={onChange}
      choices={realms.map((r) => {
        const count = g.nodeCount(r.id)
        // The guardian realm's genesis nodes renew under the realm credential; a sub-realm's under its delegation.
        // A manager is not told the guardian realm's credential: its row says no time then.
        const days = r.depth === 0 ? (g.credential.notAfter ? g.credential.days : null) : daysLeft(r.notAfter)
        return {
          value: r.id,
          title: label(r),
          detail: (
            <span className="font-mono">
              {r.cidr} · {count} {count === 1 ? "node" : "nodes"}
            </span>
          ),
          aside: (
            <span className="flex flex-col items-end gap-1">
              {r.depth === 0 ? (
                <Badge variant="secondary" className={softBadge}>
                  Genesis
                </Badge>
              ) : (
                <Badge variant="outline" className={toneBadge.muted}>
                  Member
                </Badge>
              )}
              {days !== null && (
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                  <StatusDot tone={timeLeftTone(days)} className="size-2" />
                  {r.depth === 0 ? "Credential" : "Delegation"} {days < 0 ? "expired" : `${days} d`}
                </span>
              )}
            </span>
          ),
        }
      })}
      note="Moving a node to another realm later requires commissioning it again."
    />
  )
}
