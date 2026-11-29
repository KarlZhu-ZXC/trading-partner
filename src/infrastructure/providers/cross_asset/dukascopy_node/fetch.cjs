'use strict';

// One bounded public-data request. Never emit SDK errors, headers or tokens.
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

// Playwright starts Chrome in its own process group. Killing only the Node
// group would orphan it on cancellation, so retain child ownership explicitly.
const children = new Map();
const spawn = childProcess.spawn;
childProcess.spawn = function (...args) {
  const child = spawn.apply(this, args);
  if (child.pid) {
    children.set(child.pid, Boolean(args[2] && args[2].detached));
    child.once('exit', () => children.delete(child.pid));
  }
  return child;
};
function cleanup() {
  for (const [pid, detached] of children) {
    try { process.kill(detached ? -pid : pid, 'SIGKILL'); } catch (_) { /* already exited */ }
  }
}
process.on('exit', cleanup);
process.on('SIGTERM', () => { cleanup(); process.exit(143); });

async function main() {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const url = new URL(input.url);
  if (url.origin !== 'https://jetta.dukascopy.com' || url.username || url.password ||
      url.hash || !/^\/v1\/(?:candles\/(?:minute|hour|day)\/(?:XAU-USD|XAG-USD|COPPER\.CMD-USD|LIGHT\.CMD-USD)\/(?:BID|ASK)(?:\/\d{4}(?:\/\d{1,2}){0,2})?|instruments\/(?:XAU-USD|XAG-USD|COPPER\.CMD-USD|LIGHT\.CMD-USD))$/.test(url.pathname) ||
      [...url.searchParams.keys()].some(key => key !== 'from') ||
      (url.searchParams.has('from') && !/^\d{1,16}$/.test(url.searchParams.get('from')))) {
    throw new Error('invalid_request');
  }
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('node_version');
  const directory = process.argv[2];
  const version = require(path.join(directory, 'node_modules/dukascopy-node/package.json')).version;
  if (version !== '1.51.1') throw new Error('package_version');
  const { BufferFetcher } = require(path.join(directory, 'node_modules/dukascopy-node'));
  let tokenUsed = false;
  const fetcher = new BufferFetcher({
    batchSize: 1, requestIntervalMs: 2000, rateLimitRetryCount: 0,
    retryCount: 0, failAfterRetryCount: true, wafMode: 'auto',
    wafTimeoutMs: 60000, wafTokenCachePath: input.tokenCachePath,
    chromePath: input.chromePath || undefined,
    onItemFetch: (_url, _buffer, _cache, used) => { tokenUsed = Boolean(used); }
  });
  // Reference metadata is not a candle and must not go through the SDK's candle decoder.
  if (url.pathname.startsWith('/v1/instruments/')) throw new Error('metadata_request');
  const rows = await fetcher.fetch([url.href]);
  if (rows.length !== 1 || rows[0].buffer.length > input.maxBytes) throw new Error('output_limit');
  const data = JSON.parse(rows[0].buffer.toString('utf8'));
  process.stdout.write(JSON.stringify({ ok: true, data, tokenUsed }));
}

main().catch(error => {
  const name = error && error.constructor && error.constructor.name;
  const message = String(error && error.message || '');
  const known = ['invalid_request', 'node_version', 'package_version', 'output_limit', 'metadata_request'];
  let kind = known.includes(message) ? message : 'request_failed';
  if (name === 'WafTokenError') kind = 'waf_token_failed';
  if (name === 'WafChallengeError') kind = 'waf_challenge';
  if (name === 'RateLimitError') kind = 'rate_limit';
  const status = message.match(/(?:HTTP|status)\s+(\d{3})/i);
  process.stdout.write(JSON.stringify({ ok: false, error: kind, status: status ? Number(status[1]) : null }));
  process.exitCode = 1;
});
