"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import type {
  CreateIdpConnectorInput,
  CreateIdpPolicyMappingInput,
  CreateSiemForwarderInput,
  IdpCompilePreview,
  IdpConnectorView,
  IdpIdentityLinkView,
  IdpListFilters,
  IdpPolicyMappingView,
  IdpRealmSettingsView,
  IdpStatusView,
  SiemForwarderView,
  UpdateIdpConnectorInput,
  UpdateIdpPolicyMappingInput,
  UpdateIdpRealmSettingsInput,
  UpdateSiemForwarderInput,
  UpsertIdpIdentityLinkInput,
} from "@/lib/guardian/idp"
import { controlKeys } from "@/hooks/use-control"
import { dataKeys } from "@/hooks/use-data"
import { defenceKeys } from "@/hooks/use-defence"
import { policyKeys } from "@/hooks/use-policies"
import { realmKeys } from "@/hooks/use-realms"
import { jsonBody, read, retryUnlessAnswered } from "@/lib/query"

const KEY_BASE = ["idp"] as const

export const idpKeys = {
  all: KEY_BASE,
  status: [...KEY_BASE, "status"] as const,
  connectors: [...KEY_BASE, "connectors"] as const,
  links: [...KEY_BASE, "links"] as const,
  mappings: [...KEY_BASE, "mappings"] as const,
  realmSettings: (realmId: string | null) => [...KEY_BASE, "realm-settings", realmId] as const,
  siem: [...KEY_BASE, "siem"] as const,
}

export function useIdpStatus(enabled = true) {
  return useQuery({
    queryKey: idpKeys.status,
    queryFn: async () => read<IdpStatusView>(await fetch("/api/guardian/idp/status")),
    retry: retryUnlessAnswered,
    enabled,
  })
}

export function useIdpConnectors(enabled = true) {
  return useQuery({
    queryKey: idpKeys.connectors,
    queryFn: async () => read<IdpConnectorView[]>(await fetch("/api/guardian/idp/connectors")),
    retry: retryUnlessAnswered,
    enabled,
  })
}

function idpFilterQuery(filters?: IdpListFilters): string {
  if (!filters) return ""
  const qs = new URLSearchParams()
  if (filters.connectorId) qs.set("connectorId", filters.connectorId)
  if (filters.realmId) qs.set("realmId", filters.realmId)
  const s = qs.toString()
  return s ? `?${s}` : ""
}

export function idpFilterKey(base: readonly unknown[], filters?: IdpListFilters): readonly unknown[] {
  if (!filters || (!filters.connectorId && !filters.realmId)) return base
  return [
    ...base,
    {
      ...(filters.connectorId ? { connectorId: filters.connectorId } : {}),
      ...(filters.realmId ? { realmId: filters.realmId } : {}),
    },
  ] as const
}

export function useIdpLinks(enabled = true, filters?: IdpListFilters) {
  return useQuery({
    queryKey: idpFilterKey(idpKeys.links, filters),
    queryFn: async () =>
      read<IdpIdentityLinkView[]>(await fetch(`/api/guardian/idp/links${idpFilterQuery(filters)}`)),
    retry: retryUnlessAnswered,
    enabled,
  })
}

export function useIdpMappings(enabled = true, filters?: IdpListFilters) {
  return useQuery({
    queryKey: idpFilterKey(idpKeys.mappings, filters),
    queryFn: async () =>
      read<IdpPolicyMappingView[]>(await fetch(`/api/guardian/idp/mappings${idpFilterQuery(filters)}`)),
    retry: retryUnlessAnswered,
    enabled,
  })
}

export function useIdpMappingPreview(mappingId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: [...idpKeys.all, "preview", mappingId] as const,
    queryFn: async ({ signal }) =>
      read<IdpCompilePreview>(
        await fetch(
          `/api/guardian/idp/mappings/${encodeURIComponent(mappingId!)}/compile?dryRun=true`,
          { method: "POST", signal },
        ),
      ),
    enabled: enabled && Boolean(mappingId),
    gcTime: 0,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}

export function useIdpRealmSettings(realmId: string | null, enabled = true) {
  return useQuery({
    queryKey: idpKeys.realmSettings(realmId),
    queryFn: async () =>
      read<IdpRealmSettingsView>(
        await fetch(`/api/guardian/idp/realms/${encodeURIComponent(realmId!)}/settings`),
      ),
    retry: retryUnlessAnswered,
    enabled: enabled && Boolean(realmId),
  })
}

export function useSiemForwarders(enabled = true) {
  return useQuery({
    queryKey: idpKeys.siem,
    queryFn: async () => read<SiemForwarderView[]>(await fetch("/api/guardian/idp/siem")),
    retry: retryUnlessAnswered,
    enabled,
  })
}

export function useCompileIdpMapping() {
  const qc = useQueryClient()
  const invalidateKeys = (...keys: readonly (readonly unknown[])[]) =>
    Promise.all(keys.map((queryKey) => qc.invalidateQueries({ queryKey })))

  return useMutation({
    mutationFn: async ({ id, dryRun }: { id: string; dryRun: boolean }) =>
      read<IdpCompilePreview>(
        await fetch(
          `/api/guardian/idp/mappings/${encodeURIComponent(id)}/compile${dryRun ? "?dryRun=true" : ""}`,
          { method: "POST" },
        ),
      ),
    onSuccess: (data, vars) => {
      if (!vars.dryRun) {
        return invalidateKeys(
          idpKeys.mappings,
          dataKeys.root,
          policyKeys.all(data.realmId),
          controlKeys.events(data.realmId),
          controlKeys.all,
          defenceKeys.all,
        )
      }
    },
  })
}

export function useIdpMutations() {
  const qc = useQueryClient()
  const invalidateKeys = (...keys: readonly (readonly unknown[])[]) =>
    Promise.all(keys.map((queryKey) => qc.invalidateQueries({ queryKey })))
  const compileMapping = useCompileIdpMapping()

  const createConnector = useMutation({
    mutationFn: async (body: CreateIdpConnectorInput) =>
      read<IdpConnectorView>(
        await fetch("/api/guardian/idp/connectors", {
          method: "POST",
          ...jsonBody(body),
        }),
      ),
    // Request variables may carry clientSecret, webhookSecret, or scimToken; never retain in mutation cache.
    gcTime: 0,
    onSuccess: () => invalidateKeys(idpKeys.status, idpKeys.connectors),
  })

  const updateConnector = useMutation({
    mutationFn: async ({ id, body }: { id: string; body: UpdateIdpConnectorInput }) =>
      read<IdpConnectorView>(
        await fetch(`/api/guardian/idp/connectors/${encodeURIComponent(id)}`, {
          method: "PUT",
          ...jsonBody(body),
        }),
      ),
    // Request variables may carry clientSecret, webhookSecret, or scimToken; never retain in mutation cache.
    gcTime: 0,
    onSuccess: () => invalidateKeys(idpKeys.connectors, dataKeys.root, realmKeys.realms),
  })

  const deleteConnector = useMutation({
    mutationFn: async (id: string) =>
      read<{ id: string; deleted: true }>(
        await fetch(`/api/guardian/idp/connectors/${encodeURIComponent(id)}`, { method: "DELETE" }),
      ),
    onSuccess: () =>
      invalidateKeys(
        idpKeys.status,
        idpKeys.connectors,
        idpKeys.links,
        idpKeys.mappings,
        dataKeys.root,
        realmKeys.realms,
      ),
  })

  const syncConnector = useMutation({
    mutationFn: async (id: string) =>
      read<{ connector: IdpConnectorView; updatedLinks: number; error: string | null }>(
        await fetch(`/api/guardian/idp/connectors/${encodeURIComponent(id)}/sync`, {
          method: "POST",
        }),
      ),
    onSuccess: () =>
      invalidateKeys(
        idpKeys.status,
        idpKeys.connectors,
        idpKeys.links,
        // Sync can quarantine, block, or rotate keys on linked nodes across realms;
        // every realm's nodes, blocks, quarantines, and control events sit under realmKeys.realms.
        realmKeys.realms,
        controlKeys.all,
        defenceKeys.all,
      ),
  })

  const upsertLink = useMutation({
    mutationFn: async (body: UpsertIdpIdentityLinkInput) =>
      read<IdpIdentityLinkView>(
        await fetch("/api/guardian/idp/links", {
          method: "POST",
          ...jsonBody(body),
        }),
      ),
    onSuccess: () => invalidateKeys(idpKeys.status, idpKeys.links),
  })

  const deleteLink = useMutation({
    mutationFn: async (id: string) =>
      read<{ id: string; deleted: true }>(
        await fetch(`/api/guardian/idp/links/${encodeURIComponent(id)}`, { method: "DELETE" }),
      ),
    onSuccess: () => invalidateKeys(idpKeys.status, idpKeys.links),
  })

  const createMapping = useMutation({
    mutationFn: async (body: CreateIdpPolicyMappingInput) =>
      read<IdpPolicyMappingView>(
        await fetch("/api/guardian/idp/mappings", {
          method: "POST",
          ...jsonBody(body),
        }),
      ),
    onSuccess: () => invalidateKeys(idpKeys.status, idpKeys.mappings),
  })

  const updateMapping = useMutation({
    mutationFn: async ({ id, body }: { id: string; body: UpdateIdpPolicyMappingInput }) =>
      read<IdpPolicyMappingView>(
        await fetch(`/api/guardian/idp/mappings/${encodeURIComponent(id)}`, {
          method: "PUT",
          ...jsonBody(body),
        }),
      ),
    onSuccess: () => invalidateKeys(idpKeys.status, idpKeys.mappings),
  })

  const deleteMapping = useMutation({
    mutationFn: async (id: string) =>
      read<{ id: string; deleted: true }>(
        await fetch(`/api/guardian/idp/mappings/${encodeURIComponent(id)}`, { method: "DELETE" }),
      ),
    onSuccess: () =>
      invalidateKeys(
        idpKeys.status,
        idpKeys.mappings,
        dataKeys.root,
        realmKeys.realms,
        controlKeys.all,
        defenceKeys.all,
      ),
  })

  const updateRealmSettings = useMutation({
    mutationFn: async ({ realmId, body }: { realmId: string; body: UpdateIdpRealmSettingsInput }) =>
      read<IdpRealmSettingsView>(
        await fetch(`/api/guardian/idp/realms/${encodeURIComponent(realmId)}/settings`, {
          method: "PUT",
          ...jsonBody(body),
        }),
      ),
    onSuccess: (_data, vars) => invalidateKeys(idpKeys.realmSettings(vars.realmId)),
  })

  const createForwarder = useMutation({
    mutationFn: async (body: CreateSiemForwarderInput) =>
      read<SiemForwarderView>(
        await fetch("/api/guardian/idp/siem", {
          method: "POST",
          ...jsonBody(body),
        }),
      ),
    // Request variables may carry authToken; never retain in mutation cache.
    gcTime: 0,
    onSuccess: () => invalidateKeys(idpKeys.siem),
  })

  const updateForwarder = useMutation({
    mutationFn: async ({ id, body }: { id: string; body: UpdateSiemForwarderInput }) =>
      read<SiemForwarderView>(
        await fetch(`/api/guardian/idp/siem/${encodeURIComponent(id)}`, {
          method: "PUT",
          ...jsonBody(body),
        }),
      ),
    // Request variables may carry authToken; never retain in mutation cache.
    gcTime: 0,
    onSuccess: () => invalidateKeys(idpKeys.siem),
  })

  const deleteForwarder = useMutation({
    mutationFn: async (id: string) =>
      read<{ id: string; deleted: true }>(
        await fetch(`/api/guardian/idp/siem/${encodeURIComponent(id)}`, { method: "DELETE" }),
      ),
    onSuccess: () => invalidateKeys(idpKeys.siem),
  })

  const exportForwarder = useMutation({
    mutationFn: async (id: string) =>
      read<{ forwarder: SiemForwarderView; sent: number; error: string | null }>(
        await fetch(`/api/guardian/idp/siem/${encodeURIComponent(id)}/export`, {
          method: "POST",
        }),
      ),
    onSuccess: () => invalidateKeys(idpKeys.siem),
  })

  return {
    createConnector,
    updateConnector,
    deleteConnector,
    syncConnector,
    upsertLink,
    deleteLink,
    createMapping,
    updateMapping,
    deleteMapping,
    compileMapping,
    updateRealmSettings,
    createForwarder,
    updateForwarder,
    deleteForwarder,
    exportForwarder,
  }
}
