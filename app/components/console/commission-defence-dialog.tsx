"use client"

import { ShieldAlertIcon } from "lucide-react"

import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldContent, FieldDescription, FieldGroup } from "@/components/ui/field"
import { CommissionRoleDialog } from "@/components/console/commission-shared"
import { LabelWithInfo } from "@/components/console/info-tip"

/**
 * Self-sufficient commissioning dialog under Defence: commissions a member or
 * genesis node with active host-defence enabled (`defense: true`) so operators
 * never need to leave Defence to deploy a sensor.
 */
export function CommissionDefenceDialog() {
  return (
    <CommissionRoleDialog
      config={{
        modalKind: "commission-defence",
        idPrefix: "d",
        title: "Commission defence node",
        description: "Signs a node identity pre-configured for active deception, canary monitoring, and host-defence reporting.",
        realmInfo: {
          label: "About defence realms",
          text: "Defence nodes join the realm you select so they can enforce tarpit, mirage, redirect, and canary policies scoped to that realm.",
        },
        nameMissing: "Enter a name for the defence node.",
        namePlaceholder: (genesis) => (genesis ? "defence-genesis-1" : "sensor-edge-01"),
        pubPlaceholder: "defence-1.example.gov:4700",
        descPlaceholder: "DMZ decoy sensor or edge gateway",
        optionsStep: { id: "options", label: "Telemetry" },
        purposeLine: "Defence sensor · Active deception enabled",
        flashSuffix: "commissioned as a defence node. Download its manifest from node details.",
        extraBody: () => ({ defense: true }),
        renderOptions: ({ flows, setFlows }) => (
          <FieldGroup>
            <div className="flex gap-2.5 border bg-muted/30 px-3 py-3 text-xs/relaxed">
              <ShieldAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-primary dark:text-sidebar-primary" />
              <span>
                Active host-defence is enabled on this node. After enrolment, bind tarpit, mirage, canary, redirect, or
                egress-freeze protections directly from Defence.
              </span>
            </div>
            <Field orientation="horizontal">
              <Checkbox id="d-flows" checked={flows} onCheckedChange={(v) => setFlows(v === true)} />
              <FieldContent>
                <LabelWithInfo
                  htmlFor="d-flows"
                  infoLabel="About flow telemetry"
                  info="Streams connection metadata and defence catch events over OTLP so catches appear in Defence and the Intrusion Detection Agent can correlate them."
                >
                  Export flow and catch telemetry
                </LabelWithInfo>
                <FieldDescription>Recommended so catches and alerts appear in real time.</FieldDescription>
              </FieldContent>
            </Field>
          </FieldGroup>
        ),
      }}
    />
  )
}
