'use strict';
// Runs the userscript in headless Edge/Chrome against a fake Torn API.
// Usage: node tests/run-tests.cjs [path-to-userscript]
// Set BROWSER to the browser's path if it is not found automatically.
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const scriptPath = process.argv[2] || path.join(__dirname, '..', 'HKs-Merc-C-Que.user.js');
const source = fs.readFileSync(scriptPath, 'utf8').replace(/\r\n/g, '\n');
const START = '  startScheduler();\n';
if (source.split(START).length !== 2) throw new Error('Could not find where to attach the tests.');
// Polls are triggered by the tests instead of the timer, and internals are exposed.
const hooked = source.replace(START, () => `  window.T = {
    get state() { return state; }, set state(value) { state = value; },
    get history() { return history; }, set history(value) { history = value; },
    migrateState, pollAttacks, pollChain, maintainApiLeadership, renderApp, undo, resetSession,
    recordAllPendingHits, remainingChainSeconds, nextHitNumber, launcherStateClasses,
    testApiConnection, schedulerTick, saveNow, buildMessage
  };\n`);

const mock = `
  window.confirm = () => true;
  window.A = { attacks: [], chain: null, errors: {}, calls: 0, key: 'test-key' };
  window.GM_getValue = () => A.key;
  window.GM_setValue = (name, value) => { A.key = value; };
  window.GM_deleteValue = () => { A.key = ''; };
  window.GM_xmlhttpRequest = options => {
    A.calls += 1;
    const name = ['attacks', 'chain', 'timestamp'].find(part => options.url.includes('/faction/' + part));
    const error = A.errors[name] || (options.headers.Authorization.includes('typo') && { code: 2, error: 'Incorrect key' });
    const data = error ? { error } : { attacks: { attacks: A.attacks }, chain: { chain: A.chain },
      timestamp: { timestamp: Math.floor(Date.now() / 1000) } }[name];
    setTimeout(() => options.onload({ status: 200, responseText: JSON.stringify(data) }), 1);
  };`;
const escapeScript = text => text.replace(/<\/script/gi, '<\\/script');
const page = extra => `<!doctype html><meta charset="utf-8"><body><script>${mock}</script>` +
  `<script>${escapeScript(hooked)}</script>${extra}`;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mcq-test-'));
let browser;
let finished = false;
function finish(code) {
  if (finished) return;
  finished = true;
  server.close();
  process.exitCode = code;
  const cleanUp = () => {
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
    process.exit();
  };
  if (!browser || browser.exitCode != null) return cleanUp();
  browser.once('exit', cleanUp);
  browser.kill();
  setTimeout(cleanUp, 5000);
}

const server = http.createServer((request, response) => {
  if (request.method === 'POST') {
    let body = '';
    request.on('data', chunk => { body += chunk; }).on('end', () => {
      response.end();
      const results = JSON.parse(body);
      const failed = results.filter(result => result.error);
      for (const { name, error } of results) console.log(`${error ? 'FAIL' : 'ok  '} ${name}${error ? `\n       ${error}` : ''}`);
      console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
      finish(failed.length || !results.length ? 1 : 0);
    });
    return;
  }
  response.setHeader('Content-Type', request.url === '/cases.js' ? 'text/javascript' : 'text/html; charset=utf-8');
  if (request.url === '/cases.js') return response.end(fs.readFileSync(path.join(__dirname, 'cases.js')));
  response.end(page(request.url === '/' ? '<script src="/cases.js"></script>' : ''));
});

const candidates = [process.env.BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium'];
server.listen(0, '127.0.0.1', () => {
  const executable = candidates.find(file => file && fs.existsSync(file));
  if (!executable) { console.error('No browser found. Set BROWSER to its path.'); return finish(1); }
  browser = spawn(executable, ['--headless', '--disable-gpu', '--no-first-run', '--window-size=1200,1000',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' });
});
setTimeout(() => { if (!finished) { console.error('Timed out.'); finish(1); } }, 45000).unref();
