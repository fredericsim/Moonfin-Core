# Google sign-in from an installed iPhone PWA

An installed iOS web app has separate login storage from Safari. Moonfin now
uses system Safari for supported OIDC handoffs, allowing Google to offer the
accounts available in that browser. Google may still request authentication,
consent, or additional verification.

The experience is:

1. Tap **Sign In · Google** in Moonfin.
2. Choose a Google account in Safari, signing in there if required.
3. Tap **Continue to Moonfin** to approve signing in the waiting app.
4. Switch back to Moonfin if Safari does not close. Moonfin completes sign-in
   automatically, including the existing account/PIN policy.

There is no emailed code, Quick Connect code entry, or token copying. The extra
approval identifies that the browser is authorizing a waiting app: following a
forwarded link must not silently sign another person's device into your account.
iOS does not offer this web app a supported API to bring an installed PWA to the
foreground from Safari. The completion page attempts `window.close()` and gives
app-switch instructions when Safari remains open.

## Server requirement

The OIDC plugin must advertise `PwaHandoff: true` and `PwaHandoffVersion: 2`
in `/sso/OIDC/Providers`. Fredflix
owns this plugin build. Its companion patch is
`oidc/patches/pwa-sign-in-handoff.patch`, applied after the existing Google
discovery patch by `scripts/build-oidc-plugin.sh`; the resulting plugin version
is **1.1.0.3**. Both changes are required to enable this flow. An older plugin
continues to use the existing current-tab web sign-in.

The companion patch is prepared in the workspace's local Fredflix checkout at
`.context/fredflix-deployment`. No live server is changed by building either
repository. Installing a Jellyfin plugin requires a separately planned deployment
and may require restarting Jellyfin.

## Protocol

- `POST Pwa/Initiate/{providerId}` requires the server's own `Origin`. It creates
  a five-minute request with independent 256-bit poll and launch secrets.
- `GET Pwa/Start/{providerId}?id=…&launch=…` consumes the launch nonce once and
  enters the existing OIDC flow. PKCE, nonce, state, browser-binding cookies,
  claim checks, user linking, and account restrictions remain in force.
- The callback stages a one-use session on the server. Safari receives a
  confirmation page, never the session token. Approval requires that page's
  confirmation value and its HttpOnly browser-binding cookie.
- `POST Pwa/Poll/{id}` carries the poll secret in JSON and reports approval
  without consuming it or exposing the one-use OIDC token.
- `POST Pwa/Redeem/{id}` carries the same secret and device metadata. The server
  retains the verified authorization and shares concurrent redemption requests.
  Before credentials exist, a transient failure can be retried; once they exist,
  retries return the same cached session, including when a response was lost.
  The existing account linking, disabled-account checks, and session creation
  logic are reused. Ordinary `Auth/{providerId}` remains a one-use endpoint.

Request secrets and final credentials never appear in redirect URLs. Handoff
responses use no-store and no-referrer headers. Anonymous requests are bounded
per source and globally, expire, and can be cancelled. Pending active requests
are retained in the PWA's own local storage until completion/cancellation/expiry,
so a PWA relaunch can resume. In-flight exchanges are shared across sign-in
screens. An approved result is staged with the same expiry until a screen
acknowledges processing it; navigation preserves it and explicit cancellation
revokes it. Completion callbacks explicitly return whether they processed the
credentials. A busy or disposed screen returns false and receives the retained
result again when available, without another browser sign-in. A shared completion
lease prevents cancellation, revocation, acknowledgement, or a second screen
from interfering while credentials are being applied. The Cancel
button is disabled during that phase; it remains available while waiting for
browser approval. Navigation retains the unfinished sign-in; when its in-flight
operation settles, the replacement screen can acquire ownership and resume it. Polling pauses in the background and resumes when
the app is foregrounded.

Cold startup checks for a valid pending handoff on a saved Jellyfin server
before auto-login or active-session bootstrap, and opens that server's login
screen to resume it. A successful competing sign-in retires older handoffs and
revokes their unused credentials, including exchanges that finish late.
When saved-profile selection adopts a staged token for the active session,
cleanup transfers ownership to that session and does not log it out or send a
server-side handoff cancellation. Later stale cleanup handlers also preserve it.
Ownership uses the credentials recorded after a successful session switch,
independently of the mutable cached client. Successful Jellyfin switches persist
ownership on the saved profile for that exact token before reporting success.
A disposed callback therefore acknowledges a completed switch, and cold-start
expiry preserves committed credentials even if stale handoff data remains.
Importing a different token clears that token's ownership marker until its own
switch completes. Rejected imports restore the previous
client and current-user state before revoking the rejected token; a prior saved
token for the same profile is restored when it was overwritten by that import.
Client restoration covers active and factory-cached online clients, including
first login and failures before the new client becomes active. It restores the
previous connection or clears the rejected credentials before revoking them.
Browser-session binding retains the original handoff token as ownership metadata
on a replacement token. The pending journal records issued tokens before a
completion lease ends, so retries and cold-start cleanup can restore the original
profile and revoke both unused sessions. A successfully adopted replacement and
unrelated newer tokens remain intact. These optional local metadata fields are
additive; there is no bulk migration or backfill.
Rollback snapshots the target saved profile independently of the current user,
so an inactive profile's prior token and metadata are preserved too. Rejected
requests are retired before rollback yields and stay locked through rollback,
preventing redelivery during cleanup.
The original rollback snapshot belongs to the shared exchange and is persisted
with the pending request before credentials are imported. It survives screen
replacements and cold restarts; rejection, cancellation, or expiry restores the
previous saved profile and last-account selection without changing a newer
sign-in. Recovery recognizes partially written server/user selectors and finishes
restoring them before restoring profile tokens. Successful session switches
persist a selection revision so a newer selection wins even when its server/user
pair matches an interrupted write. If the snapshot cannot be saved, import waits
for a retry. Cancelled requests retain their snapshot, staged credentials, and a
cancellation marker
until restoration and matching saved-profile removal finish. Failed local writes
keep that journal for recovery after restart, and queued removal preserves tokens
adopted by a successful profile selection.
Queued profile restoration also rechecks committed ownership before writing.
A new handoff waits for the previous request's local cleanup before replacing
its journal. The sign-in button stays disabled while cleanup runs; a conflict
detected during a tap offers a retry without opening Safari. Reattaching the
same attempt preserves its staged credentials and original rollback snapshot.
Startup waits for cleanup before auto-login reads the saved profile. A
replacement that reaches expiry while another screen owns completion keeps
checking until the lease ends, then
clears the finished request or offers a fresh sign-in.
Both sign-in screens verify the PIN with the staged handoff credentials before
importing them into the cached client, saved profiles, or current-user state.
Acknowledgement retires the request identity so an already-mounted replacement
cannot redeem it again or reopen a dismissed PIN prompt. Revocation
removes saved profile records and the imported-user cache only when their server
and token match the discarded credentials; newer credentials remain intact.
Handled failures, including PIN dismissal, explicitly reject the staged session
and revoke it after the completion lease ends. Cold-start expiry captures cached
credentials before clearing storage and performs the same cleanup, while leaving
credentials already adopted by the active profile intact.
Returning to login then requires a fresh Google sign-in tap. Navigation alone
and failed competing sign-ins continue to preserve the pending request.

The Safari launch URI is prepared before the tap so opening `x-safari-https`
remains synchronous with user activation. The handoff applies only to installed
iOS/iPadOS PWAs on HTTPS with a compatible server. Regular browser tabs and
native apps retain their existing sign-in paths.

## Local verification

Flutter tests cover same-origin eligibility, provider capability negotiation,
request/credential transport, cancellation, foreground resume, and retained
requests. The companion plugin patch includes state expiry/replay/cancellation
checks and an OIDC integration test with a mock issuer and separate browser/PWA
cookie contexts. iPhone simulator tests use a local HTTPS account-picker fixture;
they do not prove real Google account-session reuse or physical-device behavior.

Observed local results:

- The auth/login/web regression suite passed: **287 passed, one skipped**.
- The latest focused sign-in, session, and storage suite passed: **277 passed**, covering
  first login and cross-server rollback, rotated-token ownership and recovery,
  partial selector recovery, interrupted/failed profile removal, concurrent
  profile adoption, cold-restart rollback and account selection, interrupted cleanup,
  queued persistence, browser-session binding, interrupted-import rollback and expiry during another screen's lease,
  durable adoption across restart and navigation,
  inactive-profile restoration and rejection cleanup races,
  committed credential ownership, failed-switch rollback, rejected
  completion and cold-start expiry cleanup, PIN gating
  before credential import, acknowledged-request replay prevention,
  revoked credential removal, saved-profile
  token adoption, startup priority,
  competing account selection, completion ownership, navigation at each await,
  redemption
  retries, deferred completion, cancellation races, both sign-in screens, PIN
  policy, and provider capability checks.
- Static analysis of all changed Dart code and tests passed.
- An earlier prototype passed a complete release web build with WebAssembly
  and JavaScript fallback. Protocol version 2 is covered by the current targeted
  Flutter tests and the pinned server build.
- Fredflix's pinned Docker build passed **541 unit tests and 122 integration
  tests**, then produced and verified `oidc-auth-1.1.0.3.zip` and its catalog checksum.
- An earlier installed iOS 26.2 simulator prototype completed the code-free flow with the local
  account-picker fixture. System Safari stayed open after approval; switching
  back to the PWA completed sign-in. This does not verify a live Google session.

Detailed local logs and the simulator screenshot are under `.context/oidc-*`.
