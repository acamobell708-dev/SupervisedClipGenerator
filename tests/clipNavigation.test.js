import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { build } from 'esbuild';
import { clipVideoFromHash, clipWorkspaceHash } from '../src/client/clipNavigation.js';
import { createApp } from '../src/app.js';
import { demoFixture } from '../src/services/demoFixture.js';

const bundle = await build({stdin: {contents: `
  import React from 'react';
  import {renderToStaticMarkup} from 'react-dom/server';
  import {ClipWorkspace} from './src/client/App.jsx';
  export const renderWorkspace = props => renderToStaticMarkup(<ClipWorkspace {...props}/>);
`, resolveDir: process.cwd(), loader: 'jsx'}, bundle: true, packages: 'external', platform: 'node', format: 'cjs', jsx: 'automatic', write: false, logLevel: 'silent'});
const compiled = {exports: {}};
new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const {renderWorkspace} = compiled.exports;

test('clip navigation creates internal routes and derives only canonical YouTube URLs', () => {
  assert.equal(clipWorkspaceHash('M7lc1UVf-VE'), '#/clips/M7lc1UVf-VE');
  assert.deepEqual(clipVideoFromHash('#/clips/M7lc1UVf-VE'), {id: 'M7lc1UVf-VE', url: 'https://www.youtube.com/watch?v=M7lc1UVf-VE'});
  for (const hash of ['#/', '#/categories/gaming', '#/clips/invalid', '#/clips/M7lc1UVf-VE/extra', '#/clips/https://evil.example']) {
    assert.equal(clipVideoFromHash(hash), null);
  }
  assert.throws(() => clipWorkspaceHash('https://evil.example'));
});

test('selected-video workspace hides the URL form and home discovery; manual entry remains available on home', () => {
  const selected = renderWorkspace({initialVideo: clipVideoFromHash('#/clips/M7lc1UVf-VE')});
  assert.match(selected, /Clip workspace/);
  assert.match(selected, /Back to discovery/);
  assert.doesNotMatch(selected, /YouTube video URL|type="url"|Browse categories|Try offline demo/);
  const home = renderWorkspace({});
  assert.match(home, /YouTube video URL/);
  assert.match(home, /Browse categories/);
});

test('selected video route supplies the URL to the existing analysis endpoint and returns editable clips', async t => {
  const input = clipVideoFromHash(clipWorkspaceHash('M7lc1UVf-VE'));
  const calls = [];
  const app = createApp({config: {}, service: {analyse: async (url, options) => {
    calls.push({url, smartEnding: options.smartEnding});
    return demoFixture();
  }}});
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {server.close(resolve); server.closeAllConnections();}));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/analyse`, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({url: input.url, smartEnding: true}),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [{url: input.url, smartEnding: true}]);
  const data = await response.json();
  assert.ok(data.clips.length);
  assert.ok(data.video);
});
