import type { DefenceMechanism } from "@/hooks/use-defence"

export const MECH_LABEL: Record<DefenceMechanism, string> = {
  tarpit: "Tarpit",
  mirage: "Mirage",
  canary: "Canary",
  "host-defense": "Host defence",
  redirect: "Redirect",
  "freeze-egress": "Freeze egress",
}
