import { create } from "zustand"

import type { AgentTask } from "@/lib/guardian/api-types"

/** The dialog open over the console, with whatever it was opened for. */
type Overlay =
  | { kind: "commission"; realmId: string }
  /** Commissioning an observer from Discovery: no anchor, no overlay address, flows on. */
  | { kind: "commission-observer"; realmId: string }
  /** Commissioning a Defence sensor / active-defence node directly from Defence. */
  | { kind: "commission-defence"; realmId: string }
  /** Commissioning a PQC RAID storage node directly from Data. */
  | { kind: "commission-data"; realmId: string }
  /**
   * A node's manifest. Straight after commissioning it came back with the node,
   * and is held only while this dialog is open; otherwise it is fetched.
   */
  | { kind: "manifest"; nodeId: string; reissue: boolean; manifest?: string }
  | { kind: "new-realm" }
  | { kind: "archive-realm"; realmId: string }
  | { kind: "revoke"; nodeId: string }
  | { kind: "delete-node"; nodeId: string }
  | { kind: "block" | "unblock"; nodeId: string }
  | { kind: "quarantine" | "unquarantine" | "kill-flows" | "rekey" | "snapshot"; nodeId: string }
  | { kind: "control-credential"; realmId: string }
  | { kind: "new-account" }
  | { kind: "provision-member"; realmId: string }
  /**
   * A temporary password, held only while this dialog is open: answered once
   * by the API, shown once here, and gone when it closes.
   */
  | { kind: "account-password"; username: string; password: string; created: boolean; realmName?: string }
  | { kind: "account-enable" | "account-reset" | "account-delete"; accountId: string }
  | { kind: "issue-certificate"; authorityId?: string }
  | { kind: "renew-certificate" | "revoke-certificate"; serial: string }
  | { kind: "new-authority" }
  | { kind: "watch-endpoint" }
  /** A signed evidence pack, in steps: for these frameworks, and the period and realm the page showed, if any. */
  | { kind: "evidence-pack"; frameworks?: string[]; from?: string; to?: string; realms?: string[] }
  | { kind: "rotate-keys" }
  | { kind: "start-review" }
  | { kind: "new-audit" }
  | { kind: "new-service-account" }
  /** `own`: the person's own agent's account, changed as its owner (`/agent/account`). */
  | { kind: "toggle-service-account"; serviceAccountId: string; own?: true }
  | { kind: "rotate-service-account"; serviceAccountId: string }
  | { kind: "delete-service-account"; serviceAccountId: string; own?: true }
  /** `next`: the step after it, where it is the result of a flow ("connect your AI client on Setup's step 2"). */
  | { kind: "service-account-secret"; name: string; clientId: string; clientSecret: string; rotated: boolean; mcpUrl?: string; next?: string }
  /** The person's own agent: turning a task on (the first makes the account), a new secret, an AI client unlinked. */
  | { kind: "agent-turn-on"; task: AgentTask }
  | { kind: "agent-rotate" }
  | { kind: "agent-unlink"; linkId: string; client: string }

/** The tabs of a node's sheet, under its name and state. */
type NodeTab = "overview" | "defence" | "telemetry" | "flows" | "access" | "renewals"

/** Cross-page UI: which node's sheet is open, which dialog, and what was dismissed. */
interface UiState {
  /** The node whose sheet is open. */
  drawer: string | null
  /** The tab it shows. */
  drawerTab: NodeTab
  modal: Overlay | null
  bannerDismissed: boolean
  /** The certificate whose sheet is open, by serial. */
  certificate: string | null
  openCertificate: (serial: string) => void
  closeCertificate: () => void
  /** The service account whose sheet is open, by id. */
  serviceAccount: string | null
  /** It is the person's own agent's, opened from their Agent page: changed as its owner. */
  serviceAccountOwn: boolean
  openServiceAccount: (id: string, own?: boolean) => void
  closeServiceAccount: () => void
  openNode: (nodeId: string, tab?: NodeTab) => void
  setDrawerTab: (tab: NodeTab) => void
  closeNode: () => void
  openModal: (modal: Overlay) => void
  closeModal: () => void
  /**
   * Closes the dialog only if it is still this one, and says whether it did:
   * an action that finishes after its dialog was closed, or another opened,
   * leaves whatever is open now.
   */
  closeModalIf: (modal: Overlay | null) => boolean
  /**
   * Opens `next` in place of the dialog only if it is still `current`, and says
   * whether it did: an answer that lands after the dialog that asked for it was
   * closed opens nothing over whatever is there now — least of all a secret.
   */
  replaceModalIf: (current: Overlay | null, next: Overlay) => boolean
  dismissBanner: () => void
  reset: () => void
}

const useUiStore = create<UiState>()((set, get) => ({
  drawer: null,
  drawerTab: "overview",
  modal: null,
  bannerDismissed: false,
  certificate: null,
  openCertificate: (serial) => set({ certificate: serial }),
  closeCertificate: () => set({ certificate: null }),
  serviceAccount: null,
  serviceAccountOwn: false,
  openServiceAccount: (id, own = false) => set({ serviceAccount: id, serviceAccountOwn: own }),
  closeServiceAccount: () => set({ serviceAccount: null }),
  openNode: (nodeId, tab = "overview") => set({ drawer: nodeId, drawerTab: tab }),
  setDrawerTab: (drawerTab) => set({ drawerTab }),
  closeNode: () => set({ drawer: null }),
  openModal: (modal) => set({ modal }),
  closeModal: () => set({ modal: null }),
  closeModalIf: (modal) => {
    if (modal === null || get().modal !== modal) return false
    set({ modal: null })
    return true
  },
  replaceModalIf: (current, next) => {
    if (current === null || get().modal !== current) return false
    set({ modal: next })
    return true
  },
  dismissBanner: () => set({ bannerDismissed: true }),
  reset: () =>
    set({
      drawer: null,
      drawerTab: "overview",
      modal: null,
      bannerDismissed: false,
      certificate: null,
      serviceAccount: null,
      serviceAccountOwn: false,
    }),
}))

export { useUiStore, type NodeTab, type Overlay }
