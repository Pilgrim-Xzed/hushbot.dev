# The hush computer: headless X desktops (a default screen, plus a screen per
# bot on a machine bots share) behind a token-auth control server. One machine
# per owner for the shared computer types, one per bot for confidential; run as
# uid 1000 with no privilege escalation.

# The builder renders the wallpaper and dock icons once, so the runtime image
# carries neither ImageMagick nor librsvg. The browser icon is Chromium's own,
# taken from the chromium package at runtime.
FROM debian:bookworm-slim@sha256:3783cc01769c7b2b1b83a5c5ad96c815348e28ed7da68e2e3687004faa906251 AS builder
RUN apt-get update && apt-get install -y --no-install-recommends \
    imagemagick \
    librsvg2-bin \
  && rm -rf /var/lib/apt/lists/*
COPY desktop/wallpaper.sh /src/wallpaper.sh
COPY desktop/icons/ /src/icons/
RUN sed -i 's/\r$//' /src/wallpaper.sh \
  && mkdir -p /out/icons \
  && bash /src/wallpaper.sh /out/wallpaper.png \
  && rsvg-convert -w 128 -h 128 /src/icons/terminal.svg -o /out/icons/terminal.png \
  && rsvg-convert -w 128 -h 128 /src/icons/files.svg -o /out/icons/files.png

# x11-xserver-utils provides xrdb; gnome-themes-extra the GTK2 Adwaita-dark
# theme pcmanfm needs (it is a GTK2 app, outside the GTK3 dark preference).
# fonts-dejavu-core and fonts-liberation are the fonts an ordinary Debian
# desktop has (DejaVu its default families, Liberation the Arial, Times New
# Roman and Courier New metrics): pages lay out as their authors measured
# them, and the browser's fonts look like any Debian install's, not a
# kiosk's. DejaVu is named because fontconfig settles for Liberation alone.
# git, ffmpeg, jq and python3-bs4 serve the CMO bot's channel skills: site
# fixes as pull requests, video crops and captions, JSON in the shell and
# parsing the pages it fetches. xdotool moves off PATH to /opt/hush/libexec,
# where only control.py calls it: a bot's shell has no screen tool by name.
FROM debian:bookworm-slim@sha256:3783cc01769c7b2b1b83a5c5ad96c815348e28ed7da68e2e3687004faa906251
RUN apt-get update && apt-get install -y --no-install-recommends \
    xvfb \
    x11-xserver-utils \
    openbox \
    picom \
    tint2 \
    feh \
    chromium \
    xterm \
    pcmanfm \
    gnome-themes-extra \
    xdotool \
    python3 \
    python3-bs4 \
    python3-pil \
    fonts-dejavu-core \
    fonts-inter \
    fonts-jetbrains-mono \
    fonts-liberation \
    fonts-noto-color-emoji \
    ca-certificates \
    procps \
    curl \
    git \
    jq \
    ffmpeg \
    tini \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /opt/hush/libexec \
  && mv /usr/bin/xdotool /opt/hush/libexec/xdotool \
  && groupadd --gid 1000 hush \
  && useradd --uid 1000 --gid hush --create-home --home-dir /home/hush --shell /bin/bash hush
# The chmod in the RUN below normalizes modes: a restrictive host umask would
# otherwise leave these unreadable to uid 1000 at runtime. COPY --chmod would
# do the same but needs BuildKit, and the adapter's auto-build uses the
# classic builder. The sed strips CR so shebangs work even if the build
# context came from a CRLF checkout. cookie-host.py is the native messaging
# host of the hush extension (desktop/extension), which carries sign-ins
# between screens (browser.py) and loads from Debian's own extension
# directory, so no flag of ours can be overridden; the unit tests stay out.
COPY start.sh /opt/hush/start.sh
COPY control.py browser.py cookies.py cookie-host.py egress.py /opt/hush/
COPY desktop/ /opt/hush/desktop/
COPY --from=builder /out/ /opt/hush/desktop/
# System-wide GTK, fontconfig and Chromium settings: the home is a bind mount,
# so nothing per-user can be baked into the image. The managed Chromium policy
# keeps an owner sign-in during Take over from persisting a recoverable
# password or card into the bot-readable home.
RUN sed -i 's/\r$//' /opt/hush/start.sh /opt/hush/control.py /opt/hush/browser.py \
    /opt/hush/cookies.py /opt/hush/cookie-host.py /opt/hush/egress.py \
  && find /opt/hush/desktop -type f ! -name '*.png' -exec sed -i 's/\r$//' {} + \
  && chmod 755 /opt/hush/start.sh /opt/hush/control.py /opt/hush/cookie-host.py \
  && chmod -R a+rX /opt/hush \
  && mkdir -p /etc/gtk-2.0 /etc/gtk-3.0 /etc/fonts /etc/chromium.d /etc/chromium/policies/managed \
    /etc/chromium/native-messaging-hosts \
  && cp /opt/hush/desktop/etc/gtk-2.0/gtkrc /etc/gtk-2.0/gtkrc \
  && cp /opt/hush/desktop/etc/gtk-3.0/settings.ini /etc/gtk-3.0/settings.ini \
  && cp /opt/hush/desktop/etc/fonts/local.conf /etc/fonts/local.conf \
  && cp /opt/hush/desktop/etc/chromium.d/90-hush /etc/chromium.d/90-hush \
  && cp /opt/hush/desktop/etc/chromium-policies.json /etc/chromium/policies/managed/hush.json \
  && cp /opt/hush/desktop/etc/native-messaging-hosts/com.hush.cookies.json \
    /etc/chromium/native-messaging-hosts/com.hush.cookies.json \
  && mkdir -p /usr/share/chromium/extensions \
  && cp -r /opt/hush/desktop/extension /usr/share/chromium/extensions/hush
ENV DISPLAY=:1 \
    HOME=/home/hush \
    LANG=C.UTF-8
WORKDIR /home/hush
EXPOSE 7070
USER 1000:1000
# tini reaps zombies where no outer init exists. Daytona runs /usr/bin/tini
# itself; under Docker's `Init: true` the double init is harmless.
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/hush/start.sh"]
