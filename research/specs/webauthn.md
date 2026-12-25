# WebAuthn platform-authenticator capability queries

Track R1 record group `webauthn` (review: draft). Machine-readable records: [`webauthn.json`](webauthn.json). Profile fields: `devices.authenticators`.

## Summary

IDL facts only in this pass: types, exposure and secure-context gating come from the spec IDL; value ranges are those of the IDL type. Spec prose rules for these members are left for the living-track pass (see research/notes/R1-notes.md).

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`PublicKeyCredential.getClientCapabilities()`](https://w3c.github.io/webauthn/#dom-publickeycredential-getclientcapabilities) | `Promise<PublicKeyCredentialClientCapabilities>` | Window | yes | object; promise: true; interface: PublicKeyCredentialClientCapabilities [idl-only] | `webauthn/` `webdriver/tests/classic/external/webauthn/` |
| [`PublicKeyCredential.isConditionalMediationAvailable()`](https://w3c.github.io/webauthn/#dom-publickeycredential-isconditionalmediationavailable) | `Promise<boolean>` | Window | yes | boolean; promise: true [idl-only] | `webauthn/` `webdriver/tests/classic/external/webauthn/` |
| [`PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()`](https://w3c.github.io/webauthn/#dom-publickeycredential-isuserverifyingplatformauthenticatoravailable) | `Promise<boolean>` | Window | yes | boolean; promise: true [idl-only] | `webauthn/` `webdriver/tests/classic/external/webauthn/` |

## Member-level WPT files (filename or text match)

- `PublicKeyCredential.getClientCapabilities()`: `webauthn/getclientcapabilities.https.html`
- `PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()`: `webauthn/isuserverifyingplatformauthenticatoravailable.https.html`
