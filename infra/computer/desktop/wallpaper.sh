#!/usr/bin/env bash
# Renders the desktop wallpaper at image build time (ImageMagick 6). Layered
# gradients and soft light spots only; no noise or randomness, so the output
# is byte-identical across builds.
set -euo pipefail
out="$1"

# Composed at a quarter of the final size: the Gaussian upscale is the blur.
w=480
h=300
convert -size "${w}x${h}" -define gradient:angle=25 gradient:'#2f74cc-#0a1a3c' \
  \( -size "${w}x${h}" -define gradient:center=130,80 -define gradient:radii=250,190 \
     radial-gradient:'rgba(66,192,214,0.82)-rgba(66,192,214,0)' \) -compose Over -composite \
  \( -size "${w}x${h}" -define gradient:center=350,110 -define gradient:radii=200,150 \
     radial-gradient:'rgba(136,200,255,0.6)-rgba(136,200,255,0)' \) -compose Over -composite \
  \( -size "${w}x${h}" -define gradient:center=40,290 -define gradient:radii=220,160 \
     radial-gradient:'rgba(16,110,150,0.55)-rgba(16,110,150,0)' \) -compose Over -composite \
  \( -size "${w}x${h}" -define gradient:center=440,310 -define gradient:radii=300,190 \
     radial-gradient:'rgba(3,8,26,0.65)-rgba(3,8,26,0)' \) -compose Over -composite \
  -blur 0x10 \
  -filter Gaussian -resize 1920x1200! \
  -dither FloydSteinberg -depth 8 "png24:$out"
