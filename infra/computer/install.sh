#!/usr/bin/env bash
# Installs /opt/hush into the image: the Dockerfile's last step, and the step
# the E2B template runs again over the published image after overlaying this
# checkout's files, so the two never drift. Runs as root; idempotent.
set -euo pipefail

if [ ! -f /opt/hush/desktop/extension/manifest.json ]; then
  echo "install.sh: /opt/hush/desktop/extension/manifest.json is missing; the overlay did not land" >&2
  exit 1
fi

# CR stripping keeps shebangs working even if the files came from a CRLF
# checkout; the chmods normalise modes whatever the copy gave them (a
# restrictive host umask would otherwise leave them unreadable to uid 1000).
sed -i 's/\r$//' /opt/hush/start.sh /opt/hush/control.py /opt/hush/browser.py \
  /opt/hush/cookies.py /opt/hush/cookie-host.py /opt/hush/egress.py
find /opt/hush/desktop -type f ! -name '*.png' -exec sed -i 's/\r$//' {} +
chmod 755 /opt/hush/start.sh /opt/hush/control.py /opt/hush/cookie-host.py /opt/hush/install.sh
chmod 644 /opt/hush/browser.py /opt/hush/cookies.py /opt/hush/egress.py
chmod -R a+rX /opt/hush

# System-wide GTK, fontconfig and Chromium settings: the home is a bind mount,
# so nothing per-user can be baked into the image. The managed Chromium policy
# keeps an owner sign-in during Take over from persisting a recoverable
# password or card into the bot-readable home; the extension loads from
# Debian's own extension directory, so no flag of ours can be overridden.
mkdir -p /etc/gtk-2.0 /etc/gtk-3.0 /etc/fonts /etc/chromium.d /etc/chromium/policies/managed \
  /etc/chromium/native-messaging-hosts /usr/share/chromium/extensions
cp /opt/hush/desktop/etc/gtk-2.0/gtkrc /etc/gtk-2.0/gtkrc
cp /opt/hush/desktop/etc/gtk-3.0/settings.ini /etc/gtk-3.0/settings.ini
cp /opt/hush/desktop/etc/fonts/local.conf /etc/fonts/local.conf
cp /opt/hush/desktop/etc/chromium.d/90-hush /etc/chromium.d/90-hush
cp /opt/hush/desktop/etc/chromium-policies.json /etc/chromium/policies/managed/hush.json
cp /opt/hush/desktop/etc/native-messaging-hosts/com.hush.cookies.json \
  /etc/chromium/native-messaging-hosts/com.hush.cookies.json
rm -rf /usr/share/chromium/extensions/hush
cp -r /opt/hush/desktop/extension /usr/share/chromium/extensions/hush

# hush-card renders a text card PNG for an original post. A plain renderer
# with no screen access, so unlike xdotool it belongs on a bot's PATH.
cp /opt/hush/desktop/bin/hush-card /usr/local/bin/hush-card
chmod 755 /usr/local/bin/hush-card
