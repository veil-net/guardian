"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import type {
  CreateIdpConnectorInput,
  CreateIdpPolicyMappingInput,
  CreateSiemForwarderInput,
  IdpCompilePreview,
  IdpConnectorView,
  IdpIdentityLinkView,
  IdpPolicyMappingView,
  IdpRealmSettingsView,
  IdpStatusView,
  SiemForwarderView,
  UpdateIdpConnectorInput,
  UpdateIdpRealmSettingsInput,
  UpsertIdpIdentityLinkInput,
} from "@/lib/guardian/idp"

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "same-origin",
    ...init,
    headers: {
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...init?.headers,
    },
  })
  if (!res.ok) {
    let msg = `Request failed (${res.status})`
    try {
      const data = (await res.json()) as { message?: string | string[] }
      if (Array.isArray(data.message)) msg = data.message.join("; ")
      else if (typeof data.message === "string" && data.message.trim()) msg = data.message
    } catch {
      // keep fallback message
    }
    throw new Error(msg)
  }
  return (await res.json()) as T
}

const KEY_BASE = ["idp"] as const

export function useIdpStatus(enabled = true) {
  return useQuery({
    queryKey: [...KEY_BASE, "status"],
    queryFn: () => apiJson<IdpStatusView>("/api/guardian/idp/status"),
    enabled,
  })
}

export function useIdpConnectors(enabled = true) {
  return useQuery({
    queryKey: [...KEY_BASE, "connectors"],
    queryFn: () => apiJson<IdpConnectorView[]>("/api/guardian/idp/connectors"),
    enabled,
  })
}

export function useIdpLinks(enabled = true) {
  return useQuery({
    queryKey: [...KEY_BASE, "links"],
    queryFn: () => apiJson<IdpIdentityLinkView[]>("/api/guardian/idp/links"),
    enabled,
  })
}

export function useIdpMappings(enabled = true) {
  return useQuery({
    queryKey: [...KEY_BASE, "mappings"],
    queryFn: () => apiJson<IdpPolicyMappingView[]>("/api/guardian/idp/mappings"),
    enabled,
  })
}

export function useIdpRealmSettings(realmId: string | null, enabled = true) {
  return useQuery({
    queryKey: [...KEY_BASE, "realm-settings", realmId],
    queryFn: () =>
      apiJson<IdpRealmSettingsView>(
        `/api/guardian/idp/realms/${encodeURIComponent(realmId!)}/settings`,
      ),
    enabled: enabled && Boolean(realmId),
  })
}

export function useSiemForwarders(enabled = true) {
  return useQuery({
    queryKey: [...KEY_BASE, "siem"],
    queryFn: () => apiJson<SiemForwarderView[]>("/api/guardian/idp/siem"),
    enabled,
  })
}

export function useIdpMutations() {
  const qc = useQueryClient()
  const invalidate = () => qc.invalidateQueries({ queryKey: KEY_BASE })

  const createConnector = useMutation({
    mutationFn: (body: CreateIdpConnectorInput) =>
      apiJson<IdpConnectorView>("/api/guardian/idp/connectors", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: invalidate,
  })

  const updateConnector = useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateIdpConnectorInput }) =>
      apiJson<IdpConnectorView>(`/api/guardian/idp/connectors/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    onSuccess: invalidate,
  })

  const deleteConnector = useMutation({
    mutationFn: (id: string) =>
      apiJson<{ id: string; deleted: true }>(
        `/api/guardian/idp/connectors/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      ),
    onSuccess: invalidate,
  })

  const syncConnector = useMutation({
    mutationFn: (id: string) =>
      apiJson<{ connector: IdpConnectorView; updatedUsers: number; updatedDevices: number }>(
        `/api/guardian/idp/connectors/${encodeURIComponent(id)}/sync`,
        { method: "POST" },
      ),
    onSuccess: invalidate,
  })

  const upsertLink = useMutation({
    mutationFn: (body: UpsertIdpIdentityLinkInput) =>
      apiJson<IdpIdentityLinkView>("/api/guardian/idp/links", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: invalidate,
  })

  const deleteLink = useMutation({
    mutationFn: (id: string) =>
      apiJson<{ id: string; deleted: true }>(
        `/api/guardian/idp/links/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      ),
    onSuccess: invalidate,
  })

  const createMapping = useMutation({
    mutationFn: (body: CreateIdpPolicyMappingInput) =>
      apiJson<IdpPolicyMappingView>("/api/guardian/idp/mappings", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: invalidate,
  })

  const deleteMapping = useMutation({
    mutationFn: (id: string) =>
      apiJson<{ id: string; deleted: true }>(
        `/api/guardian/idp/mappings/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      ),
    onSuccess: invalidate,
  })

  const compileMapping = useMutation({
    mutationFn: ({ id, dryRun }: { id: string; dryRun: boolean }) =>
      apiJson<IdpCompilePreview>(
        `/api/guardian/idp/mappings/${encodeURIComponent(id)}/compile${dryRun ? "?dryRun=true" : ""}`,
        { method: "POST" },
      ),
    onSuccess: (_data, vars) => {
      if (!vars.dryRun) invalidate()
    },
  })

  const updateRealmSettings = useMutation({
    mutationFn: ({ realmId, body }: { realmId: string; body: UpdateIdpRealmSettingsInput }) =>
      apiJson<IdpRealmSettingsView>(
        `/api/guardian/idp/realms/${encodeURIComponent(realmId)}/settings`,
        {
          method: "PUT",
          body: JSON.stringify(body),
        },
      ),
    onSuccess: invalidate,
  })

  const createForwarder = useMutation({
    mutationFn: (body: CreateSiemForwarderInput) =>
      apiJson<SiemForwarderView>("/api/guardian/idp/siem", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: invalidate,
  })

  const deleteForwarder = useMutation({
    mutationFn: (id: string) =>
      apiJson<{ id: string; deleted: true }>(
        `/api/guardian/idp/siem/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      ),
    onSuccess: invalidate,
  })

  const exportForwarder = useMutation({
    mutationFn: (id: string) =>
      apiJson<{ forwarder: SiemForwarderView; sent: number; error: string | null }>(
        `/api/guardian/idp/siem/${encodeURIComponent(id)}/export`,
        { method: "POST" },
      ),
    onSuccess: invalidate,
  })

  return {
    createConnector,
    updateConnector,
    deleteConnector,
    syncConnector,
    upsertLink,
    deleteLink,
    createMapping,
    deleteMapping,
    compileMapping,
    updateRealmSettings,
    createForwarder,
    deleteForwarder,
    exportForwarder,
  }
}
