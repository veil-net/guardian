"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { cn } from "cn"

import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { VeilnetMark } from "@/components/veilnet-mark"
import { useForgetSession } from "@/hooks/use-console"
import { DEPLOYMENT } from "@/lib/guardian/fixtures"
import type { Deployment } from "@/lib/guardian/types"

/**
 * The mark beside the sign-in form, on the dark surface in either
 * theme: the panel scopes the theme's own `.dark` tokens to itself.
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

export interface LoginSettings {
  /** Live: the BFF runs the authorization-code flow and Keycloak asks for the password. */
  live: boolean
  host: string
  identityMode: Deployment["identityMode"]
  /** Why the last sign-in came back, from the callback. */
  error?: string
}

const FIXTURE_LOGIN: LoginSettings = {
  live: false,
  host: DEPLOYMENT.host,
  identityMode: DEPLOYMENT.identityMode,
}

/**
 * Standalone sign-in is username, password and TOTP against Keycloak. Brokered
 * sign-in hands off to the agency IdP, with the local break-glass account
 * behind a toggle for when that IdP is down.
 *
 * Live, those are Keycloak's own page: this one starts the authorization-code
 * flow, because the realm allows no password grant and the console never sees
 * a password. On fixtures the prototype's form stands in.
 */
export function LoginForm({
  settings = FIXTURE_LOGIN,
  className,
  ...props
}: React.ComponentProps<"div"> & { settings?: LoginSettings }) {
  useForgetSession()
  const router = useRouter()
  const [breakGlass, setBreakGlass] = React.useState(false)
  const { live, host } = settings
  const standalone = settings.identityMode === "standalone"
  const signIn = () => router.push("/dashboard")

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    signIn()
  }

  return (
    <div className={cn("flex flex-col gap-6", className)} {...props}>
      <Card className="overflow-hidden p-0">
        <CardContent className="grid p-0 md:grid-cols-2">
          <div className="flex flex-col gap-5 p-6 md:p-8">
            <div className="flex flex-col items-center gap-2 text-center">
              <span className="-mr-px text-xs font-semibold tracking-widest text-muted-foreground uppercase">
                VeilNet Guardian
              </span>
              <h1 className="text-2xl font-bold">Welcome back</h1>
              <p className="text-balance text-muted-foreground">Sign in to {host}</p>
            </div>

            {settings.error && <FieldError className="text-center">{settings.error}</FieldError>}

            {live && standalone && (
              <div className="flex flex-col gap-3">
                <a href="/api/auth/login" className={buttonVariants({ size: "lg" })}>
                  Sign in
                </a>
                <p className="text-center text-xs text-muted-foreground">
                  Keycloak asks for your username, password and one-time code on the next page. This console never
                  sees your password.
                </p>
              </div>
            )}

            {!standalone && (
              <div className="flex flex-col gap-3">
                {live ? (
                  <a href="/api/auth/login" className={buttonVariants({ size: "lg" })}>
                    Continue with Agency Single Sign-On
                  </a>
                ) : (
                  <Button size="lg" onClick={signIn}>
                    Continue with Agency Single Sign-On
                  </Button>
                )}
                <p className="text-center text-xs text-muted-foreground">
                  Your agency&apos;s identity provider decides who you are. Guardian never sees your password.
                </p>
              </div>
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
                      placeholder="6 digits from your authenticator"
                      className="font-mono tracking-widest"
                      required
                    />
                    <FieldDescription>Required on every sign-in. A password alone never reaches the console.</FieldDescription>
                  </Field>
                  <Button type="submit">{standalone ? "Login" : "Sign in with break-glass account"}</Button>
                </FieldGroup>
              </form>
            )}

            {!standalone && live && (
              <p className="text-center text-xs text-muted-foreground">
                The break-glass account signs in on the same Keycloak page, below the agency option.
              </p>
            )}

            {!standalone && !live && (
              <Button
                variant="outline"
                aria-expanded={breakGlass}
                aria-controls={breakGlass ? "password-sign-in" : undefined}
                onClick={() => setBreakGlass((v) => !v)}
              >
                {breakGlass ? "Hide break-glass sign-in" : "Break-glass account"}
              </Button>
            )}
          </div>

          <AuthMarkPanel nodeCount={80} innerCount={22} speed={0.18} glow={1} />
        </CardContent>
      </Card>
      <p className="px-6 text-center text-xs/relaxed text-balance text-foreground/60">
        Authorised use only. Sign-ins and actions on this console are logged and audited by the operator of this
        deployment.
      </p>
    </div>
  )
}
