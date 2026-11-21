"""Turns `npx expo export --platform web` output into one self-contained HTML file whose viewport
is locked to a Pixel 10a screen (1080x2424 px at 2.625 density = 412 x 923 dp).

Usage: python3 scripts/build_web_preview.py dist out/index.html
"""
import base64
import glob
import os
import re
import sys

DEVICE_W, DEVICE_H = 412, 923  # Pixel 10a in dp / CSS px

dist, out = sys.argv[1], sys.argv[2]
html = open(f"{dist}/index.html").read()
js = open(glob.glob(f"{dist}/_expo/static/js/web/*.js")[0]).read()

# Inline the icon fonts the app actually uses (others are never loaded) as data URIs, so the
# single-file page needs no asset server.
USED_FONTS = ("MaterialCommunityIcons", "FontAwesome5_Solid")
for m in set(re.findall(r'"(/assets/[^"]+\.ttf)"', js)):
    if os.path.basename(m).split(".")[0] in USED_FONTS:
        data = base64.b64encode(open(dist + m, "rb").read()).decode()
        js = js.replace(f'"{m}"', f'"data:font/ttf;base64,{data}"')

js = js.replace("</script", "<\\/script")
html = re.sub(r'<script src="[^"]+" defer></script>', lambda m: "<script>" + js + "</script>", html)
html = html.replace("<!doctype html>", "<!DOCTYPE html>")
html = re.sub(r"<title>[^<]*</title>", "<title>Mobile DAW web preview</title>", html)

frame = f"""<meta name="theme-color" content="#121214" />
    <style>
      /* Pixel 10a viewport: the whole app (modals included) lives in a {DEVICE_W}x{DEVICE_H} body.
         transform makes the body the containing block for position:fixed children (RN-web modals). */
      html {{ height: 100%; background: #0b0b0d; overflow: hidden; box-sizing: border-box; }}
      body {{
        width: {DEVICE_W}px; height: {DEVICE_H}px; margin: 0 auto !important;
        position: relative; transform: translateZ(0); overflow: hidden !important;
        background: #121214; border-radius: 28px;
        box-shadow: 0 0 0 10px #1d1d22, 0 0 0 11px #34343c, 0 30px 80px #000c;
      }}
    </style>
    <script>
      // Never scale (CSS zoom/transform scale breaks touch coordinates in react-native-web).
      // If the window is smaller than the phone, the screen shrinks to the window instead.
      function fitDevice() {{
        var roomy = window.innerWidth >= {DEVICE_W} + 60 && window.innerHeight >= {DEVICE_H} + 40;
        var w = Math.min({DEVICE_W}, window.innerWidth), h = Math.min({DEVICE_H}, window.innerHeight - (roomy ? 40 : 0));
        var b = document.body.style;
        b.width = w + 'px';
        b.height = h + 'px';
        b.borderRadius = roomy ? '28px' : '0';
        b.boxShadow = roomy ? '' : 'none';
        document.documentElement.style.paddingTop = roomy ? Math.max(0, (window.innerHeight - h) / 2) + 'px' : '0';
      }}
      window.addEventListener('resize', fitDevice);
      document.addEventListener('DOMContentLoaded', fitDevice);
    </script>
    <style id="expo-reset">"""
html = html.replace('<style id="expo-reset">', frame, 1)
open(out, "w").write(html)
print(f"wrote {out} ({len(html)//1024} KB), viewport {DEVICE_W}x{DEVICE_H}")
