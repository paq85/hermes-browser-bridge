#!/usr/bin/env node
// One-shot MCP client for the local browser bridge.
// Usage: node cli.mjs <tool-name> [arguments-json]

import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverJs = path.join(here, 'server.mjs');
const argv = process.argv.slice(2);
let name;
let args;
try {
  if (argv.length < 1 || argv.length > 2) throw new Error('Expected a tool name and optional JSON arguments.');
  name = argv[0];
  args = argv.length === 2 ? JSON.parse(argv[1]) : {};
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Arguments must be a JSON object.');
} catch (error) {
  console.error(`CLI: ${error.message}`);
  console.error('Usage: node cli.mjs <tool-name> [arguments-json]');
  process.exit(2);
}
const child = spawn(process.execPath, [serverJs], {
  stdio: ['pipe', 'pipe', 'pipe'],
  env: process.env,
});
const pending = new Map();
let nextId = 0;
let stderr = '';
let timer;
let receivedSignal = null;
let resolveClosed;
const childClosed = new Promise((resolve) => { resolveClosed = resolve; });

function rejectPending(error) {
  for (const { reject } of pending.values()) reject(error);
  pending.clear();
}

function rpcErrorFrom(message) {
  const error = message.error;
  const detail = typeof error === 'string'
    ? error
    : (error?.message ?? JSON.stringify(error ?? 'unknown error'));
  const formatted = new Error(
    error && typeof error === 'object' && error.code !== undefined
      ? `JSON-RPC error ${error.code}: ${detail}`
      : `JSON-RPC error: ${detail}`,
  );
  if (error && typeof error === 'object') {
    formatted.code = error.code;
    formatted.rpcError = error;
  }
  return formatted;
}

function assertReply(reply, method) {
  if (reply?.error) throw rpcErrorFrom(reply);
  if (!reply || typeof reply !== 'object' || !('result' in reply) || reply.result === undefined) {
    throw new Error(`Bridge reply for ${method} had neither result nor error.`);
  }
  return reply.result;
}

child.once('close', resolveClosed);
child.stderr.on('data', (chunk) => { stderr += chunk; });
child.stderr.on('error', (error) => rejectPending(error));
child.stdout.on('error', (error) => rejectPending(error));
child.stdin.on('error', (error) => rejectPending(error));
child.on('error', (error) => rejectPending(error));
child.on('close', () => rejectPending(new Error(`Bridge exited before answering.\n${stderr}`)));
readline.createInterface({ input: child.stdout }).on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch (error) {
    rejectPending(new Error(`Invalid JSON from browser bridge: ${error.message}`));
    return;
  }
  if (!message || typeof message !== 'object') {
    rejectPending(new Error('Invalid JSON-RPC message from browser bridge: expected an object.'));
    return;
  }
  const request = pending.get(message.id);
  if (!request) return;
  pending.delete(message.id);
  if (message.error) {
    request.reject(rpcErrorFrom(message));
    return;
  }
  if (!('result' in message) || message.result === undefined) {
    request.reject(new Error(`Bridge reply for id ${message.id} had neither result nor error.`));
    return;
  }
  request.resolve(message);
});

function writeStdin(data) {
  return new Promise((resolve, reject) => {
    try {
      child.stdin.write(data, (error) => {
        if (error) reject(error);
        else resolve();
      });
    } catch (error) {
      reject(error);
    }
  });
}

function rpc(method, params) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    writeStdin(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n').catch((error) => {
      if (pending.delete(id)) reject(error);
    });
  });
}

function waitForClose(ms) {
  return Promise.race([
    childClosed.then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), ms)),
  ]);
}

// End stdin, then escalate to the given signal and finally SIGKILL, always
// awaiting 'close' so the child cannot be orphaned or keep us hanging.
let shutdownPromise = null;
function terminateChild(signal = 'SIGTERM') {
  if (shutdownPromise) return shutdownPromise;
  shutdownPromise = (async () => {
    try {
      if (child.exitCode === null && child.signalCode === null) {
        try { child.stdin?.end(); } catch { /* already closed */ }
        if (await waitForClose(1000)) return;
      } else if (await waitForClose(1000)) {
        return;
      }
      try { child.kill(signal); } catch { /* already gone */ }
      if (await waitForClose(1000)) return;
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
      await waitForClose(5000);
    } catch { /* cleanup is best-effort and must never throw */ }
  })();
  return shutdownPromise;
}

function onSignal(signal) {
  if (!receivedSignal) receivedSignal = signal;
  process.exitCode = signal === 'SIGINT' ? 130 : 143;
  rejectPending(new Error(`Received ${signal}; terminating browser bridge.`));
  void terminateChild(signal);
}
const handleSigint = () => onSignal('SIGINT');
const handleSigterm = () => onSignal('SIGTERM');
process.on('SIGINT', handleSigint);
process.on('SIGTERM', handleSigterm);

timer = setTimeout(() => {
  rejectPending(new Error('Timed out waiting for the browser bridge.'));
  void terminateChild('SIGTERM');
}, 75_000);

try {
  const initializeReply = await rpc('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'hermes-browser-bridge-cli', version: '1' },
  });
  assertReply(initializeReply, 'initialize');
  await writeStdin(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const reply = await rpc('tools/call', { name, arguments: args });
  const result = assertReply(reply, 'tools/call');
  process.stdout.write(JSON.stringify(result) + '\n');
  if (result?.isError) process.exitCode = 1;
} catch (error) {
  if (!receivedSignal) process.exitCode = 1;
  const message = error?.message || String(error);
  // Parseable JSON on stdout (never "undefined"), plus the message on stderr.
  try {
    process.stdout.write(JSON.stringify({
      isError: true,
      error: message,
      content: [{ type: 'text', text: message }],
    }) + '\n');
  } catch { /* stdout unavailable; stderr below still reports the failure */ }
  console.error(message);
} finally {
  clearTimeout(timer);
  await terminateChild();
  process.removeListener('SIGINT', handleSigint);
  process.removeListener('SIGTERM', handleSigterm);
}
