# FinanceHub for iPhone (xtool)

An iOS app built with [xtool](https://github.com/xtool-org/xtool), which bundles a SwiftPM
package into a signed `.app` and installs it on a device without a Mac. This is not part of
`npm run release`: the Windows installer and the hosted web bundle are unaffected.

`FinanceHub/` is an xtool project:

- `Package.swift` — a **library** target (`FinanceHub`); xtool builds the app around it.
- `xtool.yml` — bundle id `uk.financehub.app`, icon and the `Info.plist` overrides.
- `Info.plist` — display name, dark appearance, portrait plus both landscapes.
- `Sources/FinanceHub/` — a SwiftUI shell that hosts the hosted web app in a `WKWebView`,
  with a loading state, an offline screen with retry, pull to refresh, and external links
  opened in Safari. Sign-in, sync and the ledger stay in the web app, so the phone reads
  the same budget as the Windows app.

## Build and install

xtool needs Linux, or Windows through WSL with the iPhone passed through on USB. There is
no way to build or sign an iOS app on the Windows side alone.

1. Install WSL and a distribution, then set up USB passthrough with
   [USBIPD](https://learn.microsoft.com/windows/wsl/connect-usb) and confirm the phone is
   bound to WSL. If `AFCClient.muxError` appears, use the iTunes-relay workaround linked
   from xtool's installation page.
2. In WSL, install the Swift 6 toolchain from <https://swift.org/install/linux>.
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

## Changing the app

The web app is the product: edits under `app/` reach the phone as soon as the hosted
bundle is deployed. The Swift files here only need touching for native behaviour — the
shell, the offline screen, or opening a link outside the web view.
