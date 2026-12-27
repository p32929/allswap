#!/usr/bin/env node
import { main } from '../src/cli.js';
main(process.argv.slice(2)).catch((e) => {
  process.on('exit', () => { // after the dashboard has given the terminal back
    console.error(`aswap: ${e.message}`);
    for (const d of e.detail ?? []) console.error(`  ${d}`);
    if (e.fix) console.error(`  What to do: ${e.fix}`);
  });
  process.exit(1);
});
