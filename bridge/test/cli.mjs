import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cliJs = path.resolve(here, '..', 'cli.mjs');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'hbb-cli-test-'));
const extDir = path.join(sandbox, 'extension');
fs.mkdirSync(extDir, { recursive: true });
const pairing = {
  port: 39000 + Math.floor(Math.random() * 900),
  token: crypto.randomBytes(32).toString('hex'),
};
const pairingFile = path.join(sandbox, 'pairing.json');
fs.writeFileSync(pairingFile, JSON.stringify(pairing));
const env = {
  ...process.env,
  HERMES_BROWSER_BRIDGE_CONFIG: pairingFile,
  HERMES_BROWSER_BRIDGE_EXTENSION_DIR: extDir,
  HERMES_BROWSER_BRIDGE_OUTPUT_DIR: path.join(sandbox, 'out'),
};

const fakeServerSource = `
import readline from 'node:readline';
import fs from 'node:fs';
process.on('SIGTERM', () => {});
process.on('SIGINT', () => {});
setInterval(() => {}, 1000);
const kind = process.env.HBB_FAKE_KIND || 'ok';
const marker = process.env.HBB_FAKE_MARKER;
const rl = readline.createInterface({ input: process.stdin });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    if (kind === 'error-initialize') {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'init boom' } });
      return;
    }
    if (kind === 'exit-after-init') {
      // Exit only after the initialize reply is flushed, so the CLI
      // cannot race ahead and get a tools/call answer.
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n', () => process.exit(0));
      return;
    }
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake', version: '1' } } });
    return;
  }
  if (msg.method === 'tools/call') {
    if (marker) { try { fs.writeFileSync(marker, String(process.pid)); } catch {} }
    if (kind === 'error-tool') { send({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'tool boom' } }); return; }
    if (kind === 'garbage') { process.stdout.write('garbage-not-json\\n'); return; }
    if (kind === 'no-result') { send({ jsonrpc: '2.0', id: msg.id }); return; }
    if (kind === 'stubborn-hang') return;
    send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'fake ok' }] } });
  }
});
`;

function setupFakeDir(kind, markerPath) {
  const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hbb-fake-cli-'));
  fs.copyFileSync(cliJs, path.join(fakeDir, 'cli.mjs'));
  fs.writeFileSync(path.join(fakeDir, 'server.mjs'), fakeServerSource);
  return { fakeDir, env: { ...process.env, HBB_FAKE_KIND: kind, ...(markerPath ? { HBB_FAKE_MARKER: markerPath } : {}) } };
}

function runFakeCli(kind, args = ['wait', '{}'], timeoutMs = 10_000) {
  const { fakeDir, env } = setupFakeDir(kind);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(fakeDir, 'cli.mjs'), ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`Fake CLI timed out: ${kind}`)); }, timeoutMs);
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      fs.rmSync(fakeDir, { recursive: true, force: true });
      resolve({ code, stdout, stderr });
    });
  });
}

function runFakeWithSignal(kind, timeoutMs = 10_000) {
  if (process.platform === 'win32') return null;
  const marker = path.join(os.tmpdir(), `hbb-fake-marker-${process.pid}-${Date.now()}.txt`);
  const { fakeDir, env } = setupFakeDir(kind, marker);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(fakeDir, 'cli.mjs'), 'wait', '{}'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = ''; let signalSent = false;
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Fake CLI did not exit after SIGTERM')); }, timeoutMs);
    const poll = setInterval(() => {
      if (!signalSent && fs.existsSync(marker)) { signalSent = true; child.kill('SIGTERM'); }
    }, 50);
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', (e) => { clearTimeout(timer); clearInterval(poll); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer); clearInterval(poll);
      let serverPid = null;
      try { serverPid = Number(fs.readFileSync(marker, 'utf8')); } catch {}
      fs.rmSync(fakeDir, { recursive: true, force: true });
      fs.rmSync(marker, { force: true });
      resolve({ code, stdout, stderr, serverPid });
    });
  });
}

function assertJsonError(result, needle, label) {
  assert.notEqual(result.code, 0, `${label} must exit nonzero (code ${result.code}):\n${result.stderr}\n${result.stdout}`);
  assert.notEqual(result.stdout.trim(), 'undefined', `${label} must never emit undefined`);
  const payload = JSON.parse(result.stdout);
  assert.match(JSON.stringify(payload), new RegExp(needle), `${label} JSON output must mention ${needle}:\n${result.stdout}`);
  assert.doesNotMatch(result.stderr, /Uncaught exception|Unhandled 'error'/, `${label} must not crash uncaught:\n${result.stderr}`);
}

function runCli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliJs, ...args], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`CLI timed out: ${args.join(' ')}`));
    }, 15_000);
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

try {
  const result = await runCli(['wait', '{"seconds":0}']);
  assert.equal(result.code, 0, `CLI failed:\n${result.stderr}\n${result.stdout}`);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.isError, undefined);
  assert.equal(payload.content[0].type, 'text');
  assert.match(payload.content[0].text, /Waited 0 s/);
  console.log('PASS  CLI wait returns MCP JSON without a browser');

  const failure = await runCli(['not_a_tool', '{}']);
  assert.equal(failure.code, 1, `Tool errors must exit nonzero:\n${failure.stderr}\n${failure.stdout}`);
  const failurePayload = JSON.parse(failure.stdout);
  assert.equal(failurePayload.isError, true);
  assert.match(failurePayload.content[0].text, /Unknown tool/);
  console.log('PASS  CLI returns tool errors as JSON with a nonzero exit');

  const invalid = await runCli(['wait', 'not-json']);
  assert.equal(invalid.code, 2, `Invalid JSON must be a usage error:\n${invalid.stderr}`);
  assert.match(invalid.stderr, /Usage:/);
  console.log('PASS  CLI rejects malformed arguments with usage guidance');

  assertJsonError(await runFakeCli('error-initialize'), 'init boom', 'initialize error');
  console.log('PASS  CLI turns an initialize JSON-RPC error into JSON + nonzero exit');

  assertJsonError(await runFakeCli('error-tool'), 'tool boom', 'tools/call error');
  console.log('PASS  CLI turns a tools/call JSON-RPC error into JSON + nonzero exit');

  assertJsonError(await runFakeCli('no-result'), 'neither result nor error', 'reply without result');
  console.log('PASS  CLI rejects a reply with neither result nor error instead of printing undefined');

  assertJsonError(await runFakeCli('garbage'), 'Invalid JSON', 'malformed stdout');
  console.log('PASS  CLI rejects the pending RPC on malformed stdout instead of crashing');

  assertJsonError(await runFakeCli('exit-after-init'), '.', 'server exits after initialize');
  console.log('PASS  CLI handles a server that exits before tools/call without an uncaught stdin error');

  // The 'ok' fake keeps an interval alive and ignores stdin EOF, so
  // exiting here proves the CLI kills (does not merely end stdin on) a
  // stubborn child after a successful call.
  const okFake = await runFakeCli('ok');
  assert.equal(okFake.code, 0, `Stubborn (EOF-ignoring) server must not hang the CLI:\n${okFake.stderr}\n${okFake.stdout}`);
  assert.equal(JSON.parse(okFake.stdout).content[0].text, 'fake ok');
  console.log('PASS  CLI kills an EOF-ignoring child after a successful call');

  const signalled = await runFakeWithSignal('stubborn-hang');
  if (signalled === null) {
    console.log('SKIP  SIGTERM forwarding check on Windows (TerminateProcess cannot be intercepted)');
  } else {
    assert.notEqual(signalled.code, 0, `SIGTERM must exit nonzero:\n${signalled.stderr}`);
    JSON.parse(signalled.stdout);
    assert.notEqual(signalled.stdout.trim(), 'undefined');
    if (signalled.serverPid) {
      assert.throws(() => process.kill(signalled.serverPid, 0), undefined, 'Stubborn child must be killed after SIGTERM forwarding');
    }
    console.log('PASS  CLI forwards SIGTERM, escalates, and exits without orphaning the child');
  }
} finally {
  fs.rmSync(sandbox, { recursive: true, force: true });
}
