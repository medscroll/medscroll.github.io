#!/usr/bin/env node
/* Outil en ligne de commande (Node 18+) pour fabriquer ou lire des fichiers .medscroll.
 *   node medscroll-cli.js encode cours.json cours.medscroll
 *   node medscroll-cli.js decode cours.medscroll cours.json
 * Le JSON suit le schéma décrit dans FORMAT-MEDSCROLL.md. */
const fs = require('fs');
const M = require('./medscroll.js');
const [cmd, input, output] = process.argv.slice(2);
(async () => {
  if (!['encode', 'decode'].includes(cmd) || !input || !output) {
    console.error('Usage : node medscroll-cli.js encode|decode entrée sortie');
    process.exit(2);
  }
  const data = fs.readFileSync(input);
  if (cmd === 'encode') fs.writeFileSync(output, await M.encode(JSON.parse(data.toString('utf8'))));
  else fs.writeFileSync(output, JSON.stringify(await M.decode(new Uint8Array(data)), null, 2));
  console.log('OK :', output);
})().catch((e) => { console.error('Erreur :', e.message); process.exit(1); });
