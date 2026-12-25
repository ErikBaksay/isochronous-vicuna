"""Joins src/ into the single file index.html. Run: python3 build.py"""
import base64,os
os.chdir(os.path.dirname(os.path.abspath(__file__)))
r=lambda f:open(f).read()
font=base64.b64encode(open('src/archivo.woff2','rb').read()).decode()
html=f'''<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<!-- Blocks every network request from this page: data can only leave as a file you save or text you copy. -->
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex">
<meta name="mobile-web-app-capable" content="yes">
<meta name="theme-color" content="#dfe0e2">
<link rel="manifest" href="manifest.webmanifest">
<title>Ring</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%23dfe0e2'/%3E%3Ccircle cx='32' cy='32' r='18' fill='none' stroke='%230b0c0f' stroke-width='7'/%3E%3C/svg%3E">
<style>
{r('src/style.css').replace('ARCHIVO',font)}</style>
</head>
<body>
<div class="demo" id="demo" hidden><span>Demo with made-up data. No ring is connected.</span><button id="leave">Leave demo</button></div>
<main id="app"></main>
<nav aria-label="Main" hidden></nav>
<div id="msg" role="status" aria-live="polite"></div>
<script>
'use strict';
{r('src/core.js')}
{r('src/sim.js')}
{r('src/metal.js')}
{r('src/app.js')}</script>
<!-- Ring protocol ported from open_oura. MIT License.
{r('third_party/open_oura-LICENSE')}
Typeface: Archivo.
{r('third_party/archivo-OFL.txt').replace('--','- -')}-->
</body>
</html>
'''
open('index.html','w').write(html); print(len(html))
