"""Joins src/ into the single file index.html. Run: python3 build.py"""
import os
os.chdir(os.path.dirname(os.path.abspath(__file__)))
r=lambda f:open(f).read()
html=f'''<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<!-- Blocks every network request from this page: data can only leave as a file you save or text you copy. -->
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex">
<meta name="mobile-web-app-capable" content="yes">
<meta name="theme-color" content="#dde2e5" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0f1d26" media="(prefers-color-scheme: dark)">
<title>Ring</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%2314232e'/%3E%3Ccircle cx='32' cy='32' r='18' fill='none' stroke='%23dde2e5' stroke-width='7'/%3E%3C/svg%3E">
<style>
{r('src/style.css')}</style>
</head>
<body>
<main>
<div class="demo" id="demo" hidden><span>Demo with made-up data. No ring is connected.</span><button class="plain" id="leave">Leave demo</button></div>
<div id="msg" role="status" aria-live="polite"></div>
<div id="app"></div>
</main>
<script>
'use strict';
{r('src/core.js')}
{r('src/sim.js')}
{r('src/app.js')}</script>
<!-- Ring protocol ported from open_oura. MIT License.
{r('third_party/open_oura-LICENSE')}-->
</body>
</html>
'''
open('index.html','w').write(html); print(len(html))
