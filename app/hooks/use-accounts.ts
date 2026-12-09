"use client"

import { queryOptions, useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query"

import type {
  ApiAccount,
  ApiAccountEvent,
  ApiAccounts,
  ApiCreatedAccount,
  ApiOwnerEntry,
  CreateAccountBody,
} from "@/lib/guardian/api-types"
import type { AccountRealmScope } from "@/lib/guardian/types"
import {
  byId,
  jsonBody,
  putEntry,
  read,
  recordQuery,
  retryUnlessAnswered,
  type ById,
  type RecordRange,
} from "@/lib/query"
import { useRefresh } from "@/hooks/use-refresh"

/**
 * The people who may sign in, as Keycloak holds them and the API reads them:
 * one role each, or none. Admins change them; auditors read them.
 *
 *     ["accounts"]            every account, by id
 *     ["accounts", id]        one account
 *     ["accounts", "events"]  what admins changed, newest first
 *
 * An account id is a UUID, so it never reads as "events".
 */
const accountKeys = {
  accounts: ["accounts"] as const,
  owners: ["accounts", "owners"] as const,
  account: (id: string) => [...accountKeys.accounts, id] as const,
  events: ["accounts", "events"] as const,
}

const enc = encodeURIComponent

/** `GET /accounts`. Auditor and up. */
const accountsQuery = () =>
  queryOptions({
    queryKey: accountKeys.accounts,
    queryFn: async (): Promise<ById<ApiAccount>> =>
      byId((await read<ApiAccounts>(await fetch("/api/guardian/accounts"))).accounts),
    retry: retryUnlessAnswered,
  })

function useAccounts(enabled: boolean) {
  return useQuery({ ...accountsQuery(), enabled })
}

/** `GET /accounts/owners`: minimal enabled user directory for node ownership transfer (Manager+). */
function useOwnerDirectory(enabled: boolean) {
  return useQuery({
    queryKey: accountKeys.owners,
    queryFn: async (): Promise<ById<ApiOwnerEntry>> =>
      byId(await read<ApiOwnerEntry[]>(await fetch("/api/guardian/accounts/owners"))),
    retry: retryUnlessAnswered,
    enabled,
  })
}

/**
 * `GET /accounts/events`: the record, newest first, two hundred at a time; the
 * next page is the query's `fetchNextPage`. Auditor and up.
 */
function useAccountEvents(enabled: boolean) {
  return useInfiniteQuery({ ...recordQuery<ApiAccountEvent>(accountKeys.events, "/api/guardian/accounts/events"), enabled })
}

/** `GET /accounts/events.csv`: the record over a period as a file, whole. Auditor and up. */
const accountEventsCsvHref = (range: RecordRange = {}) =>
  `/api/guardian/accounts/events.csv?${new URLSearchParams({ ...range })}`

/** `POST /accounts`. Admin. Answers the temporary password once; nothing keeps it. */
function useCreateAccount() {
  return useMutation({
    mutationFn: async (body: CreateAccountBody) =>
      read<ApiCreatedAccount>(await fetch("/api/guardian/accounts", { method: "POST", ...jsonBody(body) })),
    // The answer carries the password: gone from the mutation cache once the dialog lets go of it.
    gcTime: 0,
    onSuccess: ({ account }, _body, _result, { client }) => {
      putEntry(client, accountKeys.accounts, accountKeys.account(account.id), account)
      void client.invalidateQueries({ queryKey: accountKeys.owners, exact: true })
      void client.invalidateQueries({ queryKey: accountKeys.events, exact: true })
    },
  })
}

/** `PATCH /accounts/:id`: its role, realm scope, or whether it may sign in. Admin. */
function useUpdateAccount() {
  return useMutation({
    mutationFn: async ({
      id,
      ...change
    }: {
      id: string
      role?: ApiAccount["role"]
      realmScope?: AccountRealmScope
      enabled?: boolean
    }) =>
      read<ApiAccount>(await fetch(`/api/guardian/accounts/${enc(id)}`, { method: "PATCH", ...jsonBody(change) })),
    onSuccess: (account, _vars, _result, { client }) => {
      putEntry(client, accountKeys.accounts, accountKeys.account(account.id), account)
      void client.invalidateQueries({ queryKey: accountKeys.owners, exact: true })
      void client.invalidateQueries({ queryKey: accountKeys.events, exact: true })
    },
  })
}

/**
 * `POST /accounts/:id/unlock`: lets in an account Keycloak's brute-force
 * detection locked out. Admin. Answers the account as it now is.
 */
function useUnlockAccount() {
  return useMutation({
    mutationFn: async (id: string) =>
      read<ApiAccount>(await fetch(`/api/guardian/accounts/${enc(id)}/unlock`, { method: "POST" })),
    onSuccess: (account, _id, _result, { client }) => {
      putEntry(client, accountKeys.accounts, accountKeys.account(account.id), account)
      void client.invalidateQueries({ queryKey: accountKeys.events, exact: true })
    },
  })
}

/** `POST /accounts/:id/password`: a new temporary password, answered once. Admin. */
function useResetAccountPassword() {
  return useMutation({
    mutationFn: async (id: string) =>
      read<{ temporaryPassword: string }>(await fetch(`/api/guardian/accounts/${enc(id)}/password`, { method: "POST" })),
    gcTime: 0,
    onSettled: (_data, _error, _id, _result, { client }) => {
      // Keycloak now asks for a new password at sign-in, which only it can say.
      void client.invalidateQueries({ queryKey: accountKeys.accounts, exact: true })
      void client.invalidateQueries({ queryKey: accountKeys.events, exact: true })
    },
  })
}

/** `POST /accounts/:id/sign-out`: ends every session it has. Admin. */
function useSignOutAccount() {
  return useMutation({
    mutationFn: async (id: string) => read<void>(await fetch(`/api/guardian/accounts/${enc(id)}/sign-out`, { method: "POST" })),
    onSettled: (_data, _error, _id, _result, { client }) =>
      void client.invalidateQueries({ queryKey: accountKeys.events, exact: true }),
  })
}

/** `DELETE /accounts/:id`. Admin. Its changes stay in the activity log. */
function useDeleteAccount() {
  return useMutation({
    mutationFn: async (id: string) => read<void>(await fetch(`/api/guardian/accounts/${enc(id)}`, { method: "DELETE" })),
    onSuccess: (_data, id, _result, { client }) => {
      client.setQueryData<ById<ApiAccount>>(accountKeys.accounts, (map) =>
        map ? Object.fromEntries(Object.entries(map).filter(([key]) => key !== id)) : map
      )
      client.removeQueries({ queryKey: accountKeys.account(id), exact: true })
      void client.invalidateQueries({ queryKey: accountKeys.owners, exact: true })
      void client.invalidateQueries({ queryKey: accountKeys.events, exact: true })
    },
  })
}

/** The accounts and their record, read again on the operator's ask. */
function useRefreshAccounts() {
  return useRefresh([accountKeys.accounts, accountKeys.events])
}

export {
  accountEventsCsvHref,
  accountKeys,
  accountsQuery,
  useAccountEvents,
  useAccounts,
  useCreateAccount,
  useDeleteAccount,
  useOwnerDirectory,
  useRefreshAccounts,
  useResetAccountPassword,
  useSignOutAccount,
  useUnlockAccount,
  useUpdateAccount,
}
