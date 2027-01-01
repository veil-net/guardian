"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { PlugIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { ConnectS3Sheet } from "@/components/console/data/connect-s3-sheet"
import { S3ExplorerPanel } from "@/components/console/data/s3-explorer"
import { RegisterBucketWizard } from "@/components/console/data/wizards"
import { useFallbackRealm } from "@/components/console/discover/scope"
import { RequireCredential } from "@/components/console/first-run"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import { Loading, Page, PageHeader } from "@/components/console/primitives"
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import { RequireCapability } from "@/components/console/section-disabled"
import { EmptyState, ReadError } from "@/components/console/states"
import { dataRealmLabel } from "@/components/console/views/data-shared"
import { useConsole } from "@/hooks/use-console"
import { useDataAcls, useDataBuckets, useDataCluster } from "@/hooks/use-data"

const parse = (sp: URLSearchParams, realm: string) => ({
  realm: sp.get("realm") ?? realm,
  node: sp.get("node") ?? "",
  bucket: sp.get("bucket") ?? "",
})

const hrefOf = (p: { realm: string; node: string; bucket: string }) => {
  const qs = new URLSearchParams()
  if (p.realm && p.realm !== ALL_REALMS) qs.set("realm", p.realm)
  if (p.node) qs.set("node", p.node)
  if (p.bucket) qs.set("bucket", p.bucket)
  const s = qs.toString()
  return s ? `/data/explorer?${s}` : "/data/explorer"
}

export function DataExplorerView() {
  const g = useConsole()
  const router = useRouter()
  React.useEffect(() => {
    if (g.isUserOnly && g.caps.data) router.replace("/data/audit")
  }, [g.isUserOnly, g.caps.data, router])
  return (
    <RequireCapability capability="data">
      {g.isUserOnly ? null : (
        <RequireCredential>
          <DataExplorer />
        </RequireCredential>
      )}
    </RequireCapability>
  )
}

function DataExplorer() {
  const g = useConsole()
  const [params, , scope] = useScopedParams(parse, hrefOf)
  const fallbackRealm = useFallbackRealm()
  const realmId = scope !== ALL_REALMS ? scope : fallbackRealm
  const canOperate = g.can.dataWrite && Boolean(realmId) && g.canOperateRealm(realmId)

  const cluster = useDataCluster("all", g.can.dataRead && Boolean(realmId))
  const buckets = useDataBuckets(realmId, g.can.dataRead && Boolean(realmId))
  const acls = useDataAcls(realmId, g.can.dataRead && Boolean(realmId))

  const [connectOpen, setConnectOpen] = React.useState(false)
  const [connectBucket, setConnectBucket] = React.useState("")
  const [registerOpen, setRegisterOpen] = React.useState(false)
  const [registerInitialName, setRegisterInitialName] = React.useState("")

  const bucketList = React.useMemo(() => buckets.data ?? [], [buckets.data])
  const aclList = React.useMemo(() => acls.data ?? [], [acls.data])
  const realmNodes = React.useMemo(
    () => (cluster.data?.nodes ?? []).filter((n) => n.realmId === realmId),
    [cluster.data?.nodes, realmId]
  )
  const defaultAcl = aclList.find((a) => a.bucket === "" && a.status === "active") ?? null
  const realmLabel = (id: string) => dataRealmLabel(g.realms, g.realmLabel, id)

  return (
    <Page className="flex-1">
      <PageHeader
        title="S3 browser"
        description="Browse, upload, inspect, and manage buckets and objects directly in Guardian."
        scope={<RealmScope place="page" />}
      >
        {g.can.dataRead && realmId && (
          <Button
            variant="outline"
            onClick={() => {
              setConnectBucket(params.bucket || bucketList[0]?.name || "")
              setConnectOpen(true)
            }}
          >
            <PlugIcon data-icon="inline-start" aria-hidden />
            External S3 client
          </Button>
        )}
      </PageHeader>

      {!realmId ? (
        <EmptyState title="No realm available">
          Create or request access to a realm to browse S3 buckets and objects.
        </EmptyState>
      ) : cluster.isPending ? (
        <Loading label="Loading storage cluster" />
      ) : cluster.error ? (
        <ReadError
          title="Could not load storage cluster"
          error={cluster.error}
          retry={cluster}
        />
      ) : (
        <div className="flex flex-col gap-4">
          {acls.error && (
            <ReadError
              title="Could not load bucket policies"
              error={acls.error}
              retry={acls}
            />
          )}
          <S3ExplorerPanel
            key={realmId}
            realmId={realmId}
            nodes={realmNodes}
            clusterNodes={cluster.data?.nodes}
            acls={acls.data}
            aclsPending={acls.isPending}
            aclsError={Boolean(acls.error)}
            registeredBuckets={bucketList}
            registeredBucketsPending={buckets.isPending}
            registeredBucketsError={Boolean(buckets.error)}
            initialNodeId={params.node || null}
            initialBucket={params.bucket || undefined}
            canWrite={canOperate}
            onRegisterBucket={(name) => {
              setRegisterInitialName(name)
              setRegisterOpen(true)
            }}
          />
        </div>
      )}

      {registerOpen && realmId && (
        <RegisterBucketWizard
          realmId={realmId}
          initialName={registerInitialName}
          savedKeyNode={
            realmNodes.find((n) => n.status === "active" && n.hasSavedS3Credentials) ?? null
          }
          storageNodeCount={realmNodes.length}
          hasRealmDefaultAcl={Boolean(defaultAcl)}
          onClose={() => {
            setRegisterOpen(false)
            setRegisterInitialName("")
          }}
          onCreated={() => {
            setRegisterOpen(false)
            setRegisterInitialName("")
          }}
          onConnectS3={(bucketName) => {
            setConnectBucket(bucketName)
            setConnectOpen(true)
          }}
        />
      )}

      <ConnectS3Sheet
        open={connectOpen}
        onOpenChange={setConnectOpen}
        nodes={cluster.data?.nodes ?? []}
        buckets={bucketList}
        initialNodeId={params.node || null}
        initialBucket={connectBucket}
        realmLabel={realmLabel}
      />
    </Page>
  )
}
