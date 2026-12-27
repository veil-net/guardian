{{/*
Expand the name of the chart.
*/}}
{{- define "guardian.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Create a default fully qualified app name.
*/}}
{{- define "guardian.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 41 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 41 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 41 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Create chart name and version as used by the chart label.
*/}}
{{- define "guardian.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Common labels.
*/}}
{{- define "guardian.labels" -}}
helm.sh/chart: {{ include "guardian.chart" . }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/part-of: {{ include "guardian.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
{{- end }}

{{/*
Selector labels for a component. Pass dict "root" . "component" "api".
*/}}
{{- define "guardian.selectorLabels" -}}
app.kubernetes.io/name: {{ include "guardian.name" .root }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end }}

{{/*
Container image reference for a Guardian service. Pass dict "root" . "service" "api".
*/}}
{{- define "guardian.image" -}}
{{- printf "%s/%s:%s" .root.Values.image.namespace .service .root.Values.image.tag }}
{{- end }}

{{/*
Image pull secrets block.
*/}}
{{- define "guardian.imagePullSecrets" -}}
{{- with .Values.image.pullSecrets }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- end }}

{{/*
Secret names.
*/}}
{{- define "guardian.internalSecretsName" -}}
{{- default (printf "%s-secrets" (include "guardian.fullname" .)) .Values.secrets.existingSecret }}
{{- end }}

{{- define "guardian.credentialSecretName" -}}
{{- default (printf "%s-credential" (include "guardian.fullname" .)) .Values.secrets.guardianCredentialExistingSecret }}
{{- end }}

{{- define "guardian.edgeTlsSecretName" -}}
{{- default (printf "%s-edge-tls" (include "guardian.fullname" .)) .Values.tls.existingSecret }}
{{- end }}

{{- define "guardian.internalCaSecretName" -}}
{{- printf "%s-internal-ca" (include "guardian.fullname" .) }}
{{- end }}

{{- define "guardian.postgresTlsSecretName" -}}
{{- printf "%s-postgres-tls" (include "guardian.fullname" .) }}
{{- end }}

{{- define "guardian.keycloakTlsSecretName" -}}
{{- printf "%s-keycloak-tls" (include "guardian.fullname" .) }}
{{- end }}

{{/*
Validate required chart values early with actionable errors.
*/}}
{{- define "guardian.validate" -}}
{{- if not .Values.hostname }}
{{- fail "guardian: `hostname` is required (e.g. --set hostname=guardian.example.gov)" }}
{{- end }}
{{- if regexMatch "\\$\\{[^}]*\\}" (toString .Values.hostname) }}
{{- fail "guardian: `hostname` must not contain `${...}` placeholder syntax" }}
{{- end }}
{{- $hostRaw := trimPrefix "[" (trimSuffix "]" .Values.hostname) }}
{{- $hostIsIp := or (regexMatch "^([0-9]{1,3}\\.){3}[0-9]{1,3}$" $hostRaw) (contains ":" $hostRaw) }}
{{- if and $hostIsIp .Values.ingress.enabled }}
{{- fail (printf "guardian: `ingress.enabled` requires a DNS `hostname`, not an IP literal (%q)" .Values.hostname) }}
{{- end }}
{{- if and $hostIsIp .Values.cloudflared.enabled }}
{{- fail (printf "guardian: `cloudflared.enabled` requires a DNS `hostname`, not an IP literal (%q)" .Values.hostname) }}
{{- end }}
{{- if and (not .Values.tls.existingSecret) (not .Values.tls.issuerRef.name) }}
{{- fail "guardian: `tls.issuerRef.name` is required (point it at your existing cert-manager ClusterIssuer or Issuer, or set `tls.existingSecret`)" }}
{{- end }}
{{- if and (not .Values.tls.existingSecret) (not (has .Values.tls.issuerRef.kind (list "ClusterIssuer" "Issuer"))) }}
{{- fail (printf "guardian: `tls.issuerRef.kind` must be ClusterIssuer or Issuer, got %q" .Values.tls.issuerRef.kind) }}
{{- end }}
{{- if not (has .Values.profile (list "us-dod" "au-ism" "uk-mod")) }}
{{- fail (printf "guardian: `profile` must be us-dod, au-ism, or uk-mod, got %q" .Values.profile) }}
{{- end }}
{{- if not (has .Values.mode (list "standalone" "brokered")) }}
{{- fail (printf "guardian: `mode` must be standalone or brokered, got %q" .Values.mode) }}
{{- end }}
{{- $lbRaw := .Values.loginBanner.enabled }}
{{- if not (or (kindIs "invalid" $lbRaw) (kindIs "bool" $lbRaw) (and (kindIs "string" $lbRaw) (has $lbRaw (list "" "true" "false")))) }}
{{- fail (printf "guardian: `loginBanner.enabled` must be unset, true, or false, got %v" $lbRaw) }}
{{- end }}
{{- range $lk := list "title" "text" }}
{{- $lv := index $.Values.loginBanner $lk }}
{{- if and (not (kindIs "invalid" $lv)) (ne (toString $lv) "") }}
{{- if regexMatch "\\$\\{[^}]*\\}" (toString $lv) }}
{{- fail (printf "guardian: `loginBanner.%s` must not contain `${...}` placeholder syntax" $lk) }}
{{- end }}
{{- if and (eq (include "guardian.loginBannerEnabled" $) "true") (eq (trim (toString $lv)) "") }}
{{- fail (printf "guardian: `loginBanner.%s` must not be whitespace-only when `loginBanner.enabled` is true" $lk) }}
{{- end }}
{{- end }}
{{- end }}
{{- if and (not .Values.secrets.guardianCredentialExistingSecret) (not .Values.secrets.guardianCredential) }}
{{- fail "guardian: supply your Guardian realm credential via `secrets.guardianCredentialExistingSecret` (recommended) or `--set-file secrets.guardianCredential=PATH`" }}
{{- end }}
{{- if eq .Values.mode "brokered" }}
{{- range $k := list "idpDisplayName" "idpIssuer" "idpAuthUrl" "idpTokenUrl" "idpJwksUrl" "idpClientId" "groupAdmin" "groupManager" "groupAuditor" "groupUser" }}
{{- $v := index $.Values.brokered $k }}
{{- if or (kindIs "invalid" $v) (eq (trim (toString $v)) "") }}
{{- fail (printf "guardian: `brokered.%s` is required when `mode` is brokered" $k) }}
{{- end }}
{{- if regexMatch "\\$\\{[^}]*\\}" (toString $v) }}
{{- fail (printf "guardian: `brokered.%s` must not contain `${...}` placeholder syntax" $k) }}
{{- end }}
{{- end }}
{{- if and (not .Values.secrets.existingSecret) (not .Values.brokered.idpClientSecret) }}
{{- fail "guardian: `brokered.idpClientSecret` is required in brokered mode (or include `agency_idp_client_secret` in `secrets.existingSecret`)" }}
{{- end }}
{{- end }}
{{- if and .Values.cloudflared.enabled (not .Values.cloudflared.tokenExistingSecret) }}
{{- fail "guardian: `cloudflared.tokenExistingSecret` is required when `cloudflared.enabled` is true" }}
{{- end }}
{{- end }}

{{/*
Profile defaults matching profiles/{us-dod,au-ism,uk-mod}.env.
*/}}
{{- define "guardian.profileDefaults" -}}
{{- if eq .Values.profile "us-dod" -}}
ssoIdleTimeout: "900"
ssoMaxLifespan: "39600"
passwordMinLength: "15"
passwordHistory: "5"
passwordMaxAgeDays: "60"
loginFailureFactor: "3"
eventsExpiration: "7776000"
bannerEnabled: "true"
bannerTitle: "U.S. Government Information System"
bannerText: "You are accessing a U.S. Government (USG) Information System (IS) that is provided for USG-authorized use only. By using this IS (which includes any device attached to this IS), you consent to the following conditions: -The USG routinely intercepts and monitors communications on this IS for purposes including, but not limited to, penetration testing, COMSEC monitoring, network operations and defense, personnel misconduct (PM), law enforcement (LE), and counterintelligence (CI) investigations. -At any time, the USG may inspect and seize data stored on this IS. -Communications using, or data stored on, this IS are not private, are subject to routine monitoring, interception, and search, and may be disclosed or used for any USG-authorized purpose. -This IS includes security measures (e.g., authentication and access controls) to protect USG interests--not for your personal benefit or privacy. -Notwithstanding the above, using this IS does not constitute consent to PM, LE or CI investigative searching or monitoring of the content of privileged communications, or work product, related to personal representation or services by attorneys, psychotherapists, or clergy, and their assistants. Such communications and work product are private and confidential. See User Agreement for details."
{{- else if eq .Values.profile "au-ism" -}}
ssoIdleTimeout: "1800"
ssoMaxLifespan: "43200"
passwordMinLength: "14"
passwordHistory: "8"
passwordMaxAgeDays: "365"
loginFailureFactor: "5"
eventsExpiration: "7776000"
bannerEnabled: "true"
bannerTitle: "Australian Government Information System"
bannerText: "This system is for the use of authorised users only. Use of this system constitutes consent to monitoring, interception, recording, reading, copying and disclosure by and to authorised personnel. Unauthorised access or use may result in disciplinary action or criminal prosecution."
{{- else -}}
ssoIdleTimeout: "1800"
ssoMaxLifespan: "43200"
passwordMinLength: "14"
passwordHistory: "8"
passwordMaxAgeDays: "0"
loginFailureFactor: "5"
eventsExpiration: "7776000"
bannerEnabled: "true"
bannerTitle: "Official UK Government System"
bannerText: "This is a UK Government computer system. Access is restricted to authorised users. Activity on this system is monitored and recorded. Unauthorised access is an offence under the Computer Misuse Act 1990."
{{- end -}}
{{- end }}

{{/*
Recursively strip keys starting with `_comment` from a decoded JSON object/array.
Returns a JSON object `{"v": <cleaned>}` so Helm's `fromJson` (which expects a
top-level JSON object) safely handles arrays and scalar values too.
*/}}
{{- define "guardian.stripComments" -}}
{{- if kindIs "map" . -}}
{{- $out := dict -}}
{{- range $k, $v := . -}}
  {{- if not (hasPrefix "_comment" $k) -}}
    {{- if or (kindIs "map" $v) (kindIs "slice" $v) -}}
      {{- $wrapped := include "guardian.stripComments" $v | fromJson -}}
      {{- $_ := set $out $k (index $wrapped "v") -}}
    {{- else -}}
      {{- $_ := set $out $k $v -}}
    {{- end -}}
  {{- end -}}
{{- end -}}
{{- dict "v" $out | toJson -}}
{{- else if kindIs "slice" . -}}
{{- $out := list -}}
{{- range $v := . -}}
  {{- if or (kindIs "map" $v) (kindIs "slice" $v) -}}
    {{- $wrapped := include "guardian.stripComments" $v | fromJson -}}
    {{- $out = append $out (index $wrapped "v") -}}
  {{- else -}}
    {{- $out = append $out $v -}}
  {{- end -}}
{{- end -}}
{{- dict "v" $out | toJson -}}
{{- else -}}
{{- dict "v" . | toJson -}}
{{- end -}}
{{- end }}

{{/*
Escape a string for embedding inside a JSON string literal (without outer quotes).
*/}}
{{- define "guardian.jsonInner" -}}
{{- toJson . | trimPrefix "\"" | trimSuffix "\"" -}}
{{- end }}

{{/*
Render the Keycloak realm JSON template with all non-secret settings resolved,
`_comment*` stripped, `forceExpiredPasswordChange(0)` dropped, and AC-8 banner
attributes applied. Client secrets stay as placeholders and are substituted in
memory by Keycloak's initContainer from mounted Secrets.
*/}}
{{- define "guardian.keycloakRealmTemplate" -}}
{{- $prof := include "guardian.profileDefaults" . | fromYaml -}}
{{- $appUrl := printf "https://%s" .Values.hostname -}}
{{- $raw := .Files.Get (printf "files/realms/%s.json" .Values.mode) -}}
{{- $raw = replace "${GUARDIAN_APP_URL}" (include "guardian.jsonInner" $appUrl) $raw -}}
{{- $raw = replace "${KC_SSO_IDLE_TIMEOUT}" $prof.ssoIdleTimeout $raw -}}
{{- $raw = replace "${KC_SSO_MAX_LIFESPAN}" $prof.ssoMaxLifespan $raw -}}
{{- $raw = replace "${KC_PASSWORD_MIN_LENGTH}" $prof.passwordMinLength $raw -}}
{{- $raw = replace "${KC_PASSWORD_HISTORY}" $prof.passwordHistory $raw -}}
{{- $raw = replace "${KC_PASSWORD_MAX_AGE_DAYS}" $prof.passwordMaxAgeDays $raw -}}
{{- $raw = replace "${KC_LOGIN_FAILURE_FACTOR}" $prof.loginFailureFactor $raw -}}
{{- $raw = replace "${KC_EVENTS_EXPIRATION}" $prof.eventsExpiration $raw -}}
{{- if eq .Values.mode "brokered" -}}
{{- $raw = replace "${AGENCY_IDP_DISPLAY_NAME}" (include "guardian.jsonInner" .Values.brokered.idpDisplayName) $raw -}}
{{- $raw = replace "${AGENCY_IDP_ISSUER}" (include "guardian.jsonInner" .Values.brokered.idpIssuer) $raw -}}
{{- $raw = replace "${AGENCY_IDP_AUTH_URL}" (include "guardian.jsonInner" .Values.brokered.idpAuthUrl) $raw -}}
{{- $raw = replace "${AGENCY_IDP_TOKEN_URL}" (include "guardian.jsonInner" .Values.brokered.idpTokenUrl) $raw -}}
{{- $raw = replace "${AGENCY_IDP_JWKS_URL}" (include "guardian.jsonInner" .Values.brokered.idpJwksUrl) $raw -}}
{{- $raw = replace "${AGENCY_IDP_CLIENT_ID}" (include "guardian.jsonInner" .Values.brokered.idpClientId) $raw -}}
{{- $raw = replace "${AGENCY_GROUP_ADMIN}" (include "guardian.jsonInner" .Values.brokered.groupAdmin) $raw -}}
{{- $raw = replace "${AGENCY_GROUP_MANAGER}" (include "guardian.jsonInner" .Values.brokered.groupManager) $raw -}}
{{- $raw = replace "${AGENCY_GROUP_AUDITOR}" (include "guardian.jsonInner" .Values.brokered.groupAuditor) $raw -}}
{{- $raw = replace "${AGENCY_GROUP_USER}" (include "guardian.jsonInner" .Values.brokered.groupUser) $raw -}}
{{- end -}}
{{- $parsed := fromJson $raw -}}
{{- $cleaned := index (include "guardian.stripComments" $parsed | fromJson) "v" -}}
{{- if hasKey $cleaned "passwordPolicy" -}}
  {{- $policy := index $cleaned "passwordPolicy" -}}
  {{- $kept := list -}}
  {{- range $t := splitList " and " $policy -}}
    {{- $trimmed := trim $t -}}
    {{- if and $trimmed (ne $trimmed "forceExpiredPasswordChange(0)") -}}
      {{- $kept = append $kept $trimmed -}}
    {{- end -}}
  {{- end -}}
  {{- $_ := set $cleaned "passwordPolicy" (join " and " $kept) -}}
{{- end -}}
{{- $bannerEnabled := include "guardian.loginBannerEnabled" . -}}
{{- $bannerTitle := default $prof.bannerTitle .Values.loginBanner.title -}}
{{- $bannerText := default $prof.bannerText .Values.loginBanner.text -}}
{{- $attrs := default dict (index $cleaned "attributes") -}}
{{- if eq $bannerEnabled "true" -}}
  {{- $_ := set $attrs "guardianLoginBannerTitle" $bannerTitle -}}
  {{- $_ := set $attrs "guardianLoginBannerText" $bannerText -}}
{{- else -}}
  {{- $_ := set $attrs "guardianLoginBannerTitle" "" -}}
  {{- $_ := set $attrs "guardianLoginBannerText" "" -}}
{{- end -}}
{{- $_ := set $cleaned "attributes" $attrs -}}
{{- toPrettyJson $cleaned -}}
{{- end }}

{{/*
Normalized loginBanner.enabled ("true" or "false"), handling YAML booleans
(`true`/`false`), strings ("true"/"false"), and empty "" (profile default).
*/}}
{{- define "guardian.loginBannerEnabled" -}}
{{- $prof := include "guardian.profileDefaults" . | fromYaml -}}
{{- $raw := .Values.loginBanner.enabled -}}
{{- if kindIs "bool" $raw -}}
{{- ternary "true" "false" $raw -}}
{{- else if and (not (kindIs "invalid" $raw)) (ne (toString $raw) "") -}}
{{- toString $raw -}}
{{- else -}}
{{- $prof.bannerEnabled -}}
{{- end -}}
{{- end }}

{{/*
Derived flag for GUARDIAN_LOGIN_BANNER ("on" or "off").
*/}}
{{- define "guardian.loginBannerFlag" -}}
{{- if eq (include "guardian.loginBannerEnabled" .) "true" }}on{{ else }}off{{ end }}
{{- end }}
