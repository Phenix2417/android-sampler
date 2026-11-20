"""Turns `npx expo export --platform web` output into one self-contained HTML file whose viewport
is locked to a Pixel 10a screen (1080x2424 px at 2.625 density = 412 x 923 dp).

Usage: python3 scripts/build_web_preview.py dist out/index.html
"""
import glob
import re
import sys

DEVICE_W, DEVICE_H = 412, 923  # Pixel 10a in dp / CSS px

dist, out = sys.argv[1], sys.argv[2]
html = open(f"{dist}/index.html").read()
js = open(glob.glob(f"{dist}/_expo/static/js/web/*.js")[0]).read().replace("</script", "<\\/script")
html = re.sub(r'<script src="[^"]+" defer></script>', lambda m: "<script>" + js + "</script>", html)
html = html.replace("<!doctype html>", "<!DOCTYPE html>")
html = re.sub(r"<title>[^<]*</title>", "<title>Mobile DAW web preview</title>", html)

frame = f"""<meta name="theme-color" content="#121214" />
    <style>
      /* Pixel 10a viewport: the whole app (modals included) lives in a {DEVICE_W}x{DEVICE_H} body.
         transform makes the body the containing block for position:fixed children (RN-web modals). */
      html {{ height: 100%; background: #0b0b0d; overflow: hidden; box-sizing: border-box; }}
      body {{
        width: {DEVICE_W}px !important; height: {DEVICE_H}px !important; margin: 0 auto !important;
        position: relative; transform: translateZ(0); overflow: hidden !important;
        background: #121214; border-radius: 28px;
        box-shadow: 0 0 0 10px #1d1d22, 0 0 0 11px #34343c, 0 30px 80px #000c;
      }}
    </style>
    <script>
      // Scale (not reflow) the {DEVICE_W}x{DEVICE_H} screen to fit smaller windows.
      function fitDevice() {{
        var pad = window.innerWidth > {DEVICE_W} + 60 ? 48 : 0;
        var z = Math.min(1, (window.innerWidth - pad) / {DEVICE_W}, (window.innerHeight - pad) / {DEVICE_H});
        document.documentElement.style.zoom = String(z);
        document.documentElement.style.paddingTop = pad ? Math.max(0, (window.innerHeight / z - {DEVICE_H}) / 2) + 'px' : '0';
        document.body.style.borderRadius = pad ? '28px' : '0';
        document.body.style.boxShadow = pad ? '' : 'none';
      }}
      window.addEventListener('resize', fitDevice);
      document.addEventListener('DOMContentLoaded', fitDevice);
    </script>
    <style id="expo-reset">"""
html = html.replace('<style id="expo-reset">', frame, 1)
open(out, "w").write(html)
print(f"wrote {out} ({len(html)//1024} KB), viewport {DEVICE_W}x{DEVICE_H}")
