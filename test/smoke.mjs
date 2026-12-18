/**
 * Self-test for dsh-browser-verify: loads the plugin entry with a fake Host
 * context, validates every tool schema, and drives a real Chrome against the
 * fixture page (open / snapshot / act / screenshot / verify / diagnostics /
 * auto-started dev server / close).
 *
 * Usage: node test/smoke.mjs
 */
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import os from 'node:os';
import path from 'node:path';

// @AI-Begin M1g2h 20261020 DSH
import { apply } from '../index.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const fixturePort = 8123;
const autoServePort = 8124;
const fixtureUrl = 'http://127.0.0.1:' + fixturePort;
const autoServeUrl = 'http://127.0.0.1:' + autoServePort;
const artifactsDir = path.join(os.tmpdir(), 'dsh-browser-verify-smoke');

const failures = [];
const passes = [];
function check(name, condition, detail) {
  if (condition) {
    passes.push(name);
    console.log('  PASS ' + name);
  } else {
    failures.push(name + (detail === undefined ? '' : ' — ' + detail));
    console.log('  FAIL ' + name + (detail === undefined ? '' : ' — ' + detail));
  }
}

function pngSize(buffer) {
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

const savedImages = [];
const effects = [];
const registered = [];
const attachments = {
  async saveImage({ data, mediaType, name }) {
    const buffer = Buffer.from(data);
    const size = pngSize(buffer);
    const ref = {
      attachmentId: 'att-' + (savedImages.length + 1),
      mediaType,
      bytes: buffer.length,
      width: size.width,
      height: size.height,
      name,
    };
    savedImages.push(ref);
    return ref;
  },
};
const ctx = {
  get: (name) => (name === 'attachments' ? attachments : undefined),
  effect: (fn) => {
    const disposer = fn();
    effects.push(disposer);
    return () => {};
  },
  tools: {
    register: (definition) => {
      registered.push(definition);
      return () => {};
    },
  },
};

apply(ctx, { headless: true, artifactsDir, idleTimeoutMs: 600000 });
const byName = new Map(registered.map((definition) => [definition.name, definition]));
const exec = { signal: new AbortController().signal, agent: { probe: 'smoke' } };
// @AI-End M1g2h 20261020 DSH

// @AI-Begin M2i3j 20261020 DSH
function tool(name) {
  const definition = byName.get(name);
  if (definition === undefined) throw new Error('tool not registered: ' + name);
  return definition;
}

// @AI-End M2i3j 20261020 DSH

// @AI-Begin M2n5p 20261020 DSH
async function validateDisplayMeta() {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const exportsMap = manifest.exports ?? {};
  check('manifest exports locale pattern', exportsMap['./locale/*.json'] === './locale/*.json', JSON.stringify(exportsMap));
  check('manifest exports icon', exportsMap['./icon'] === './icon.svg', String(exportsMap['./icon']));
  for (const language of ['zh', 'en']) {
    const file = new URL('../locale/' + language + '.json', import.meta.url);
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    check('locale ' + language + ' meta.title', typeof parsed.meta?.title === 'string' && parsed.meta.title.length > 0, String(parsed.meta?.title));
    check('locale ' + language + ' meta.description', typeof parsed.meta?.description === 'string' && parsed.meta.description.length > 8, String(parsed.meta?.description));
  }
  const icon = await readFile(new URL('../icon.svg', import.meta.url), 'utf8');
  check('icon is svg', icon.startsWith('<svg') && icon.includes('viewBox'), icon.slice(0, 20));
}

async function validateSchemas() {
  console.log('== schema 校验');
  const validatorUrl = pathToFileURL('C:/Users/xinhu/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-tools/lib/types/json-schema.js').href;
  let assertSupported;
  try {
    const module = await import(validatorUrl);
    assertSupported = module.assertSupportedJsonSchema;
  } catch (error) {
    console.log('  SKIP 无法加载 dsh-tools 校验器: ' + (error instanceof Error ? error.message : String(error)));
    return;
  }
  for (const definition of registered) {
    try {
      assertSupported(definition.parameters);
      assertSupported(definition.output.schema);
      check('schema ' + definition.name, true);
    } catch (error) {
      check('schema ' + definition.name, false, error instanceof Error ? error.message : String(error));
    }
  }
}

function childServer(port) {
  const child = spawn(process.execPath, [path.join(root, 'test/fixture/server.mjs'), String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
  return child;
}

async function waitForServer(port, budgetMs) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < budgetMs) {
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/', { signal: AbortSignal.timeout(1500) });
      await response.text();
      return true;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  return false;
}

// @AI-End M2n5p 20261020 DSH

// @AI-Begin M3k4l 20261020 DSH
async function main() {
  const server = childServer(fixturePort);
  try {
    check('fixture server up', await waitForServer(fixturePort, 15000));
    await validateSchemas();
  await validateDisplayMeta();

    console.log('== browser_open');
    const opened = await tool('browser_open').execute({ url: fixtureUrl }, exec);
    check('open ok', opened.ok === true && opened.url.startsWith(fixtureUrl) && opened.status === 200, JSON.stringify(opened));
    check('open title', opened.title.includes('DSH 验证示例'), opened.title);

    console.log('== browser_snapshot');
    const snapshot = await tool('browser_snapshot').execute({ mode: 'interactive' }, exec);
    check('interactive snapshot finds add button', snapshot.text.includes('添加'), snapshot.text.slice(0, 300));
    check('interactive snapshot has selectors', snapshot.text.includes('#add') || snapshot.text.includes('data-testid'), snapshot.text.slice(0, 300));
    const aria = await tool('browser_snapshot').execute({ mode: 'aria' }, exec);
    check('aria snapshot mentions heading', aria.text.toLowerCase().includes('heading') || aria.text.includes('待办清单'), aria.text.slice(0, 200));

    console.log('== browser_act');
    const acted = await tool('browser_act').execute({
      steps: [
        { action: 'fill', selector: '#new-todo', value: '写一个浏览器验证插件' },
        { action: 'click', selector: '#add' },
        { action: 'assert', expect: { text: '写一个浏览器验证插件' } },
      ],
      screenshotAfter: true,
    }, exec);
    check('act ok', acted.ok === true, JSON.stringify(acted.results));
    check('act steps count', acted.results.length === 3, String(acted.results.length));
    check('act screenshot saved', typeof acted.screenshot?.path === 'string' && acted.screenshot.path.endsWith('.png'));
    check('act screenshot attached', typeof acted.screenshot?.image?.attachmentId === 'string');
    const actBlocks = tool('browser_act').output.render({}, acted);
    check('act render has image block', actBlocks.some((block) => block.type === 'image'), JSON.stringify(actBlocks.map((b) => b.type)));
    check('act text check reports found', acted.results.every((row) => row.ok === true));

    console.log('== diagnostics after page error');
    const before = await tool('browser_diagnostics').execute({}, exec);
    const mark = before.diagnostics.seq;
    await tool('browser_act').execute({ steps: [{ action: 'click', selector: '#boom' }] }, exec);
    const after = await tool('browser_diagnostics').execute({ sinceSeq: mark }, exec);
    check('page error captured', after.diagnostics.counts.pageErrors >= 1, JSON.stringify(after.diagnostics.counts));
    check('console error captured', after.diagnostics.counts.consoleErrors >= 1, JSON.stringify(after.diagnostics.counts));

    console.log('== browser_verify (passing)');
    const verified = await tool('browser_verify').execute({
      url: fixtureUrl,
      steps: [
        { action: 'fill', selector: '#new-todo', value: '验证通过' },
        { action: 'click', selector: '#add' },
      ],
      expect: { title: 'DSH 验证示例', text: '验证通过', noPageErrors: true, noFailedRequests: true },
    }, exec);
    check('verify ok', verified.ok === true, JSON.stringify(verified.verdict));
    check('verify wrote report', typeof verified.reportPath === 'string' && (await readFile(verified.reportPath, 'utf8')).includes('# 浏览器验证报告'), verified.reportPath);
    check('verify captured screenshots', verified.screenshots.length >= 1 && verified.screenshots[0].kind === 'viewport', String(verified.screenshots.length));
    check('verify report mentions screenshots', (await readFile(verified.reportPath, 'utf8')).includes('viewport.png'));
    const verifyBlocks = tool('browser_verify').output.render({}, verified);
    check('verify render image count matches', verifyBlocks.filter((block) => block.type === 'image').length === verified.screenshots.length, String(verifyBlocks.length));

    console.log('== browser_verify (failing expectation)');
    const failedVerify = await tool('browser_verify').execute({
      url: fixtureUrl,
      expect: { text: '这个文字一定不存在' },
      screenshots: false,
    }, exec);
    check('verify fails on missing text', failedVerify.ok === false && failedVerify.verdict.failures.length > 0, JSON.stringify(failedVerify.verdict));

    console.log('== browser_close');
    const closed = await tool('browser_close').execute({}, exec);
    check('close ok', closed.closed === true && closed.sessionClosed === true, JSON.stringify(closed));

    console.log('== browser_verify with auto-started dev server');
    const autoVerified = await tool('browser_verify').execute({
      url: autoServeUrl,
      expect: { title: 'DSH 验证示例', selector: '#add', noPageErrors: true, noFailedRequests: true },
      server: { command: 'node test/fixture/server.mjs ' + autoServePort, cwd: root, readyTimeoutMs: 20000 },
    }, exec);
    console.log('  server: ' + JSON.stringify(autoVerified.server));
    check('auto serve verify ok', autoVerified.ok === true, JSON.stringify(autoVerified.verdict));
    check('auto serve started server', autoVerified.server?.started === true || autoVerified.server?.reused === true);
    const closed2 = await tool('browser_close').execute({}, exec);
    check('auto serve stopped', closed2.serverStopped === true, JSON.stringify(closed2));
    await new Promise((resolve) => setTimeout(resolve, 800));
    const stillUp = await waitForServer(autoServePort, 1200);
    check('auto serve port closed', stillUp === false);

    console.log('== plugin dispose cleanup');
    const disposedRun = await tool('browser_verify').execute({
      url: 'http://127.0.0.1:8125',
      server: { command: 'node test/fixture/server.mjs 8125', cwd: root, readyTimeoutMs: 20000 },
      screenshots: false,
    }, exec);
    check('dispose run ok', disposedRun.ok === true, JSON.stringify(disposedRun.verdict));
    for (const disposer of effects) {
      if (typeof disposer === 'function') await disposer();
    }
    await new Promise((resolve) => setTimeout(resolve, 800));
    const disposedPortUp = await waitForServer(8125, 1500);
    check('dispose stops dev server', disposedPortUp === false);
  } finally {
    server.kill();
    for (const disposer of effects) {
      if (typeof disposer === 'function') await disposer();
    }
  }
}

await main();
console.log('\n结果：' + passes.length + ' 通过，' + failures.length + ' 失败');
if (failures.length > 0) {
  for (const failure of failures) console.log(' - ' + failure);
  process.exitCode = 1;
}
// @AI-End M3k4l 20261020 DSH
