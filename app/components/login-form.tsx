"use client"

import * as React from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { CircleAlertIcon, LockIcon, ScrollTextIcon, ShieldCheckIcon } from "lucide-react"
import { cn } from "cn"

import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { VeilnetMark } from "@/components/veilnet-mark"
import { useForgetSession } from "@/hooks/use-console"
import type { Deployment } from "@/lib/guardian/types"

/**
 * The mark beside the sign-in form, on the dark surface in either
 * theme: the panel scopes the theme's own `.dark` tokens to itself.
 * Keycloak's sign-in pages draw the same panel, the mark at this size and
 * with the numbers the form below gives it (keycloak/themes/guardian/login/).
 */
export function AuthMarkPanel(props: { nodeCount: number; innerCount: number; speed: number; glow: number }) {
  return (
    <div aria-hidden className="dark relative hidden min-h-105 overflow-hidden bg-background text-foreground md:block">
      <div className="absolute inset-0 flex items-center justify-center">
        <VeilnetMark {...props} className="size-105 shrink-0" />
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-7 flex justify-center">
        <span className="-mr-0.5 text-xl font-semibold tracking-widest uppercase">VeilNet</span>
      </div>
    </div>
  )
}

/**
 * The sign-in page's card: the page's own column, and the mark beside it.
 * The OAuth approval page (`components/agent/link-approval.tsx`) is the same
 * card with its question in place of the form.
 */
export function AuthCard({ children, className, ...props }: React.ComponentProps<"div">) {
  return (
    <div className={cn("flex flex-col gap-6", className)} {...props}>
      <Card className="overflow-hidden p-0">
        <CardContent className="grid p-0 md:min-h-150 md:grid-cols-[minmax(0,1fr)_25rem]">
          <div className="flex min-w-0 flex-col gap-6 p-6 md:px-12 md:py-10">{children}</div>
          <AuthMarkPanel nodeCount={80} innerCount={22} speed={0.18} glow={1} />
        </CardContent>
      </Card>
    </div>
  )
}

/** A problem, in the page's own words, where the card says it. */
export function AuthAlert({ children }: { children: React.ReactNode }) {
  return (
    <div role="alert" className="flex items-start gap-2.5 bg-destructive/12 px-3 py-2.5 text-sm dark:bg-destructive/26">
      <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
      <span>{children}</span>
    </div>
  )
}

/** The card's last line: who never sees the password. */
export function AuthFootnote({ children }: { children: React.ReactNode }) {
  return (
    <p className="inline-flex items-center justify-center gap-1.5 text-center text-xs text-muted-foreground">
      <LockIcon aria-hidden className="size-3 shrink-0" />
      {children}
    </p>
  )
}

export interface LoginSettings {
  /** Live: the BFF runs the authorization-code flow and Keycloak asks for the password. */
  live: boolean
  host: string
  /** The deployment's name and tier: known on fixtures; live, no route answers before sign-in. */
  name?: string
  tier?: string | null
  profile?: string
  identityMode: Deployment["identityMode"]
  /** Keycloak's sign-in page shows the system-use notice (AC-8), and asks consent to it before anything else. */
  loginBanner: boolean
  /** Why the last sign-in came back: the sentence for the callback's code. */
  error?: string
}

/** What Keycloak asks for after Sign in, in order, after consent to the notice where the deployment shows one. */
const ASKS: Record<Deployment["identityMode"], string[]> = {
  standalone: ["Username and password", "One-time code from your authenticator app"],
  brokered: ["Your agency’s sign-in, or a break-glass account’s username and password"],
}
const CONSENT = "Consent to the system-use notice"

/**
 * The console's sign-in page: where this is (the deployment and its address),
 * why the last sign-in came back, the use notice, what Keycloak will ask for
 * in order -- consent to the system-use notice first, only where the
 * deployment's profile shows it -- and Sign in.
 *
 * Standalone sign-in is username, password and TOTP against Keycloak. Brokered
 * sign-in hands off to the agency IdP, with the local break-glass account
 * behind a toggle for when that IdP is down. Live, those are Keycloak's own
 * page: this one starts the authorization-code flow, because the realm allows
 * no password grant and the console never sees a password. On fixtures the
 * prototype's form stands in for Keycloak's.
 */
export function LoginForm({
  settings,
  className,
  ...props
}: React.ComponentProps<"div"> & { settings: LoginSettings }) {
  useForgetSession()
  const router = useRouter()
  // A failed sign-in on the way back to an AI client's approval page keeps that way back; the login route checks it again.
  const next = useSearchParams().get("next")
  const login = next?.startsWith("/oauth/authorize") ? `/api/auth/login?next=${encodeURIComponent(next)}` : "/api/auth/login"
  const [breakGlass, setBreakGlass] = React.useState(false)
  const { live, host } = settings
  const standalone = settings.identityMode === "standalone"
  const signIn = () => router.push("/overview")
  const about = [settings.tier, settings.profile].filter(Boolean).join(" · ")
  const asks = [...(settings.loginBanner ? [CONSENT] : []), ...ASKS[settings.identityMode]]

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    signIn()
  }

  return (
    <AuthCard className={className} {...props}>
      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">VeilNet Guardian</span>
        <h1 className="text-2xl font-semibold tracking-tight">Sign in</h1>
      </div>

      <section aria-label="Deployment" className="flex items-center gap-3 border bg-background px-3.5 py-3">
        <span className="flex size-10 shrink-0 items-center justify-center bg-primary text-primary-foreground">
          <ShieldCheckIcon aria-hidden className="size-5" />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-base font-semibold">{settings.name ?? host}</span>
          {about && <span className="text-xs text-muted-foreground">{about}</span>}
        </span>
        {settings.name && (
          <span className="ml-auto inline-flex min-w-0 items-center gap-1.5 font-mono text-xs text-foreground/60 max-sm:hidden">
            <LockIcon aria-hidden className="size-3 shrink-0" />
            <span className="truncate">{host}</span>
          </span>
        )}
      </section>

      {settings.error && <AuthAlert>{settings.error}</AuthAlert>}

      <section aria-labelledby="use-notice" className="flex gap-3 border-l-2 border-foreground/60 bg-muted px-4 py-3.5">
        <ScrollTextIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-foreground/60" />
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="use-notice" className="text-xs font-semibold text-foreground/60">
            Use notice
          </h2>
          <p className="text-sm">
            Authorised use only. Sign-ins and actions on this console are logged and audited by the operator of this
            deployment.
          </p>
        </div>
      </section>

      {live && (
        <section aria-labelledby="asks" className="flex flex-col gap-2.5">
          <h2 id="asks" className="text-xs font-medium text-muted-foreground">
            Keycloak then asks for
          </h2>
          <ol className="flex flex-col gap-2">
            {asks.map((ask, i) => (
              <li key={ask} className="flex items-center gap-2.5 text-sm">
                <span aria-hidden className="flex size-5 shrink-0 items-center justify-center bg-muted font-mono text-xs font-medium text-foreground/60">
                  {i + 1}
                </span>
                {ask}
              </li>
            ))}
          </ol>
        </section>
      )}

      {!live && (standalone || breakGlass) && (
        <form id="password-sign-in" onSubmit={submit}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="username">Username</FieldLabel>
              <Input id="username" name="username" autoComplete="username" placeholder="r.okafor" required />
            </Field>
            <Field>
              <div className="flex items-center">
                <FieldLabel htmlFor="password">Password</FieldLabel>
                <a
                  href="#"
                  onClick={(e) => e.preventDefault()}
                  className="ml-auto text-sm underline-offset-4 hover:underline"
                >
                  Forgot your password?
                </a>
              </div>
              <Input id="password" name="password" type="password" autoComplete="current-password" required />
            </Field>
            <Field>
              <FieldLabel htmlFor="otp">One-time code</FieldLabel>
              <Input
                id="otp"
                name="otp"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="6-digit code"
                className="font-mono tracking-widest"
                required
              />
              <FieldDescription>From your authenticator app. Required at every sign-in.</FieldDescription>
            </Field>
            <Button type="submit" size="lg">
              {standalone ? "Sign in" : "Sign in with break-glass account"}
            </Button>
          </FieldGroup>
        </form>
      )}

      <div className="mt-auto flex flex-col gap-3">
        {live && (
          <a href={login} className={cn(buttonVariants({ size: "lg" }), "h-10 w-full")}>
            {standalone ? "Sign in" : "Sign in with agency SSO"}
          </a>
        )}
        {!live && !standalone && (
          <>
            <Button size="lg" className="h-10 w-full" onClick={signIn}>
              Sign in with agency SSO
            </Button>
            <Button
              variant="outline"
              aria-expanded={breakGlass}
              aria-controls={breakGlass ? "password-sign-in" : undefined}
              onClick={() => setBreakGlass((v) => !v)}
            >
              {breakGlass ? "Hide break-glass sign-in" : "Break-glass sign-in"}
            </Button>
          </>
        )}
        {live && !standalone && (
          <p className="text-center text-xs text-muted-foreground">
            Break-glass accounts sign in on the Keycloak page, below the agency option.
          </p>
        )}
        <AuthFootnote>The console never receives your password.</AuthFootnote>
      </div>
    </AuthCard>
  )
}
