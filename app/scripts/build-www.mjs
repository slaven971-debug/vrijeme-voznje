// Pravi app/www iz web aplikacije (../index.html) za Android:
// iste funkcije i proračuni, samo se doda native.js (GPS u pozadini, dijeljenje, obavještenja, glas)
// i pdf-lib se učitava iz aplikacije (radi bez interneta).
import {readFileSync, writeFileSync, mkdirSync, copyFileSync, rmSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, '..'), root = join(app, '..'), www = join(app, 'www');
rmSync(www, {recursive: true, force: true});
mkdirSync(join(www, 'vendor'), {recursive: true});
let html = readFileSync(join(root, 'index.html'), 'utf8');
const PDF_CDN = '<script src="https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js"></script>';
if (!html.includes(PDF_CDN)) throw new Error('index.html: pdf-lib script tag not found');
const build = process.env.VV_BUILD || 'dev';
html = html.replace(PDF_CDN,
  '<script>window.VV_BUILD=' + JSON.stringify(build) + ';</script>\n' +
  '<script src="capacitor.js"></script>\n<script src="native.js"></script>\n' +
  '<script src="vendor/pdf-lib.min.js"></script>');
// u aplikaciji nema service workera (sve je već u APK-u)
html = html.replace("if('serviceWorker' in navigator)window.addEventListener", "if(!window.VVNative&&'serviceWorker' in navigator)window.addEventListener");
writeFileSync(join(www, 'index.html'), html);
copyFileSync(join(app, 'native.js'), join(www, 'native.js'));
copyFileSync(join(app, 'node_modules/@capacitor/core/dist/capacitor.js'), join(www, 'capacitor.js'));
copyFileSync(join(app, 'node_modules/pdf-lib/dist/pdf-lib.min.js'), join(www, 'vendor/pdf-lib.min.js'));
for (const f of ['icon-192.png', 'icon-512.png', 'manifest.webmanifest']) copyFileSync(join(root, f), join(www, f));
console.log('www ready, build', build);
