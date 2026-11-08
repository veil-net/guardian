"use client"

import { queryOptions, useInfiniteQuery, useMutation, useQuery, type QueryClient } from "@tanstack/react-query"

import type {
  ApiAuthority,
  ApiCertificate,
  ApiCertificateDetail,
  ApiCertRequest,
  ApiCertToolkit,
  ApiEndpoint,
  ApiIssued,
  ApiPage,
  ApiPkiEvent,
  CertProfile,
  KeyAlgorithm,
  RevocationReason,
} from "@/lib/guardian/api-types"
import { byId, jsonBody, pageItems, putEntry, read, retryUnlessAnswered, type ById, type RecordRange } from "@/lib/query"
import { useRefresh } from "@/hooks/use-refresh"

/**
 * Certificate management, made and checked by conflux cert in the API: the
 * authorities this guardian keeps, what they issued, and the TLS endpoints it
 * probes. Auditor and up read it all.
 *
 *     ["pki", "toolkit"]                       whether conflux can make certificates
 *     ["pki", "authorities"]                   the authorities, by id
 *     ["pki", "certificates"]                  every certificate, by serial
 *     ["pki", "certificates", serial]          one, with its chain checked and its record
 *     ["pki", "endpoints"]                     the endpoints probed, by id
 *     ["pki", "events"]                        the record, newest first, a page at a time
 *
 * A certificate's own key is its serial, as conflux prints it.
 */
const pkiKeys = {
  pki: ["pki"] as const,
  toolkit: ["pki", "toolkit"] as const,
  authorities: ["pki", "authorities"] as const,
  authority: (id: string) => [...pkiKeys.authorities, id] as const,
  certificates: ["pki", "certificates"] as const,
  certificate: (serial: string) => [...pkiKeys.certificates, serial] as const,
  endpoints: ["pki", "endpoints"] as const,
  endpoint: (id: string) => [...pkiKeys.endpoints, id] as const,
  events: ["pki", "events"] as const,
}

const enc = encodeURIComponent
const PKI = "/api/guardian/pki"
/** A serial in a path: its hex alone, which the API reads either way. */
const serialPath = (serial: string) => `${PKI}/certificates/${enc(serial.replace(/:/g, ""))}`

const bySerial = (list: ApiCertificate[]): ById<ApiCertificate> => Object.fromEntries(list.map((c) => [c.serial, c]))

/** The read only this page makes polls from it, a minute apart, as the inventory's does. */
const POLL = 60_000

const toolkitQuery = () =>
  queryOptions({
    queryKey: pkiKeys.toolkit,
    queryFn: async () => read<ApiCertToolkit>(await fetch(`${PKI}/toolkit`)),
    retry: retryUnlessAnswered,
    staleTime: 5 * 60_000,
  })

const authoritiesQuery = (poll: boolean) =>
  queryOptions({
    queryKey: pkiKeys.authorities,
    queryFn: async () => byId(await read<ApiAuthority[]>(await fetch(`${PKI}/authorities`))),
    refetchInterval: poll ? POLL : false,
    retry: retryUnlessAnswered,
  })

const certificatesQuery = (poll: boolean) =>
  queryOptions({
    queryKey: pkiKeys.certificates,
    queryFn: async () => bySerial(await read<ApiCertificate[]>(await fetch(`${PKI}/certificates`))),
    refetchInterval: poll ? POLL : false,
    retry: retryUnlessAnswered,
  })

const certificateQuery = (serial: string) =>
  queryOptions({
    queryKey: pkiKeys.certificate(serial),
    queryFn: async () => read<ApiCertificateDetail>(await fetch(serialPath(serial))),
    retry: retryUnlessAnswered,
  })

const endpointsQuery = (poll: boolean) =>
  queryOptions({
    queryKey: pkiKeys.endpoints,
    queryFn: async () => byId(await read<ApiEndpoint[]>(await fetch(`${PKI}/endpoints`))),
    refetchInterval: poll ? POLL : false,
    retry: retryUnlessAnswered,
  })

function useCertToolkit({ enabled }: { enabled: boolean }) {
  return useQuery({ ...toolkitQuery(), enabled })
}

function useAuthorities({ enabled, poll }: { enabled: boolean; poll: boolean }) {
  return useQuery({ ...authoritiesQuery(poll), enabled })
}

function useCertificates({ enabled, poll }: { enabled: boolean; poll: boolean }) {
  return useQuery({ ...certificatesQuery(poll), enabled })
}

/** One certificate with its chain checked now, while its sheet is open. */
function useCertificate(serial: string | null) {
  return useQuery({ ...certificateQuery(serial ?? ""), enabled: serial !== null })
}

function useEndpoints({ enabled, poll }: { enabled: boolean; poll: boolean }) {
  return useQuery({ ...endpointsQuery(poll), enabled })
}

/** A certificate written back into the list, and its sheet asked again. */
function putCertificate(client: QueryClient, cert: ApiCertificate) {
  client.setQueryData<ById<ApiCertificate>>(pkiKeys.certificates, (map) => (map ? { ...map, [cert.serial]: cert } : map))
  return client.invalidateQueries({ queryKey: pkiKeys.certificate(cert.serial), exact: true })
}

/**
 * The record, read again: every write below adds to `pki_events`, which no
 * answer carries. A probe adds only when what it found changed, which the API
 * alone knows.
 */
const recorded = (client: QueryClient) => client.invalidateQueries({ queryKey: pkiKeys.events, exact: true })

/** `POST /pki/requests`: what a signing request asks for, before anything is issued for it. */
function useInspectRequest() {
  return useMutation({
    mutationFn: async (request: string) =>
      read<ApiCertRequest>(await fetch(`${PKI}/requests`, { method: "POST", ...jsonBody({ request }) })),
  })
}

interface IssueAsk {
  authorityId: string
  request?: string
  algorithm?: KeyAlgorithm
  passphrase?: string
  commonName?: string
  names?: string[]
  profile: CertProfile
  days?: number
}

/**
 * `POST /pki/certificates`. A key made here comes back once, in a PKCS#12
 * file: gone from the mutation cache once the dialog lets go of it.
 */
function useIssueCertificate() {
  return useMutation({
    mutationFn: async (ask: IssueAsk) =>
      read<ApiIssued>(await fetch(`${PKI}/certificates`, { method: "POST", ...jsonBody(ask) })),
    gcTime: 0,
    onSuccess: ({ certificate }, _ask, _result, { client }) => putCertificate(client, certificate),
    // Its authority's counts, the endpoint it is now watched on, and the record.
    onSettled: (_res, _error, _ask, _result, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: pkiKeys.authorities, exact: true }),
        client.invalidateQueries({ queryKey: pkiKeys.endpoints, exact: true }),
        recorded(client),
      ]),
  })
}

/** `POST /pki/certificates/:serial/renew`: for the same key, or a new one handed over once. */
function useRenewCertificate() {
  return useMutation({
    mutationFn: async ({ serial, ...ask }: { serial: string; passphrase?: string; days?: number }) =>
      read<ApiIssued>(await fetch(`${serialPath(serial)}/renew`, { method: "POST", ...jsonBody(ask) })),
    gcTime: 0,
    onSuccess: ({ certificate }, _ask, _result, { client }) => putCertificate(client, certificate),
    // The one it replaced now names its successor.
    onSettled: (_res, _error, { serial }, _result, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: pkiKeys.certificates, exact: true }),
        client.invalidateQueries({ queryKey: pkiKeys.certificate(serial), exact: true }),
        client.invalidateQueries({ queryKey: pkiKeys.authorities, exact: true }),
        recorded(client),
      ]),
  })
}

/** `POST /pki/certificates/:serial/revoke`: admin. Final; the authority's list is published at once. */
function useRevokeCertificate() {
  return useMutation({
    mutationFn: async ({ serial, reason }: { serial: string; reason: RevocationReason }) =>
      read<ApiCertificate>(await fetch(`${serialPath(serial)}/revoke`, { method: "POST", ...jsonBody({ reason }) })),
    onSuccess: (cert, _ask, _result, { client }) => putCertificate(client, cert),
    onSettled: (_res, _error, _ask, _result, { client }) =>
      Promise.all([client.invalidateQueries({ queryKey: pkiKeys.authorities, exact: true }), recorded(client)]),
  })
}

interface AuthorityAsk {
  name: string
  organization?: string
  purpose?: string
  intermediate: boolean
  rootAlgorithm?: KeyAlgorithm
  issuingAlgorithm?: KeyAlgorithm
  leafDays: number
  crlDays: number
}

/** `POST /pki/authorities`: admin. */
function useCreateAuthority() {
  return useMutation({
    mutationFn: async (ask: AuthorityAsk) =>
      read<ApiAuthority>(await fetch(`${PKI}/authorities`, { method: "POST", ...jsonBody(ask) })),
    onSuccess: (a, _ask, _result, { client }) => putEntry(client, pkiKeys.authorities, pkiKeys.authority(a.id), a),
    onSettled: (_res, _error, _ask, _result, { client }) => recorded(client),
  })
}

/** `PATCH /pki/authorities/:id`: admin. What it is for, and its two lifetimes. */
function useUpdateAuthority() {
  return useMutation({
    mutationFn: async ({ id, ...change }: { id: string; purpose?: string | null; leafDays?: number; crlDays?: number }) =>
      read<ApiAuthority>(await fetch(`${PKI}/authorities/${enc(id)}`, { method: "PATCH", ...jsonBody(change) })),
    onSuccess: (a, _ask, _result, { client }) => putEntry(client, pkiKeys.authorities, pkiKeys.authority(a.id), a),
    onSettled: (_res, _error, _ask, _result, { client }) => recorded(client),
  })
}

/** `POST /pki/authorities/:id/crl`: admin. Its lists again now, numbered on. */
function usePublishCrl() {
  return useMutation({
    mutationFn: async (id: string) => read<ApiAuthority>(await fetch(`${PKI}/authorities/${enc(id)}/crl`, { method: "POST" })),
    onSuccess: (a, _id, _result, { client }) => putEntry(client, pkiKeys.authorities, pkiKeys.authority(a.id), a),
    onSettled: (_res, _error, _id, _result, { client }) => recorded(client),
  })
}

/** `POST /pki/endpoints`: manager. Watched, and probed at once. */
function useWatchEndpoint() {
  return useMutation({
    mutationFn: async (ask: { host: string; port: number; serverName?: string }) =>
      read<ApiEndpoint>(await fetch(`${PKI}/endpoints`, { method: "POST", ...jsonBody(ask) })),
    onSuccess: (e, _ask, _result, { client }) => putEntry(client, pkiKeys.endpoints, pkiKeys.endpoint(e.id), e),
    // What it serves now counts against a certificate.
    onSettled: (_res, _error, _ask, _result, { client }) =>
      Promise.all([client.invalidateQueries({ queryKey: pkiKeys.certificates, exact: true }), recorded(client)]),
  })
}

/** `DELETE /pki/endpoints/:id`: manager. */
function useUnwatchEndpoint() {
  return useMutation({
    mutationFn: async (id: string) => read<void>(await fetch(`${PKI}/endpoints/${enc(id)}`, { method: "DELETE" })),
    onSuccess: (_res, id, _result, { client }) => {
      client.setQueryData<ById<ApiEndpoint>>(pkiKeys.endpoints, (map) => {
        if (!map) return map
        const next = { ...map }
        delete next[id]
        return next
      })
      client.removeQueries({ queryKey: pkiKeys.endpoint(id), exact: true })
    },
    onSettled: (_res, _error, _id, _result, { client }) =>
      Promise.all([client.invalidateQueries({ queryKey: pkiKeys.certificates, exact: true }), recorded(client)]),
  })
}

/** `POST /pki/endpoints/:id/probe`: manager. */
function useProbeEndpoint() {
  return useMutation({
    mutationFn: async (id: string) => read<ApiEndpoint>(await fetch(`${PKI}/endpoints/${enc(id)}/probe`, { method: "POST" })),
    onSuccess: (e, _id, _result, { client }) => putEntry(client, pkiKeys.endpoints, pkiKeys.endpoint(e.id), e),
    onSettled: (e, _error, _id, _result, { client }) =>
      Promise.all([
        e?.served ? client.invalidateQueries({ queryKey: pkiKeys.certificate(e.served.serial), exact: true }) : undefined,
        recorded(client),
      ]),
  })
}

/** `POST /pki/endpoints/probe`: manager. Every endpoint, four at a time. */
function useProbeAll() {
  return useMutation({
    mutationFn: async () => read<ApiEndpoint[]>(await fetch(`${PKI}/endpoints/probe`, { method: "POST" })),
    onSuccess: (list, _vars, _result, { client }) => client.setQueryData(pkiKeys.endpoints, byId(list)),
    onSettled: (_res, _error, _vars, _result, { client }) =>
      Promise.all([client.invalidateQueries({ queryKey: pkiKeys.certificates, exact: true }), recorded(client)]),
  })
}

/** The certificates and their authorities, read again on the operator's ask. */
function useRefreshCertificates() {
  return useRefresh([pkiKeys.certificates, pkiKeys.authorities])
}

/** The endpoints, read again on the operator's ask. */
function useRefreshEndpoints() {
  return useRefresh([pkiKeys.endpoints])
}

/**
 * Where a certificate downloads from: `pem`, `chain` (as a server presents
 * it), `der`, or `ca` (its authority's chain). A link, not a query: the browser
 * saves the file the API names.
 */
const certificateFileHref = (serial: string, form: "pem" | "chain" | "der" | "ca") =>
  `${serialPath(serial)}/files/${form}`

/** An authority's `chain`, `root`, `crl` or `root-crl`. */
const authorityFileHref = (id: string, file: "chain" | "root" | "crl" | "root-crl") =>
  `${PKI}/authorities/${enc(id)}/files/${file}`

/** Every certificate, as CSV. */
const certificatesCsvHref = `${PKI}/certificates/export.csv`

/**
 * `GET /pki/events`: every authority's and certificate's record, newest first,
 * two hundred at a time; the next page is the query's `fetchNextPage`.
 */
function usePkiEvents(enabled: boolean) {
  return useInfiniteQuery({
    queryKey: pkiKeys.events,
    queryFn: async ({ pageParam }) =>
      read<ApiPage<ApiPkiEvent>>(await fetch(`${PKI}/events?limit=200${pageParam ? `&cursor=${enc(pageParam)}` : ""}`)),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    select: pageItems,
    enabled,
    retry: retryUnlessAnswered,
  })
}

/** `GET /pki/events.csv`: the record over a period as a file, whole. */
const pkiEventsCsvHref = (range: RecordRange = {}) => `${PKI}/events.csv?${new URLSearchParams({ ...range })}`

export {
  authorityFileHref,
  certificateFileHref,
  certificatesCsvHref,
  pkiEventsCsvHref,
  pkiKeys,
  useAuthorities,
  useCertificate,
  useCertificates,
  useCertToolkit,
  useCreateAuthority,
  useEndpoints,
  useInspectRequest,
  useIssueCertificate,
  useProbeAll,
  useProbeEndpoint,
  usePkiEvents,
  usePublishCrl,
  useRefreshCertificates,
  useRefreshEndpoints,
  useRenewCertificate,
  useRevokeCertificate,
  useUnwatchEndpoint,
  useUpdateAuthority,
  useWatchEndpoint,
}
