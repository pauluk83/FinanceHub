# FinanceHub for iPhone (xtool)

An iOS app built with [xtool](https://github.com/xtool-org/xtool), which bundles a SwiftPM
package into a signed `.app` and installs it on a device without a Mac. It is a separate
build from `npm run release` (the Windows installer and hosted web bundle are unaffected by
it), but every FinanceHub release must rebuild it too.

`FinanceHub/` is an xtool project:

- `Package.swift` — a **library** target (`FinanceHub`); xtool builds the app around it.
- `xtool.yml` — bundle id `uk.financehub.app`, icon and the `Info.plist` overrides.
- `Info.plist` — display name, dark appearance, portrait plus both landscapes.
- `Sources/FinanceHub/` — a SwiftUI shell that hosts the hosted web app in a `WKWebView`,
  with a loading state, an offline screen with retry, pull to refresh, and external links
  opened in Safari. Sign-in, sync and the ledger stay in the web app, so the phone reads
  the same budget as the Windows app.

## Every release

A release that updates only the web and Windows app is incomplete. `npm run release` copies
the hosted bundle it just built into the iPhone app. Then build the app:

```bash
# in WSL:
cd ios/FinanceHub && xtool dev build
# in the Windows shell, from the repository root (the scripts invoke wsl.exe):
npm run ios:package -- --skip-bundle --skip-build
```

`--package-only` (implied by `ios:package`) writes `release/ios/FinanceHub-<version>.ipa`
and a `.ipa.json` provenance sidecar, verifies that the built app has the same version and
web asset as `dist-web`, and prints the SHA-256; no phone is needed. Install it when the
phone is connected and trusted:

```bash
npm run ios:install -- --skip-bundle --skip-build
```

Then run `npm run release:check`; it fails if the IPA or sidecar is missing, mismatched or
stale. Push the release with `npm run release:push`, which reruns that check and refuses to
push on failure. If no phone is connected, report the IPA path and hash and say the phone was
not updated.
If you deployed the web outside `npm run release`, run `npm run bundle:ios -- --skip-build`
before building the app.

## Signing for AppsOnAir

AppsOnAir serves the IPA but does not sign it. After `npm run ios:package`, sign the release
IPA and repeat this when the 7-day development profile expires:

```bash
npm run ios:sign
# or choose a phone explicitly:
npm run ios:sign -- --udid 00008140-001A742C0E98801C
```

The script reads the xtool signing identity in WSL, registers the iPhone if needed, gets a
development profile for `uk.financehub.app.<team>`, and signs
`release/ios/FinanceHub-<version>.ipa` into `release/ios/FinanceHub-<version>-signed.ipa`
with a `.signed.ipa.json` sidecar. The unsigned IPA and its provenance are left unchanged.
Before publishing, it verifies the profile includes the UDID, CodeResources seals every
resource, and the Mach-O code signature and CMS signature verify.

The target UDID comes from `--udid`, `FINANCEHUB_IOS_UDID`, the connected iPhone, or the last
target saved in `release/ios/signing-target.json` (gitignored), so later runs work without
the phone connected. The script needs the xtool login and signing identity in WSL and the
local anisette server on `127.0.0.1:6969` (override with `XTL_ANISETTE_URL`). If the xtool
login has expired, run `xtool auth login -u <Apple ID> -m password` in WSL first and enter
the 2FA code.

## Build and install

xtool needs Linux, or Windows through WSL with the iPhone passed through on USB. There is
no way to build or sign an iOS app on the Windows side alone.

1. Install WSL and a distribution, then set up USB passthrough with
   [USBIPD](https://learn.microsoft.com/windows/wsl/connect-usb) and confirm the phone is
   bound to WSL. If `AFCClient.muxError` appears, or installs die at "Connecting", use the
   mux relay below instead: USBIPD drops the phone whenever it locks.
2. In WSL, install the Swift 6.4 toolchain from <https://swift.org/install/linux>.
3. Install xtool following <https://xtool.sh/documentation/xtool/installation-linux>.
4. Connect the iPhone, enable Developer Mode on it, and run:

   ```bash
   cd ios/FinanceHub
   xtool dev
   ```

   The first build compiles the iOS SDK modules and takes a few minutes; later runs are
   quick. xtool signs with your Apple ID and installs to the connected device. A free
   Apple ID works for your own phone, but installs expire after seven days, and xtool's
   docs recommend a throwaway Apple ID rather than your main account.

## The iTunes mux relay (instead of USBIPD)

USBIPD hands the phone's USB device to WSL, and that link drops whenever iOS re-enumerates
it — which happens every time the phone locks — so installs die part-way through. The relay
avoids that by leaving the phone with Windows and forwarding Apple's mux socket over TCP, so
libimobiledevice (and therefore xtool) in WSL reaches the device through `/var/run/usbmuxd`.

Apple's Windows device stack has to be installed and working first:

- **Apple Application Support** and **Apple Mobile Device Support**, from iTunes:
  `winget install --exact --id Apple.iTunes --force`. The `--force` matters — a broken
  support folder makes a plain install say "already installed" and repair nothing.
- **Bonjour**: `winget install --exact --id Apple.Bonjour`. `AppleMobileDeviceService.exe`
  will not start without `dnssd.dll`.
- `Apple Mobile Device Service` must be **Running** and listening on `127.0.0.1:27015`
  (`Get-Service "Apple Mobile Device Service"`). If it sits in START_PENDING and never binds,
  the iTunes reinstall above is what fixes it.

Publish that port to WSL and open it in the firewall (elevated PowerShell or cmd):

```
netsh interface portproxy add v4tov4 listenaddress=0.0.0.0 listenport=27015 connectaddress=127.0.0.1 connectport=27015
netsh advfirewall firewall add rule name="usbmuxd-relay-27015" dir=in action=allow protocol=TCP localport=27015
```

In WSL, [`relay/usbmuxd-relay.sh`](relay/usbmuxd-relay.sh) takes the socket over and forwards
it to the host, and [`relay/usbmuxd-relay.service`](relay/usbmuxd-relay.service) keeps it
alive. Install both from the repository:

```bash
cd ios/relay
sudo install -m 755 usbmuxd-relay.sh /usr/local/bin/usbmuxd-relay.sh
sudo install -m 644 usbmuxd-relay.service /etc/systemd/system/usbmuxd-relay.service
sudo systemctl daemon-reload
```

Enable the relay, and stop the local daemon from taking the socket back — only one process
may own `/var/run/usbmuxd`:

```bash
sudo systemctl mask usbmuxd
sudo systemctl enable --now usbmuxd-relay
idevice_id -l          # the phone's UDID, now coming through the relay
```

Release the phone from USBIPD first if it is attached (`usbipd detach --busid <bus>`), then
run xtool as your normal user: the Darwin SDK lives in that user's home, so a root shell
fails with `Error: Operation unsupported`. The relay unit starts with WSL, so a later
reinstall is just `xtool dev run` — no USBIPD, no re-attach. Because that unit is long-lived
it keeps the distribution running; stop it (`sudo systemctl disable --now usbmuxd-relay`)
and `wsl --shutdown` when you want WSL released.

## The Face ID lock and the vault

The shell locks the whole app — the budget, the credential vault and the AI section — before
the web view is ever visible. It uses `LocalAuthentication` with
`.deviceOwnerAuthentication`, so Face ID is the usual prompt, Touch ID is used where the phone
has it, and the device passcode is the fallback. The lock is on by default on a phone with a
passcode, engages the moment the app goes to the background, and also locks after an idle
period (five minutes unless changed in Settings → App lock).

Two consequences worth knowing:

- The lock is the shell's, not the web PIN. The web PIN stays device-workspace-only, so it is
  not offered in an account workspace; the Face ID lock works in every workspace.
- The vault passphrase lives in the **Keychain** at service `uk.financehub.app.vault`, with
  `WhenUnlockedThisDeviceOnly` and a `.userPresence` access control. Reading it needs the same
  Face ID/passcode check as opening the app, and it is held in memory only while unlocked.
  It is never written to the budget, sync, a backup or web storage.

An open vault stays open. The shell's lock draws its Face ID screen over the web view without
discarding it, so a lock and unlock no longer seals the credential vault: returning to the app
does not ask for the vault passphrase again. The vault is sealed only by its own **Lock vault**
button, by deleting it, or by a page reload — pull to refresh or a new launch — where the
Keychain passphrase reopens it.

On a successful vault unlock (and on create or passphrase change) the web app hands the
passphrase to the shell, which stores it; the next launch reads it back after authentication and
reopens the vault with no second prompt. Settings → App lock has the toggles, the idle time,
**Lock now** and **Forget the saved vault passphrase**. `NSFaceIDUsageDescription` in
`Info.plist` must stay in place or the Face ID prompt is refused.

The AI key follows the same gate. Settings → AI writes it into the vault's `ai` entry, the
assistant reads it only from an unlocked vault, and a key saved by an earlier build on the
iPhone is moved into the vault on the first unlock — the device-only copy is cleared, so it
cannot be used without the Face ID unlock. While the shell is locked there is no key to send
with, which is what keeps the AI section behind the lock.

The bridge is small and one-directional in shape: the shell injects
`window.financehubShell.call(type, payload)` at document start (`ShellBridge.bootstrapScript`),
replies as `{ ok, … }` or `{ ok: false, error }`, and pushes `financehub:native-locked` /
`financehub:native-unlocked` events. The web side is `app/src/nativeShell.ts`; it is inert
anywhere the object is absent, which is every target except this app.

`xtool dev build` compiles the shell without a device. The phone gets a new web half when
`bundle:ios` copies the build into the app and the app is reinstalled; deployment only updates
the website.

## The app carries its own copy of the web build

`npm run bundle:ios` builds the hosted bundle and copies it to
`Sources/FinanceHub/Resources/web`, which SwiftPM packs into the app. The shell serves that
copy from a loopback server (`LocalWebServer.swift`) at `http://127.0.0.1:51873/`, so
FinanceHub opens with no network and never loads `financehub-uk.pages.dev`.

Loopback HTTP is used rather than `file://` or a custom URL scheme because WKWebView only
treats those as secure contexts over http(s), and the vault, the sealed AI key, IndexedDB
and the service worker all need one. The port is fixed so the origin is stable between
launches; if something else holds it the server falls back to an arbitrary port instead of
failing to open.

What follows from that:

- The copied build is gitignored (about 1.3 MiB). A fresh checkout needs
  `npm run bundle:ios` before `xtool dev build`; without it the app falls back to the
  hosted URL rather than showing a blank screen.
- Sign-in is email and password only. Passkeys and social sign-in are bound to the hosted
  domain, so the login screen hides them in the app and says why instead of offering a
  button that cannot work. (Pointing Supabase at `http://127.0.0.1:51873/` would not fix
  passkeys, which are tied to the domain's associated apps.)
- The app never keeps an old build: it registers no service worker, unregisters any it
  finds and clears the Cache API on boot, the loopback server answers `no-store`, and the
  web view loads with `reloadIgnoringLocalCacheData` after clearing `URLCache`. Push
  notifications are therefore hosted-site only.
- Storage is per origin. A workspace that only ever lived in the old phone shell (the
  hosted origin) does not appear in the bundled app; sign in and let cloud sync bring the
  budget back.

## Changing the app

The web app is the product: edits under `app/` reach the phone after `npm run bundle:ios`
and a rebuild, since the app serves its own copy. The Swift files here only need touching
for native behaviour — the shell, the app lock, the local server, the offline screen, or
opening a link outside the web view.
