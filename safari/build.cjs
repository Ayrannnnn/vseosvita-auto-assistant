const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname,name),'utf8').replaceAll('\r','').trim();
const core = require('../android/bundle.cjs').replaceAll('\r','');
const end = core.indexOf('window.notaMobile = {');
if (end === -1) throw Error('Mobile reader entry point changed');
const source = read('app.js');
if (!source.includes('/* MOBILE_READER */')) throw Error('Missing reader');
const script = read('nota.meta.js') + '\n\n' +
    source.replace('/* MOBILE_READER */', () => core.slice(0,end).replace(/[ \t]+$/gm,''))
        .replace('/* NOTA_PANEL */', () => JSON.stringify(read('panel.html'))) + '\n';
new Function(script);
const dest = path.join(__dirname,'nota.user.js');
if (process.argv.includes('--check')) {
    if (read('nota.user.js') !== script.trim()) throw Error('Rebuild with node safari/build.cjs');
} else fs.writeFileSync(dest,script);
