// Runs the REAL Java transport (RsServer/RsClient) in a child JVM and presents it with the same
// "net" interfaces room.js expects. Used by the end-to-end test only.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

function launch(classesDir) {
  const child = spawn('java', ['-cp', classesDir, 'Bridge'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const rl = createInterface({ input: child.stdout });
  const cmd = (...a) => child.stdin.writable && child.stdin.write(a.join('\t') + '\n');
  return { child, rl, cmd };
}

export function hostBridge(classesDir, { port = 0, max = 8, pingMs = 150, timeoutMs = 900 } = {}) {
  const { child, rl, cmd } = launch(classesDir);
  const h = { up: [], down: [], line: [] };
  let ready;
  const readyP = new Promise((r) => { ready = r; });
  rl.on('line', (l) => {
    const [k, a, b] = l.split('\t');
    if (k === 'READY') ready(Number(a));
    else if (k === 'UP') h.up.forEach((f) => f(Number(a)));
    else if (k === 'DOWN') h.down.forEach((f) => f(Number(a), b));
    else if (k === 'LINE') h.line.forEach((f) => f(Number(a), l.slice(k.length + a.length + 2)));
  });
  cmd('HOST', port, max, pingMs, timeoutMs);
  return {
    ready: readyP,
    stop: () => { cmd('STOP'); },
    kill: () => child.kill('SIGKILL'),
    net: {
      broadcast: (line) => cmd('BCAST', line),
      send: (id, line) => cmd('SEND', id, line),
      kick: (id) => cmd('KICK', id),
      onPeerUp: (f) => h.up.push(f),
      onPeerDown: (f) => h.down.push(f),
      onLine: (f) => h.line.push(f),
    },
  };
}

export function clientBridge(classesDir, port, { pingMs = 150, timeoutMs = 900, giveUpMs = 20000 } = {}) {
  const { child, rl, cmd } = launch(classesDir);
  const lineH = [], linkH = [];
  let state = 'connecting';
  rl.on('line', (l) => {
    const [k, a, b] = l.split('\t');
    if (k === 'STATE') { state = a; linkH.forEach((f) => f(a, b || '')); }
    else if (k === 'CLINE') lineH.forEach((f) => f(l.slice(k.length + 1)));
  });
  cmd('CONNECT', '127.0.0.1', port, pingMs, timeoutMs, giveUpMs);
  return {
    get state() { return state; },
    stop: () => cmd('STOP'),
    kill: () => child.kill('SIGKILL'), // like a phone losing power / leaving range: no goodbye
    networkChanged: () => cmd('NETCHG'),
    net: {
      send: (line) => { cmd('CSEND', line); return true; },
      onLine: (f) => lineH.push(f),
      onLink: (f) => linkH.push(f),
    },
  };
}
