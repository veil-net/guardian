<#--
  Keycloak 26.8.2's keycloak.v2 login.ftl, with the system-use notice (AC-8)
  added: the guardian-marked blocks below and the guardian-gated class on
  kc-form, and nothing else.

  The notice is the profile's GUARDIAN_LOGIN_BANNER_TITLE and _TEXT, which
  setup.sh writes into the realm as the attributes read here. While it is shown,
  the sign-in form and every identity provider stay hidden until the person
  ticks that they consent (resources/css/guardian-login.css), so nobody signs in
  without having had it in front of them. With no text, the page is upstream's.

  This is a copy, so it would quietly fall behind upstream's: the image build
  refuses to run when the Keycloak it extends ships a different login.ftl
  (keycloak/Dockerfile, stage theme). Take upstream's new one and put the
  guardian blocks back.
-->
<#import "template.ftl" as layout>
<#import "field.ftl" as field>
<#import "buttons.ftl" as buttons>
<#import "social-providers.ftl" as identityProviders>
<#import "passkeys.ftl" as passkeys>
<@layout.registrationLayout displayMessage=!messagesPerField.existsError('username','password') displayInfo=realm.password && realm.registrationAllowed && !registrationDisabled??; section>
<!-- template: login.ftl -->

    <#if section = "header">
        ${msg("loginAccountTitle")}
    <#elseif section = "form">
        <#-- guardian: the notice, and the consent that shows the form -->
        <#assign bannerTitle = (realm.attributes["guardianLoginBannerTitle"])!"">
        <#assign bannerText = (realm.attributes["guardianLoginBannerText"])!"">
        <#if bannerText?has_content>
            <section id="guardian-banner" class="${properties.kcAlertClass!} pf-m-info" aria-labelledby="guardian-banner-title">
                <div class="${properties.kcAlertIconClass!}"><span class="${properties.kcFeedbackInfoIcon!}" aria-hidden="true"></span></div>
                <h2 id="guardian-banner-title" class="${properties.kcAlertTitleClass!}">${bannerTitle}</h2>
                <div class="${properties.kcAlertDescriptionClass!}"><p id="guardian-banner-text">${bannerText}</p></div>
            </section>
            <#-- Back with a wrong password, the person consented a moment ago, and Keycloak's answer is in the form. -->
            <div class="${properties.kcCheckboxClass!} guardian-consent">
                <input type="checkbox" id="guardian-consent" class="${properties.kcCheckboxInputClass!}"
                       aria-describedby="guardian-banner-text" aria-controls="kc-form"
                       <#if messagesPerField.existsError('username','password')>checked<#else>autofocus</#if>>
                <label for="guardian-consent" class="${properties.kcCheckboxLabelClass!}">${msg("guardianBannerConsent")}</label>
            </div>
        </#if>
        <#-- /guardian -->
        <div id="kc-form" class="guardian-gated">
          <div id="kc-form-wrapper">
            <#if realm.password>
                <form id="kc-form-login" class="${properties.kcFormClass!}" onsubmit="login.disabled = true; return true;" action="${url.loginAction}" method="post" novalidate="novalidate">
                    <#if !usernameHidden??>
                        <#assign label>
                            <#if !realm.loginWithEmailAllowed>${msg("username")}<#elseif !realm.registrationEmailAsUsername>${msg("usernameOrEmail")}<#else>${msg("email")}</#if>
                        </#assign>
                        <@field.input name="username" label=label error=messagesPerField.getFirstError('username','password')
                            autofocus=true autocomplete="${(enableWebAuthnConditionalUI?has_content)?then('username webauthn', 'username')}" value=login.username!'' />
                        <@field.password name="password" label=msg("password") error="" forgotPassword=realm.resetPasswordAllowed autofocus=usernameHidden?? autocomplete="current-password">
                            <#if realm.rememberMe && !usernameHidden??>
                                <@field.checkbox name="rememberMe" label=msg("rememberMe") value=login.rememberMe?? />
                            </#if>
                        </@field.password>
                    <#else>
                        <@field.password name="password" label=msg("password") forgotPassword=realm.resetPasswordAllowed autofocus=usernameHidden?? autocomplete="current-password">
                            <#if realm.rememberMe && !usernameHidden??>
                                <@field.checkbox name="rememberMe" label=msg("rememberMe") value=login.rememberMe?? />
                            </#if>
                        </@field.password>
                    </#if>

                    <input type="hidden" id="id-hidden-input" name="credentialId" <#if auth.selectedCredential?has_content>value="${auth.selectedCredential}"</#if>/>
                    <@buttons.loginButton />
                </form>
            </#if>
            </div>
        </div>
        <@passkeys.conditionalUIData />
    <#elseif section = "socialProviders" >
        <#if realm.password && social.providers?? && social.providers?has_content>
            <#-- guardian: the agency's sign-in waits for the consent too -->
            <div class="guardian-gated">
            <@identityProviders.show social=social/>
            </div>
            <#-- /guardian -->
        </#if>
    <#elseif section = "info" >
        <#if realm.password && realm.registrationAllowed && !registrationDisabled??>
            <div id="kc-registration-container">
                <div id="kc-registration">
                    <span>${msg("noAccount")} <a href="${url.registrationUrl}">${msg("doRegister")}</a></span>
                </div>
            </div>
        </#if>
    </#if>

</@layout.registrationLayout>
