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
   bound to WSL. If `AFCClient.muxError` appears, or installs die at "Connecting", use the
   mux relay below instead: USBIPD drops the phone whenever it locks.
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

In WSL, `/usr/local/bin/usbmuxd-relay.sh` owns the socket and forwards it to the host:

```bash
#!/bin/bash
HOST=$(ip route show default | awk '{print $3}')
rm -f /var/run/usbmuxd
exec /usr/bin/socat UNIX-LISTEN:/var/run/usbmuxd,fork,reuseaddr,mode=666 "TCP:$HOST:27015"
```

and `/etc/systemd/system/usbmuxd-relay.service` keeps it alive:

```ini
[Unit]
Description=usbmuxd socket relay to the Windows Apple mux (port 27015)
After=network.target

[Service]
ExecStart=/usr/local/bin/usbmuxd-relay.sh
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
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

## Changing the app

The web app is the product: edits under `app/` reach the phone as soon as the hosted
bundle is deployed. The Swift files here only need touching for native behaviour — the
shell, the offline screen, or opening a link outside the web view.
