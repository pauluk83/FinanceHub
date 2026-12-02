#!/bin/bash
# Bind the usbmuxd socket to the Windows Apple Mobile Device Service mux, which
# netsh portproxy exposes on port 27015. This replaces USBIPD passthrough: the
# phone stays with Windows, and libimobiledevice/xtool talk to it through here.
HOST=$(ip route show default | awk '{print $3}')
if [ -z "$HOST" ]; then
  echo "no default route; cannot find the Windows host" >&2
  exit 1
fi
rm -f /var/run/usbmuxd
exec /usr/bin/socat UNIX-LISTEN:/var/run/usbmuxd,fork,reuseaddr,mode=666 "TCP:$HOST:27015"
