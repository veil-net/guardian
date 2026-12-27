"use client"

import * as React from "react"
import { DatabaseIcon } from "lucide-react"

import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldContent, FieldDescription, FieldGroup } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { CommissionRoleDialog, storageFieldsProblem } from "@/components/console/commission-shared"
import { FormField, problemOf } from "@/components/console/form-field"
import { LabelWithInfo } from "@/components/console/info-tip"

/**
 * Self-sufficient commissioning dialog under Data: commissions a PQC RAID
 * storage node (`dataNode: true`) with optional failure-domain zone and
 * display-only S3 endpoint hint.
 */
export function CommissionDataNodeDialog() {
  const [zone, setZone] = React.useState("")
  const [s3, setS3] = React.useState("")

  return (
    <CommissionRoleDialog
      config={{
        modalKind: "commission-data",
        idPrefix: "dn",
        title: "Commission storage node",
        description: "Signs a PQC RAID storage node identity for erasure-coded, encrypted object storage.",
        realmInfo: {
          label: "About storage realms",
          text: "Storage nodes store encrypted shards only for buckets registered in their realm.",
        },
        nameMissing: "Enter a name for the storage node.",
        namePlaceholder: (genesis) => (genesis ? "store-genesis-1" : "store-rack-a1"),
        pubPlaceholder: "store-1.example.gov:4700",
        descPlaceholder: "NVMe array location and rack owner",
        optionsStep: { id: "storage", label: "Storage" },
        purposeLine: "PQC RAID storage node",
        flashSuffix: "commissioned as a storage node. Download its manifest from node details.",
        checkExtra: () => storageFieldsProblem(zone, s3, { zone: "dn-zone", s3: "dn-s3" }),
        onReset: () => {
          setZone("")
          setS3("")
        },
        extraBody: () => ({
          dataNode: true,
          ...(zone.trim() ? { dataZone: zone.trim() } : {}),
          ...(s3.trim() ? { dataS3Endpoint: s3.trim() } : {}),
        }),
        extraReviewRows: () => [
          ["Zone", zone.trim() || "Unassigned", 2],
          ["S3 hint", s3.trim() || "—", 2],
        ],
        renderOptions: ({ flows, setFlows, problem, clearError }) => (
          <FieldGroup>
            <div className="flex gap-2.5 border bg-muted/30 px-3 py-3 text-xs/relaxed">
              <DatabaseIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-primary dark:text-sidebar-primary" />
              <span>
                S3 credentials remain exclusively on the node host. Guardian stores only failure-domain labels and an
                optional display endpoint hint.
              </span>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormField
                id="dn-zone"
                label="Site / zone"
                optional
                hint="Failure-domain label (max 64 bytes)."
                problem={problemOf(problem, "dn-zone")}
              >
                {(aria) => (
                  <Input
                    {...aria}
                    className="font-mono"
                    value={zone}
                    onChange={(e) => {
                      setZone(e.target.value)
                      clearError()
                    }}
                    placeholder="hq-rack-a"
                  />
                )}
              </FormField>
              <FormField
                id="dn-s3"
                label="S3 endpoint hint"
                optional
                hint="overlay:<port> or <ip>:<port>. Never credentials."
                problem={problemOf(problem, "dn-s3")}
              >
                {(aria) => (
                  <Input
                    {...aria}
                    className="font-mono"
                    value={s3}
                    onChange={(e) => {
                      setS3(e.target.value)
                      clearError()
                    }}
                    placeholder="overlay:9000"
                  />
                )}
              </FormField>
            </div>
            <Field orientation="horizontal">
              <Checkbox id="dn-flows" checked={flows} onCheckedChange={(v) => setFlows(v === true)} />
              <FieldContent>
                <LabelWithInfo
                  htmlFor="dn-flows"
                  infoLabel="About telemetry export"
                  info="Exports storage metrics, shard health, and flow metadata over OTLP."
                >
                  Export telemetry and flow records
                </LabelWithInfo>
                <FieldDescription>Enables capacity, stream, and repair reporting in Data.</FieldDescription>
              </FieldContent>
            </Field>
          </FieldGroup>
        ),
      }}
    />
  )
}
