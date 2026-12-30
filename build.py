"""Joins src/ into the single file index.html. Run: python3 build.py"""
import base64,gzip,os
os.chdir(os.path.dirname(os.path.abspath(__file__)))
r=lambda f:open(f).read()
model=base64.b64encode(gzip.compress(open('src/sleep.wasm','rb').read(),9,mtime=0)).decode()
b64=lambda f:base64.b64encode(open(f,'rb').read()).decode()
css=r('src/style.css')
for n in ('young-serif','gantari'): css=css.replace('FONT:'+n,b64(f'src/{n}.woff2'))
for n in ('sleep','pulse','steps','calm','warm'): css=css.replace('PIC:'+n,b64(f'src/{n}.webp'))
html=f'''<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<!-- Blocks every network request from this page: data can only leave as a file you save or text you copy. -->
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data:; font-src data:; manifest-src 'self'; worker-src 'self' blob:; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex">
<meta name="mobile-web-app-capable" content="yes">
<meta name="theme-color" content="#fdf4e8">
<link rel="manifest" href="manifest.webmanifest">
<title>Ring</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%23fdf4e8'/%3E%3Ccircle cx='32' cy='32' r='18' fill='none' stroke='%23a53a17' stroke-width='7'/%3E%3C/svg%3E">
<style>
{css}</style>
</head>
<body>
<div class="demo" id="demo" hidden><span></span><button id="leave">Leave demo</button></div>
<main id="app"></main>
<nav aria-label="Main" hidden></nav>
<div id="msg" role="status" aria-live="polite"></div>
<!-- The sleep model, packed: third_party/sleep. -->
<script type="text/plain" id="model">{model}</script>
<script>
'use strict';
{r('src/core.js')}
{r('src/sim.js')}
{r('src/motion.js')}
{r('src/app.js')}</script>
<!-- Ring protocol ported from open_oura. MIT License.
{r('third_party/open_oura-LICENSE')}
Typeface: Young Serif.
{r('third_party/young-serif-OFL.txt').replace('--','- -')}
Typeface: Gantari.
{r('third_party/gantari-OFL.txt').replace('--','- -')}-->
</body>
</html>
'''
open('index.html','w').write(html); print(len(html))
