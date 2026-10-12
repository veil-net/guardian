import { create } from "zustand"

import type { ConfluxNode } from "@/lib/guardian/types"

/** The dialog open over the console, with whatever it was opened for. */
type Overlay =
  | { kind: "commission"; realmId: string }
  | { kind: "manifest"; node: ConfluxNode; reissue: boolean; manifest?: string }
  | { kind: "new-realm" }
  | { kind: "rename-realm"; realmId: string }
  | { kind: "archive-realm"; realmId: string }
  | { kind: "revoke"; nodeId: string }
  | { kind: "block" | "unblock" | "taints" | "subnets"; nodeId: string }
  | { kind: "control-credential"; realmId: string }
  | { kind: "new-account" }
  /**
   * A temporary password, held only while this dialog is open: answered once
   * by the API, shown once here, and gone when it closes.
   */
  | { kind: "account-password"; username: string; password: string; created: boolean }
  | { kind: "account-role" | "account-enable" | "account-reset" | "account-delete"; accountId: string }

/** The tabs under a node's facts in its sheet. */
type NodeTab = "metrics" | "flows"

/** Cross-page UI: which node's sheet is open, which dialog, and what was dismissed. */
interface UiState {
  /** The node whose sheet is open. */
  drawer: string | null
  /** The tab it shows under the node's facts. */
  drawerTab: NodeTab
  modal: Overlay | null
  bannerDismissed: boolean
  openNode: (nodeId: string, tab?: NodeTab) => void
  setDrawerTab: (tab: NodeTab) => void
  closeNode: () => void
  openModal: (modal: Overlay) => void
  closeModal: () => void
  /**
   * Closes the dialog only if it is still this one: an action that finishes
   * after its dialog was closed, or another opened, leaves whatever is open now.
   */
  closeModalIf: (modal: Overlay | null) => void
  dismissBanner: () => void
  reset: () => void
}

const useUiStore = create<UiState>()((set) => ({
  drawer: null,
  drawerTab: "metrics",
  modal: null,
  bannerDismissed: false,
  openNode: (nodeId, tab = "metrics") => set({ drawer: nodeId, drawerTab: tab }),
  setDrawerTab: (drawerTab) => set({ drawerTab }),
  closeNode: () => set({ drawer: null }),
  openModal: (modal) => set({ modal }),
  closeModal: () => set({ modal: null }),
  closeModalIf: (modal) => set((s) => (modal !== null && s.modal === modal ? { modal: null } : s)),
  dismissBanner: () => set({ bannerDismissed: true }),
  reset: () => set({ drawer: null, drawerTab: "metrics", modal: null, bannerDismissed: false }),
}))

export { useUiStore, type NodeTab, type Overlay }
