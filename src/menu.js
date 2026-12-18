// Tiny arrow-key menu on node:readline. No deps.
import readline from 'node:readline';

// Pure: next cursor position, wrapping.
export const move = (i, delta, n) => (i + delta + n) % n;

function raw(on) {
  if (on) { readline.emitKeypressEvents(process.stdin); process.stdin.setRawMode(true); process.stdin.resume(); process.stdout.write('\x1b[?25l'); }
  else { process.stdin.setRawMode(false); process.stdin.pause(); process.stdout.write('\x1b[?25h'); }
}

// One keypress at a time; Ctrl+C restores the terminal and exits.
function keys(onKey) {
  const h = (_s, k = {}) => {
    if (k.ctrl && k.name === 'c') { process.stdin.off('keypress', h); raw(false); process.stdout.write('\n'); process.exit(130); }
    onKey(k, () => { process.stdin.off('keypress', h); raw(false); });
  };
  raw(true);
  process.stdin.on('keypress', h);
}

// Resolves to the chosen index, or null on Esc/q. `bind(update)` lets the caller replace the item
// texts later (same count), e.g. as async results arrive.
export function select(title, items, bind) {
  return new Promise((resolve) => {
    let i = 0;
    let finished = false;
    const draw = (redraw) => {
      if (redraw) process.stdout.write(`\x1b[${items.length + 1}A`);
      process.stdout.write(`\x1b[J${title}\n` + items.map((t, j) => (j === i ? `\x1b[36m> ${t}\x1b[0m` : `  ${t}`)).join('\n') + '\n');
    };
    draw(false);
    bind?.((next) => { if (!finished) { items = next; draw(true); } });
    keys((k, done) => {
      const finish = (v) => { finished = true; process.stdout.write(`\x1b[${items.length + 1}A\x1b[J`); done(); resolve(v); };
      if (k.name === 'up' || k.name === 'k') { i = move(i, -1, items.length); draw(true); }
      else if (k.name === 'down' || k.name === 'j') { i = move(i, 1, items.length); draw(true); }
      else if (k.name === 'return') finish(i);
      else if (k.name === 'escape' || k.name === 'q') finish(null);
    });
  });
}

// y/N, one keypress. Anything but y is "no".
export function confirm(question) {
  return new Promise((resolve) => {
    process.stdout.write(`${question} [y/N] `);
    keys((k, done) => { done(); process.stdout.write('\n'); resolve(k.name === 'y'); });
  });
}
