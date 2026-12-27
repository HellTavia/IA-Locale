#!/usr/bin/env python3
"""Construit l'interface web sans npm ni Vite : copie index.html, src/ et public/
dans le dossier de sortie, et remplace @capacitor/core par capacitor-shim.js
(via un importmap). Utilisé pour l'APK sans SDK et la version Windows sans installation.

    python3 scripts/build-web.py <dossier-sortie>
"""
import shutil
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
out = Path(sys.argv[1]).resolve()
if out.exists():
    shutil.rmtree(out)
out.mkdir(parents=True)

shutil.copytree(root / 'src', out / 'src')
for p in (root / 'public').iterdir():
    if p.is_dir():
        shutil.copytree(p, out / p.name)
    else:
        shutil.copy2(p, out / p.name)
shutil.copy2(root / 'android-sans-sdk' / 'web' / 'capacitor-shim.js', out / 'capacitor-shim.js')

html = (root / 'index.html').read_text(encoding='utf-8')
tag = '<script type="module"'
assert tag in html, 'index.html : script module introuvable'
html = html.replace(tag, '<script type="importmap">{"imports":{"@capacitor/core":"./capacitor-shim.js"}}</script>\n  ' + tag, 1)
(out / 'index.html').write_text(html, encoding='utf-8')
print(f'interface -> {out}')
