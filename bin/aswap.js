#!/usr/bin/env node
import { main } from '../src/cli.js';
main(process.argv.slice(2)).catch((e) => {
  process.on('exit', () => console.error(`aswap: ${e.message}`)); // after the dashboard has given the terminal back
  process.exit(1);
});
