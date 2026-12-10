import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const background = readFileSync(process.argv[2] ?? 'dist/background.js', 'utf8');
const block = /let activeLocalPair = null;\n[\s\S]*?(?=function setUpPortToPopup)/.exec(background)?.[0];
assert.ok(block, 'local pairing code present in the compiled background');
const url = 'chrome-extension://test/page_popup.html';
const response = { status: 'ok', code: '048123' };
function fixture(sender = {id:'test', url}) {
  const replies = [], requests = [], submits = [];
  const port = { sender, postMessage: (msg) => replies.push(msg) };
  const runtime = {id:'test', getURL: () => url, sendNativeMessage: (host, body, done) => requests.push({host,body,done})};
  const sandbox = vm.createContext({chrome: {runtime}, g_portToPopup:port, g_theState:'ready', thePAKE:{}, ContextState:{MSG1Set:'ready'}, PINSet:(code)=>submits.push(code)});
  vm.runInContext(block, sandbox);
  return {sandbox, runtime, port, replies, requests, submits, run: () => sandbox.requestLocalPair(port)};
}
{
  const f = fixture({id:'test', url:'https://github.com/login', tab:{id:5}});
  f.run(); assert.equal(f.requests.length, 0);
}
{
  const f = fixture({id:'test', url, tab:{id:5}});
  f.run(); assert.equal(f.requests.length, 0);
}
{
  const f = fixture(); f.sandbox.g_theState = 'challenge'; f.run();
  assert.equal(f.replies.at(-1).status, 'notReady'); assert.equal(f.requests.length, 0);
}
{
  const f = fixture(); f.run(); f.run(); assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].host, 'com.icloud_passwords_plus.pairing');
  assert.equal(f.requests[0].body.action, 'readPairingCode');
  f.requests[0].done(response); assert.deepEqual(f.submits, [response.code]);
  assert.equal(f.replies.at(-1).status, 'submitting');
  assert.ok(f.replies.every(r => !Object.hasOwn(r, 'code')));
}
{
  const f = fixture(); f.run(); f.sandbox.thePAKE = {}; f.requests[0].done(response); assert.deepEqual(f.submits, []);
}
{
  const f = fixture(); f.run(); f.sandbox.g_portToPopup = null;
  f.requests[0].done(response); assert.deepEqual(f.submits, []); assert.deepEqual(f.replies, []);
}
{
  const f = fixture(); f.run(); f.requests[0].done({status:'ok',code:'letters'});
  assert.deepEqual(f.submits, []); assert.equal(f.replies.at(-1).status, 'noUniqueCode');
}
{
  const f = fixture(); f.run(); f.requests[0].done({status:'permissionRequired'});
  assert.deepEqual(f.submits, []); assert.equal(f.replies.at(-1).status, 'permissionRequired');
}
console.log('Local pairing: 8 simulated cases passed; no real code or vault used.');
