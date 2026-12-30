#!/usr/bin/env node
import { main } from '../src/cli.js';
import { debug, strayNetworkError } from '../src/log.js';

// aswap must never close by itself over a network hiccup (see strayNetworkError). Anything else ends it as node
// would: the error printed, exit code 1 (the dashboard gives the terminal back first).
process.on('uncaughtException', (e) => {
  if (strayNetworkError(e)) return debug(`ignored a stray network error: ${e?.message}`);
  console.error(e?.stack ?? e);
  process.exit(1);
});
main(process.argv.slice(2)).catch((e) => {
  process.on('exit', () => { // after the dashboard has given the terminal back
    console.error(`aswap: ${e.message}`);
    for (const d of e.detail ?? []) console.error(`  ${d}`);
    if (e.fix) console.error(`  What to do: ${e.fix}`);
  });
  process.exit(1);
});
