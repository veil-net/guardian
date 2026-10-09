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

/** The tabs of a node's sheet. */
type NodeTab = "node" | "in-band" | "otlp" | "flows"

/** Cross-page UI: which node's sheet is open, which dialog, and what was dismissed. */
interface UiState {
  /** The node whose sheet is open. */
  drawer: string | null
  /** The tab it opened on: the Telemetry page opens a node on its telemetry. */
  drawerTab: NodeTab
  modal: Overlay | null
  bannerDismissed: boolean
  openNode: (nodeId: string, tab?: NodeTab) => void
  setDrawerTab: (tab: NodeTab) => void
  closeNode: () => void
  openModal: (modal: Overlay) => void
  closeModal: () => void
  dismissBanner: () => void
  reset: () => void
}

const useUiStore = create<UiState>()((set) => ({
  drawer: null,
  drawerTab: "node",
  modal: null,
  bannerDismissed: false,
  openNode: (nodeId, tab = "node") => set({ drawer: nodeId, drawerTab: tab }),
  setDrawerTab: (drawerTab) => set({ drawerTab }),
  closeNode: () => set({ drawer: null }),
  openModal: (modal) => set({ modal }),
  closeModal: () => set({ modal: null }),
  dismissBanner: () => set({ bannerDismissed: true }),
  reset: () => set({ drawer: null, drawerTab: "node", modal: null, bannerDismissed: false }),
}))

export { useUiStore, type NodeTab, type Overlay }
