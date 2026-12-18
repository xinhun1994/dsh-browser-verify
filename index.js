/**
 * Host half of the dsh-browser-verify bundle.
 *
 * The plugin gives the model a visible Chrome it can drive after writing web
 * code: open a page, read its accessibility tree, click and type, screenshot,
 * and collect console / page / network problems. browser_verify runs the whole
 * loop in one call (optional dev server, steps, expectations, diagnostics,
 * screenshots, Markdown report) so a change can be verified end to end.
 *
 * Every tool is a plain JSON-Schema ToolDefinition: this bundle imports only
 * playwright-core from its own node_modules, never @deepseek-ai/*.
 */

import os from 'node:os';
import path from 'node:path';
import { BrowserSession, resolveChromePath } from './lib/browser.js';
import { DevServer, probeUrl } from './lib/dev-server.js';
import { buildReport, writeReport } from './lib/report.js';

// @AI-Begin N1p8r 20261020 DSH
/** Resource name shown in logs when this bundle fails to activate. */
export const name = 'browser-verify';

/** The tool registry must exist before tools can be registered. */
export const inject = ['tools'];

/** Resolved option defaults; every key is overridable in cordis.patch.yml. */
const DEFAULTS = {
  chromePath: '',
  headless: false,
  viewportWidth: 1440,
  viewportHeight: 900,
  timeoutMs: 20000,
  launchTimeoutMs: 30000,
  userDataDir: '',
  artifactsDir: '',
  idleTimeoutMs: 600000,
  keepBrowserOpen: true,
  args: [],
  failOnConsoleError: false,
  failOnHttpError: false,
};

/** Fallback artifact folder under the OS temp directory. */
const DEFAULT_ARTIFACTS = path.join(os.tmpdir(), 'dsh-browser-verify');
// @AI-End N1p8r 20261020 DSH

// @AI-Begin P3t6u 20261020 DSH
/**
 * Read one trimmed string option.
 * @param value - raw config value.
 * @param fallback - value used for non-strings.
 * @returns the trimmed string.
 */
function stringOption(value, fallback) {
  return typeof value === 'string' ? value.trim() : fallback;
}

/**
 * Read one boolean option.
 * @param value - raw config value.
 * @param fallback - value used for non-booleans.
 * @returns the boolean.
 */
function booleanOption(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * Read one bounded integer option.
 * @param value - raw config value.
 * @param min - inclusive lower bound.
 * @param max - inclusive upper bound.
 * @param fallback - value used for non-numbers.
 * @returns the bounded integer.
 */
function integerOption(value, min, max, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/**
 * Normalize one raw row config into resolved options.
 * @param config - raw row config from the Loader.
 * @returns the resolved options.
 */
function normalizeConfig(config) {
  const source = typeof config === 'object' && config !== null ? config : {};
  const artifactsDir = stringOption(source.artifactsDir, '');
  return {
    chromePath: stringOption(source.chromePath, DEFAULTS.chromePath),
    headless: booleanOption(source.headless, DEFAULTS.headless),
    viewportWidth: integerOption(source.viewportWidth, 320, 4096, DEFAULTS.viewportWidth),
    viewportHeight: integerOption(source.viewportHeight, 320, 4096, DEFAULTS.viewportHeight),
    timeoutMs: integerOption(source.timeoutMs, 1000, 180000, DEFAULTS.timeoutMs),
    launchTimeoutMs: integerOption(source.launchTimeoutMs, 5000, 120000, DEFAULTS.launchTimeoutMs),
    userDataDir: stringOption(source.userDataDir, ''),
    artifactsDir: artifactsDir === '' ? DEFAULT_ARTIFACTS : path.resolve(artifactsDir),
    idleTimeoutMs: integerOption(source.idleTimeoutMs, 60000, 86400000, DEFAULTS.idleTimeoutMs),
    keepBrowserOpen: booleanOption(source.keepBrowserOpen, DEFAULTS.keepBrowserOpen),
    args: Array.isArray(source.args) ? source.args.filter((entry) => typeof entry === 'string') : DEFAULTS.args,
    failOnConsoleError: booleanOption(source.failOnConsoleError, DEFAULTS.failOnConsoleError),
    failOnHttpError: booleanOption(source.failOnHttpError, DEFAULTS.failOnHttpError),
  };
}
// @AI-End P3t6u 20261020 DSH

// @AI-Begin Q5v9w 20261020 DSH
/**
 * Plugin-owned runtime state: per-agent browser sessions, dev servers, and the
 * live-session registry used for shutdown.
 * @param config - resolved options.
 * @returns the state object.
 */
function createState(config) {
  return {
    config,
    entries: new WeakMap(),
    entriesSet: new Set(),
    live: new Set(),
    fallbackKey: { role: 'browser-verify-fallback' },
  };
}

/**
 * One agent's slots: a browser session, an optional dev server, and activity.
 * @param state - plugin state.
 * @param agent - calling agent when the runtime supplied one.
 * @returns the agent's entry, created on demand.
 */
function entryFor(state, agent) {
  const key = agent !== undefined && agent !== null && typeof agent === 'object' ? agent : state.fallbackKey;
  let entry = state.entries.get(key);
  if (entry === undefined) {
    entry = { session: null, server: null, serverSpec: null, lastUsedAt: Date.now() };
    state.entries.set(key, entry);
    state.entriesSet.add(entry);
  }
  return entry;
}

/**
 * Stop one session and forget it.
 * @param state - plugin state.
 * @param entry - agent entry.
 * @returns whether a live browser was closed.
 */
async function releaseSession(state, entry) {
  const session = entry.session;
  entry.session = null;
  if (session === null) return false;
  state.live.delete(session);
  await session.close();
  return true;
}

/**
 * Stop one dev server and forget it.
 * @param entry - agent entry.
 * @returns whether a server was stopped.
 */
async function releaseServer(entry) {
  const server = entry.server;
  entry.server = null;
  entry.serverSpec = null;
  if (server === null) return false;
  return server.stop();
}

/**
 * Close every browser and dev server owned by the plugin.
 * @param state - plugin state.
 */
async function shutdown(state) {
  const sessions = [...state.live];
  const entries = [...state.entriesSet];
  state.live.clear();
  await Promise.allSettled([
    ...sessions.map((session) => session.close()),
    ...entries.map((entry) => releaseServer(entry)),
  ]);
}
// @AI-End Q5v9w 20261020 DSH

// @AI-Begin R7x2y 20261020 DSH
/**
 * Save one PNG as a durable attachment so the model can see it inline.
 * @param ctx - Host context carrying the attachments service.
 * @param buffer - PNG bytes.
 * @param name - display name for the attachment.
 * @returns the attachment metadata, or null when attachments are unavailable.
 */
async function saveImageRef(ctx, buffer, name) {
  const attachments = ctx.get('attachments');
  if (attachments === undefined || attachments === null || typeof attachments.saveImage !== 'function') return null;
  const ref = await attachments.saveImage({
    data: new Uint8Array(buffer),
    mediaType: 'image/png',
    name,
  });
  const meta = {
    attachmentId: ref.attachmentId,
    mediaType: ref.mediaType,
    bytes: ref.bytes,
    width: ref.width,
    height: ref.height,
  };
  if (typeof ref.name === 'string' && ref.name !== '') meta.name = ref.name;
  if (ref.originalDimensions !== undefined && ref.originalDimensions !== null) meta.originalDimensions = ref.originalDimensions;
  return meta;
}

/**
 * Build model-facing content from a text body plus optional screenshots.
 * @param text - text summary.
 * @param images - screenshot rows carrying image metadata.
 * @returns content blocks, image blocks appended after the text.
 */
function renderWithImages(text, images) {
  const blocks = [{ type: 'text', text }];
  for (const image of images) {
    if (image === null || image === undefined) continue;
    if (image.image === undefined || image.image === null) continue;
    blocks.push({ type: 'image', attachment: image.image });
  }
  return blocks;
}

/**
 * Format one timestamp as yyyyMMdd-HHmmss for artifact names.
 * @param timeMs - epoch milliseconds.
 * @returns the compact timestamp.
 */
function stamp(timeMs) {
  const value = new Date(timeMs);
  const pad = (input) => String(input).padStart(2, '0');
  return String(value.getFullYear()) + pad(value.getMonth() + 1) + pad(value.getDate())
    + '-' + pad(value.getHours()) + pad(value.getMinutes()) + pad(value.getSeconds());
}
// @AI-End R7x2y 20261020 DSH
// @AI-Begin S2m7n 20261020 DSH
/**
 * Launch (or reuse) the agent's browser session, relaunching when the requested
 * visibility or viewport changed.
 * @param state - plugin state.
 * @param entry - agent entry.
 * @param options - per-call overrides (headless, width, height, chromePath).
 * @returns the session plus relaunch metadata.
 */
async function ensureSession(state, entry, options) {
  const config = state.config;
  const overrides = typeof options === 'object' && options !== null ? options : {};
  const headless = booleanOption(overrides.headless, config.headless);
  const viewportWidth = integerOption(overrides.width, 320, 4096, config.viewportWidth);
  const viewportHeight = integerOption(overrides.height, 320, 4096, config.viewportHeight);
  const existing = entry.session;
  if (existing !== null) {
    const usable = !existing.isClosed();
    if (usable && existing.headless === headless
      && existing.viewport.width === viewportWidth
      && existing.viewport.height === viewportHeight) {
      existing.touch();
      entry.lastUsedAt = Date.now();
      return { session: existing, relaunched: false, executablePath: existing.executablePath, headless, viewport: existing.viewport };
    }
    await releaseSession(state, entry);
  }
  const resolved = resolveChromePath(stringOption(overrides.chromePath, config.chromePath));
  const session = await BrowserSession.open({
    executablePath: resolved.executablePath,
    headless,
    viewportWidth,
    viewportHeight,
    userDataDir: config.userDataDir,
    timeoutMs: config.timeoutMs,
    launchTimeoutMs: config.launchTimeoutMs,
    args: config.args,
  });
  entry.session = session;
  entry.lastUsedAt = Date.now();
  state.live.add(session);
  return {
    session,
    relaunched: existing !== null,
    executablePath: resolved.executablePath,
    chromeSource: resolved.source,
    headless,
    viewport: session.viewport,
  };
}

/**
 * Start the optional project dev server and wait until the target URL answers.
 * @param entry - agent entry.
 * @param spec - server spec from the tool call.
 * @param url - URL verification will open.
 * @returns server status for the tool result.
 */
async function ensureServer(entry, spec, url) {
  const command = stringOption(spec?.command, '');
  if (command === '') return null;
  const cwd = stringOption(spec?.cwd, process.cwd());
  const readyTimeoutMs = integerOption(spec?.readyTimeoutMs, 5000, 600000, 60000);
  if (entry.server !== null && entry.serverSpec !== null
    && entry.serverSpec.command === command && entry.serverSpec.cwd === cwd) {
    if (await probeUrl(url, 2500)) {
      entry.lastUsedAt = Date.now();
      return { started: false, reused: true, ready: true, command, cwd };
    }
    const again = await entry.server.waitForReady();
    return {
      started: false,
      reused: true,
      ready: again.ready,
      command,
      cwd,
      reason: again.reason ?? '',
      exitCode: again.exitCode ?? null,
      logTail: again.logTail ?? '',
    };
  }
  await releaseServer(entry);
  const server = new DevServer({ command, cwd, url, readyTimeoutMs });
  server.start();
  entry.server = server;
  entry.serverSpec = { command, cwd };
  const ready = await server.waitForReady();
  entry.lastUsedAt = Date.now();
  return {
    started: true,
    reused: false,
    ready: ready.ready,
    command,
    cwd,
    reason: ready.reason ?? '',
    exitCode: ready.exitCode ?? null,
    elapsedMs: ready.elapsedMs ?? 0,
    logTail: ready.logTail ?? '',
  };
}
// @AI-End S2m7n 20261020 DSH

// @AI-Begin T4q8v 20261020 DSH
/** Locator fields shared by every step that targets an element. */
const LOCATOR_PROPERTIES = {
  selector: { type: 'string', description: 'CSS/Playwright 选择器，例如 "#submit"、"button.primary"、"text=登录"' },
  role: { type: 'string', description: 'ARIA 角色，例如 button、link、textbox、checkbox' },
  name: { type: 'string', description: '配合 role 的可访问名称（按钮/链接文字等）' },
  label: { type: 'string', description: '表单控件的 label 文字' },
  placeholder: { type: 'string', description: '输入框 placeholder 文字' },
  text: { type: 'string', description: '元素可见文字' },
  testId: { type: 'string', description: 'data-testid 属性值' },
  exact: { type: 'boolean', description: '文字/名称是否完全匹配，默认 false（子串匹配）' },
};

/** Expectation fields understood by browser_verify and assert steps. */
const EXPECT_PROPERTIES = {
  title: { type: 'string', description: '页面标题应包含的文字' },
  urlContains: { type: 'string', description: '当前 URL 应包含的片段' },
  text: {
    oneOf: [
      { type: 'string' },
      { type: 'array', items: { type: 'string' } },
    ],
    description: '页面可见文字应包含的内容（可传数组，全部满足）',
  },
  selector: { type: 'string', description: '应可见的元素选择器' },
  selectorCount: { type: 'string', description: '匹配数量应大于 0 的选择器' },
  value: { type: 'string', description: '输入框应有的值（需配合 valueSelector）' },
  valueSelector: { type: 'string', description: '读取 value 的输入框选择器' },
  noConsoleErrors: { type: 'boolean', description: '存在 console.error 时判定失败，默认 false（只告警）' },
  noPageErrors: { type: 'boolean', description: '存在页面未捕获异常时判定失败，默认 true' },
  noFailedRequests: { type: 'boolean', description: '存在失败请求时判定失败，默认 true' },
  noHttpErrors: { type: 'boolean', description: '存在 HTTP 4xx/5xx 时判定失败，默认 false（只告警）' },
};

/** One interaction step accepted by browser_act and browser_verify. */
const STEP_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      enum: ['goto', 'click', 'dblclick', 'fill', 'type', 'press', 'hover', 'scroll', 'select', 'check', 'uncheck', 'wait', 'eval', 'assert'],
      description: 'step 动作；goto=跳转，wait=等待条件，eval=页面内求值，assert=断言',
    },
    description: { type: 'string', description: '这一步在做什么（写进报告）' },
    ...LOCATOR_PROPERTIES,
    url: { type: 'string', description: 'goto 目标 URL，或 wait 要等待的 URL 片段' },
    key: { type: 'string', description: 'press 的按键，例如 Enter、Escape、Control+A' },
    value: { type: 'string', description: 'fill/type/select 的值' },
    expression: { type: 'string', description: 'eval 的 JavaScript 表达式' },
    button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'click 的鼠标键，默认 left' },
    submit: { type: 'boolean', description: 'fill 后是否按 Enter 提交' },
    force: { type: 'boolean', description: 'click 是否跳过可操作性检查' },
    deltaX: { type: 'number', description: 'scroll 的水平像素' },
    deltaY: { type: 'number', description: 'scroll 的垂直像素，默认 600' },
    toTop: { type: 'boolean', description: 'scroll 到页面顶部' },
    toBottom: { type: 'boolean', description: 'scroll 到页面底部' },
    waitUntil: { type: 'string', enum: ['load', 'domcontentloaded', 'networkidle', 'commit'], description: 'goto 的等待策略' },
    state: { type: 'string', enum: ['visible', 'hidden'], description: 'wait 选择器时等待的状态' },
    networkIdle: { type: 'boolean', description: 'wait 到网络空闲' },
    load: { type: 'boolean', description: 'wait 到 load 事件' },
    expect: { type: 'object', additionalProperties: false, properties: EXPECT_PROPERTIES, description: 'assert 步骤的断言项' },
    timeoutMs: { type: 'integer', description: '这一步的超时毫秒数' },
  },
};

/**
 * Build one permissive object output schema (registry still type-checks the root).
 * @param properties - declared properties.
 * @param required - required property names.
 * @returns a raw JSON Schema node.
 */
function outSchema(properties, required) {
  const node = { type: 'object', additionalProperties: true, properties };
  if (Array.isArray(required) && required.length > 0) node.required = required;
  return node;
}

/** Output schema fragment for one saved screenshot plus its attachment metadata. */
const SCREENSHOT_PROPERTIES = {
  kind: { type: 'string' },
  path: { type: 'string' },
  fullPage: { type: 'boolean' },
  selector: { type: 'string' },
  image: {
    type: 'object',
    additionalProperties: true,
    required: ['attachmentId', 'mediaType', 'bytes', 'width', 'height'],
    properties: {
      attachmentId: { type: 'string' },
      mediaType: { type: 'string' },
      bytes: { type: 'integer' },
      width: { type: 'integer' },
      height: { type: 'integer' },
      name: { type: 'string' },
      originalDimensions: { type: 'object', additionalProperties: true },
    },
  },
};

/** Output schema node for one screenshot row (also used as an array item). */
const SCREENSHOT_NODE = { type: 'object', additionalProperties: true, properties: SCREENSHOT_PROPERTIES, required: ['path'] };

/** Output schema fragment for collected diagnostics. */
const DIAGNOSTICS_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    sinceSeq: { type: 'integer' },
    seq: { type: 'integer' },
    consoleErrors: { type: 'array', items: { type: 'object', additionalProperties: true } },
    consoleWarnings: { type: 'array', items: { type: 'object', additionalProperties: true } },
    pageErrors: { type: 'array', items: { type: 'object', additionalProperties: true } },
    failedRequests: { type: 'array', items: { type: 'object', additionalProperties: true } },
    httpErrors: { type: 'array', items: { type: 'object', additionalProperties: true } },
    dialogs: { type: 'array', items: { type: 'object', additionalProperties: true } },
    counts: { type: 'object', additionalProperties: true },
  },
};
// @AI-End T4q8v 20261020 DSH
// @AI-Begin U7y4c 20261020 DSH
/**
 * Require an already-open session for tools that act on the current page.
 * @param entry - agent entry.
 * @returns the live session.
 */
function requireSession(entry) {
  const session = entry.session;
  if (session === null || session.isClosed()) {
    throw new Error('还没有打开的浏览器会话，请先调用 browser_open（或在 browser_verify 里传 url）');
  }
  return session;
}

/**
 * Render one compact step summary for model-facing content.
 * @param results - per-step outcomes.
 * @returns one line per step.
 */
function summarizeSteps(results) {
  if (!Array.isArray(results) || results.length === 0) return '（本次没有交互步骤）';
  return results.map((row) => (row.ok ? '✓' : '✗') + ' #' + row.index + ' ' + row.action + ' ' + row.ms + 'ms'
    + (typeof row.description === 'string' ? ' (' + row.description + ')' : '')
    + (typeof row.error === 'string' ? ' — ' + row.error : '')).join('\n');
}

/**
 * Render one compact diagnostics summary line.
 * @param diagnostics - diagnostics snapshot.
 * @returns the summary.
 */
function summarizeDiagnostics(diagnostics) {
  const counts = diagnostics?.counts ?? {};
  return '诊断：console 错误 ' + (counts.consoleErrors ?? 0)
    + '，页面异常 ' + (counts.pageErrors ?? 0)
    + '，失败请求 ' + (counts.failedRequests ?? 0)
    + '，HTTP 4xx/5xx ' + (counts.httpErrors ?? 0);
}

/**
 * Render the first rows of one diagnostics buffer.
 * @param title - section title.
 * @param rows - diagnostics rows.
 * @param format - row formatter.
 * @returns section text, or an empty string when there is nothing to show.
 */
function renderDiagnosticsSection(title, rows, format) {
  const list = Array.isArray(rows) ? rows : [];
  if (list.length === 0) return '';
  return '\n' + title + '（' + list.length + '）:\n' + list.map((row) => '- ' + format(row)).join('\n');
}
// @AI-End U7y4c 20261020 DSH

// @AI-Begin V1g5h 20261020 DSH
/**
 * Build every tool definition owned by this plugin.
 * @param ctx - Host context (attachments service is resolved lazily per call).
 * @param state - plugin state.
 * @returns registry-ready tool definitions.
 */
function buildTools(ctx, state) {
  const config = state.config;
  return [
    {
      name: 'browser_open',
      description: '用本机 Chrome 打开或重新加载一个页面，返回最终 URL、标题、HTTP 状态。首次调用会启动浏览器（默认有头可见，可传 headless:true 无头），后续调用复用同一个浏览器。写完 web 代码后，通常先 browser_open，再 browser_snapshot 看页面结构，或用 browser_verify 一次完成验证。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['url'],
        properties: {
          url: { type: 'string', description: '目标 URL，支持 http(s):// 与 file://' },
          headless: { type: 'boolean', description: '是否无头运行；默认沿用插件配置（默认有头）' },
          width: { type: 'integer', description: '视口宽度，默认 1440' },
          height: { type: 'integer', description: '视口高度，默认 900' },
          waitUntil: { type: 'string', enum: ['load', 'domcontentloaded', 'networkidle', 'commit'], description: '导航等待策略，默认 load' },
          timeoutMs: { type: 'integer', description: '导航超时毫秒数' },
        },
      },
      output: {
        schema: outSchema({
          ok: { type: 'boolean' },
          url: { type: 'string' },
          title: { type: 'string' },
          status: { type: 'integer' },
          browser: { type: 'object', additionalProperties: true },
          relaunched: { type: 'boolean' },
        }, ['ok', 'url', 'title']),
        render: (_args, value) => [{
          type: 'text',
          text: '已打开 ' + value.url
            + '\n标题：' + (value.title === '' ? '(空)' : value.title)
            + '\nHTTP：' + (value.status === null ? 'n/a' : value.status)
            + '\n浏览器：' + (value.browser?.headless === true ? 'headless' : '有头可见')
            + '，视口 ' + value.browser?.viewport?.width + 'x' + value.browser?.viewport?.height
            + (value.relaunched === true ? '\n（参数变化，已重启浏览器）' : ''),
        }],
      },
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        const entry = entryFor(state, exec.agent);
        const ensured = await ensureSession(state, entry, args);
        const navigated = await ensured.session.navigate(args.url, {
          waitUntil: args.waitUntil,
          timeoutMs: args.timeoutMs,
          signal: exec.signal,
        });
        entry.lastUsedAt = Date.now();
        return {
          ok: true,
          url: navigated.url,
          title: navigated.title,
          ...(navigated.status === null ? {} : { status: navigated.status }),
          browser: {
            engine: 'chrome',
            executablePath: ensured.executablePath,
            headless: ensured.headless,
            viewport: ensured.viewport,
          },
          relaunched: ensured.relaunched === true,
        };
      },
    },
    {
      name: 'browser_snapshot',
      description: '读取当前页面的结构，给模型看页面里有什么。mode=aria（默认）返回无障碍树（最适合理解页面与定位元素）；interactive 返回可见可交互元素及其推荐选择器；text 返回可见文字；html 返回 HTML。定位元素拿不准时先用 mode=interactive。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          mode: { type: 'string', enum: ['aria', 'interactive', 'text', 'html'], description: '快照类型，默认 aria' },
          selector: { type: 'string', description: '只读取该选择器命中的元素（默认 body）' },
          maxChars: { type: 'integer', description: '返回文本上限，默认 20000' },
          timeoutMs: { type: 'integer', description: '超时毫秒数' },
        },
      },
      output: {
        schema: outSchema({
          url: { type: 'string' },
          title: { type: 'string' },
          mode: { type: 'string' },
          text: { type: 'string' },
          count: { type: 'integer' },
          truncated: { type: 'boolean' },
        }, ['url', 'mode', 'text']),
        render: (_args, value) => [{
          type: 'text',
          text: '页面：' + value.url + '（' + (value.title === '' ? '无标题' : value.title) + '）\n快照模式：' + value.mode
            + (typeof value.count === 'number' ? '，共 ' + value.count + ' 个元素' : '')
            + (value.truncated === true ? '（已截断）' : '')
            + '\n\n' + value.text,
        }],
      },
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        const entry = entryFor(state, exec.agent);
        const session = requireSession(entry);
        entry.lastUsedAt = Date.now();
        return session.snapshot({
          mode: args.mode,
          selector: args.selector,
          maxChars: args.maxChars,
          timeoutMs: args.timeoutMs,
          signal: exec.signal,
        });
      },
    },
    {
      name: 'browser_screenshot',
      description: '对当前页面（或指定元素）截图，图片会直接显示在对话里，同时落盘保存为 PNG。验证视觉改动（布局、样式、中文渲染）时使用；整页截图传 fullPage:true。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          fullPage: { type: 'boolean', description: '是否截整页，默认 false（只截视口）' },
          selector: { type: 'string', description: '只截该元素' },
          path: { type: 'string', description: 'PNG 保存路径（绝对路径；缺省存到插件产物目录）' },
          timeoutMs: { type: 'integer', description: '超时毫秒数' },
        },
      },
      output: {
        schema: outSchema({
          url: { type: 'string' },
          title: { type: 'string' },
          path: { type: 'string' },
          fullPage: { type: 'boolean' },
          selector: { type: 'string' },
          image: SCREENSHOT_PROPERTIES.image,
        }, ['url', 'path']),
        render: (_args, value) => renderWithImages(
          '截图：' + value.path + '\n页面：' + value.url + (value.fullPage === true ? '（整页）' : '（视口）'),
          [{ image: value.image }],
        ),
      },
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        const entry = entryFor(state, exec.agent);
        const session = requireSession(entry);
        const target = typeof args.path === 'string' && args.path.trim() !== ''
          ? args.path.trim()
          : path.join(config.artifactsDir, 'screenshots', 'shot-' + stamp(Date.now()) + '.png');
        const captured = await session.capture({
          fullPage: args.fullPage === true,
          selector: args.selector,
          path: target,
          timeoutMs: args.timeoutMs,
          signal: exec.signal,
        });
        const image = await saveImageRef(ctx, captured.buffer, path.basename(captured.path));
        entry.lastUsedAt = Date.now();
        return {
          url: captured.url,
          title: captured.title,
          path: captured.path,
          fullPage: captured.fullPage,
          selector: captured.selector,
          ...(image === null ? {} : { image }),
        };
      },
    },
    {
      name: 'browser_act',
      description: '在当前页面执行一串交互步骤（点击、填写、按键、滚动、等待、页面内求值、断言），一次调用可完成多步，返回每步结果与本次新增的控制台/网络诊断。需要逐步排查时用 browser_act；整页验证优先 browser_verify。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['steps'],
        properties: {
          steps: { type: 'array', items: STEP_SCHEMA, description: '按顺序执行的步骤' },
          screenshotAfter: { type: 'boolean', description: '全部步骤完成后截图，默认 false' },
          fullPage: { type: 'boolean', description: 'screenshotAfter 时是否截整页' },
          stopOnError: { type: 'boolean', description: '某步失败后是否停止，默认 true' },
          timeoutMs: { type: 'integer', description: '每步默认超时毫秒数' },
        },
      },
      output: {
        schema: outSchema({
          ok: { type: 'boolean' },
          url: { type: 'string' },
          title: { type: 'string' },
          results: { type: 'array', items: { type: 'object', additionalProperties: true } },
          diagnostics: DIAGNOSTICS_SCHEMA,
          screenshot: SCREENSHOT_NODE,
        }, ['ok', 'results']),
        render: (_args, value) => {
          const images = value.screenshot === undefined ? [] : [{ image: value.screenshot.image }];
          const text = (value.ok ? '✓ 全部步骤执行成功' : '✗ 有步骤失败')
            + '\n' + summarizeSteps(value.results)
            + '\n' + summarizeDiagnostics(value.diagnostics)
            + (value.screenshot === undefined ? '' : '\n截图：' + value.screenshot.path)
            + renderDiagnosticsSection('console 错误', value.diagnostics?.consoleErrors, (row) => row.level + ': ' + row.text)
            + renderDiagnosticsSection('页面异常', value.diagnostics?.pageErrors, (row) => row.message)
            + renderDiagnosticsSection('失败请求', value.diagnostics?.failedRequests, (row) => row.method + ' ' + row.url + ' — ' + row.error)
            + renderDiagnosticsSection('HTTP 4xx/5xx', value.diagnostics?.httpErrors, (row) => row.status + ' ' + row.method + ' ' + row.url);
          return renderWithImages(text, images);
        },
      },
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        const entry = entryFor(state, exec.agent);
        const session = requireSession(entry);
        const mark = session.mark();
        const steps = Array.isArray(args.steps) ? args.steps : [];
        const run = await session.runSteps(steps, {
          timeoutMs: args.timeoutMs,
          signal: exec.signal,
          stopOnError: args.stopOnError !== false,
        });
        let screenshot;
        if (args.screenshotAfter === true) {
          const captured = await session.capture({
            fullPage: args.fullPage === true,
            path: path.join(config.artifactsDir, 'screenshots', 'act-' + stamp(Date.now()) + '.png'),
            signal: exec.signal,
          });
          const image = await saveImageRef(ctx, captured.buffer, path.basename(captured.path));
          screenshot = { kind: 'after-steps', path: captured.path, fullPage: captured.fullPage, selector: '', ...(image === null ? {} : { image }) };
        }
        const diagnostics = session.diagnostics({ sinceSeq: mark });
        entry.lastUsedAt = Date.now();
        return {
          ok: run.results.every((row) => row.ok === true),
          url: run.url,
          title: run.title,
          results: run.results,
          diagnostics,
          ...(screenshot === undefined ? {} : { screenshot }),
        };
      },
    },
    {
      name: 'browser_diagnostics',
      description: '读取浏览器会话累计的控制台消息、页面未捕获异常、失败请求、HTTP 4xx/5xx 与浏览器对话框（按发生顺序，带序号）。需要用 sinceSeq 只看某次操作之后的新问题时，先调用一次拿到 seq 再传入。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sinceSeq: { type: 'integer', description: '只返回序号大于该值的新诊断，默认 0（全部）' },
          limit: { type: 'integer', description: '每类最多返回条数，默认 50' },
        },
      },
      output: {
        schema: outSchema({
          url: { type: 'string' },
          available: { type: 'boolean' },
          diagnostics: DIAGNOSTICS_SCHEMA,
        }, ['available']),
        render: (_args, value) => {
          if (value.available !== true) return [{ type: 'text', text: '当前没有浏览器会话，先调用 browser_open。' }];
          const diagnostics = value.diagnostics ?? {};
          const text = '诊断水位：seq=' + (diagnostics.seq ?? 0) + '（下次可用 sinceSeq=' + (diagnostics.seq ?? 0) + ' 只看新问题）'
            + '\n' + summarizeDiagnostics(diagnostics)
            + renderDiagnosticsSection('console 错误', diagnostics.consoleErrors, (row) => row.level + ': ' + row.text)
            + renderDiagnosticsSection('console 警告', diagnostics.consoleWarnings, (row) => row.text)
            + renderDiagnosticsSection('页面异常', diagnostics.pageErrors, (row) => row.message)
            + renderDiagnosticsSection('失败请求', diagnostics.failedRequests, (row) => row.method + ' ' + row.url + ' — ' + row.error)
            + renderDiagnosticsSection('HTTP 4xx/5xx', diagnostics.httpErrors, (row) => row.status + ' ' + row.method + ' ' + row.url)
            + renderDiagnosticsSection('浏览器对话框', diagnostics.dialogs, (row) => row.type + ': ' + row.message);
          return [{ type: 'text', text }];
        },
      },
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        const entry = entryFor(state, exec.agent);
        const session = entry.session;
        if (session === null || session.isClosed()) {
          return { url: '', available: false, diagnostics: { seq: 0, counts: {} } };
        }
        entry.lastUsedAt = Date.now();
        return {
          url: session.page === null ? '' : session.page.url(),
          available: true,
          diagnostics: session.diagnostics({ sinceSeq: args.sinceSeq, limit: args.limit }),
        };
      },
    },
// @AI-End V1g5h 20261020 DSH
// @AI-Begin W6a3d 20261020 DSH
    {
      name: 'browser_verify',
      description: '一键验证一个 web 页面：可选启动项目 dev server → 打开 URL → 执行交互步骤 → 校验期望 → 收集 console 错误/页面异常/失败请求/HTTP 4xx-5xx → 截视口与整页图 → 写 Markdown 报告，返回「通过 / 未通过」结论。写完 web 代码后优先用这个工具；只有需要逐项排查时才拆成 browser_open + browser_act。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          url: { type: 'string', description: '要验证的 URL；缺省沿用当前页面' },
          steps: { type: 'array', items: STEP_SCHEMA, description: '验证过程中执行的交互步骤（可选）' },
          expect: { type: 'object', additionalProperties: false, properties: EXPECT_PROPERTIES, description: '期望校验项' },
          screenshots: { type: 'boolean', description: '是否截图，默认 true' },
          fullPage: { type: 'boolean', description: '是否额外截整页图，默认 true' },
          reportPath: { type: 'string', description: '报告 Markdown 输出路径；缺省写到产物目录' },
          headless: { type: 'boolean', description: '是否无头运行；默认沿用插件配置（默认有头）' },
          width: { type: 'integer', description: '视口宽度' },
          height: { type: 'integer', description: '视口高度' },
          timeoutMs: { type: 'integer', description: '导航与步骤默认超时毫秒数' },
          waitUntil: { type: 'string', enum: ['load', 'domcontentloaded', 'networkidle', 'commit'], description: '导航等待策略' },
          server: {
            type: 'object',
            additionalProperties: false,
            required: ['command'],
            properties: {
              command: { type: 'string', description: '项目启动命令，例如 "npm run dev"' },
              cwd: { type: 'string', description: '命令工作目录（项目根目录绝对路径）' },
              readyTimeoutMs: { type: 'integer', description: '等待服务可访问的预算毫秒数，默认 60000' },
            },
            description: '可选：URL 尚未可访问时自动启动的 dev server',
          },
        },
      },
      output: {
        schema: outSchema({
          ok: { type: 'boolean' },
          url: { type: 'string' },
          title: { type: 'string' },
          verdict: { type: 'object', additionalProperties: true },
          checks: { type: 'array', items: { type: 'object', additionalProperties: true } },
          steps: { type: 'array', items: { type: 'object', additionalProperties: true } },
          diagnostics: DIAGNOSTICS_SCHEMA,
          screenshots: { type: 'array', items: SCREENSHOT_NODE },
          reportPath: { type: 'string' },
          server: { type: 'object', additionalProperties: true },
          browser: { type: 'object', additionalProperties: true },
          durationMs: { type: 'integer' },
        }, ['ok', 'url', 'verdict']),
        render: (_args, value) => {
          const failures = Array.isArray(value.verdict?.failures) ? value.verdict.failures : [];
          const warnings = Array.isArray(value.verdict?.warnings) ? value.verdict.warnings : [];
          const lines = [];
          lines.push(value.ok ? '✅ 验证通过' : '❌ 验证未通过');
          lines.push('URL：' + value.url);
          lines.push('标题：' + (value.title === '' ? '(空)' : value.title));
          lines.push('耗时：' + (value.durationMs ?? 0) + ' ms');
          if (value.server !== undefined && value.server !== null) {
            lines.push('dev server：' + (value.server.alreadyRunning === true ? '已在运行' : (value.server.started === true ? '已启动' : '已复用'))
              + (value.server.ready === false ? '（未就绪：' + (value.server.reason ?? '') + '）' : ''));
            if (value.server.ready === false && typeof value.server.logTail === 'string' && value.server.logTail !== '') {
              lines.push('服务日志尾部：\n' + value.server.logTail);
            }
          }
          if (failures.length > 0) lines.push('失败项：\n' + failures.map((row) => '- ' + row).join('\n'));
          if (warnings.length > 0) lines.push('告警：\n' + warnings.map((row) => '- ' + row).join('\n'));
          if (Array.isArray(value.checks) && value.checks.length > 0) {
            lines.push('期望校验：\n' + value.checks.map((row) => (row.ok ? '✓ ' : '✗ ') + row.name + ' 期望=' + JSON.stringify(row.expected) + ' 实际=' + JSON.stringify(row.actual)).join('\n'));
          }
          if (Array.isArray(value.steps) && value.steps.length > 0) {
            lines.push('步骤：\n' + summarizeSteps(value.steps));
          }
          lines.push(summarizeDiagnostics(value.diagnostics));
          if (typeof value.reportPath === 'string' && value.reportPath !== '') lines.push('报告：' + value.reportPath);
          const images = Array.isArray(value.screenshots) ? value.screenshots : [];
          return renderWithImages(lines.join('\n'), images);
        },
      },
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        const entry = entryFor(state, exec.agent);
        const startedAt = Date.now();
        const ensured = await ensureSession(state, entry, args);
        const session = ensured.session;
        const url = typeof args.url === 'string' && args.url.trim() !== ''
          ? args.url.trim()
          : (session.page === null ? '' : session.page.url());
        if (url === '') throw new Error('browser_verify 需要 url，或先调用 browser_open 打开一个页面');
        let serverInfo = null;
        const command = typeof args.server?.command === 'string' ? args.server.command.trim() : '';
        if (command !== '') {
          const alreadyRunning = await probeUrl(url, 1500);
          if (alreadyRunning) {
            serverInfo = { started: false, reused: false, ready: true, alreadyRunning: true, command, cwd: stringOption(args.server.cwd, process.cwd()) };
          } else {
            serverInfo = await ensureServer(entry, args.server, url);
          }
          if (serverInfo !== null && serverInfo.ready !== true) {
            const reportPath = await writeFailureReport(config, args, startedAt, url, serverInfo);
            return {
              ok: false,
              url,
              title: '',
              verdict: {
                ok: false,
                failures: ['dev server 未就绪（' + (serverInfo.reason ?? 'unknown') + '）：' + command],
                warnings: [],
              },
              checks: [],
              steps: [],
              diagnostics: { seq: 0, counts: {} },
              screenshots: [],
              reportPath,
              server: serverInfo,
              browser: { executablePath: ensured.executablePath, headless: ensured.headless, viewport: ensured.viewport },
              durationMs: Date.now() - startedAt,
            };
          }
        }
        const mark = session.mark();
        await session.navigate(url, {
          waitUntil: args.waitUntil,
          timeoutMs: args.timeoutMs,
          signal: exec.signal,
        });
        const steps = Array.isArray(args.steps) ? args.steps : [];
        const run = steps.length > 0
          ? await session.runSteps(steps, { timeoutMs: args.timeoutMs, signal: exec.signal, stopOnError: true })
          : { results: [], url, title: await session.page.title().catch(() => '') };
        const checks = args.expect !== undefined && args.expect !== null
          ? await session.checkExpectations(args.expect, {})
          : [];
        const diagnostics = session.diagnostics({ sinceSeq: mark });
        const screenshots = [];
        if (args.screenshots !== false) {
          const folder = path.join(config.artifactsDir, 'verify-' + stamp(startedAt));
          const viewport = await session.capture({ path: path.join(folder, 'viewport.png'), signal: exec.signal });
          const viewportImage = await saveImageRef(ctx, viewport.buffer, 'viewport.png');
          screenshots.push({
            kind: 'viewport',
            path: viewport.path,
            fullPage: false,
            selector: '',
            ...(viewportImage === null ? {} : { image: viewportImage }),
          });
          if (args.fullPage !== false && !viewport.buffer.equals(viewport.buffer)) {
            const full = await session.capture({ fullPage: true, path: path.join(folder, 'fullpage.png'), signal: exec.signal });
            if (!full.buffer.equals(viewport.buffer)) {
              const fullImage = await saveImageRef(ctx, full.buffer, 'fullpage.png');
              screenshots.push({
                kind: 'fullPage',
                path: full.path,
                fullPage: true,
                selector: '',
                ...(fullImage === null ? {} : { image: fullImage }),
              });
            }
          }
        }
        const failures = [];
        const warnings = [];
        for (const check of checks) {
          if (check.ok !== true) {
            failures.push('期望未满足：' + check.name + ' 期望=' + JSON.stringify(check.expected) + ' 实际=' + JSON.stringify(check.actual));
          }
        }
        for (const row of run.results) {
          if (row.ok !== true) failures.push('步骤失败 #' + row.index + ' ' + row.action + '：' + row.error);
        }
        const counts = diagnostics.counts ?? {};
        if (args.expect?.noPageErrors !== false && (counts.pageErrors ?? 0) > 0) {
          failures.push('页面未捕获异常 ' + counts.pageErrors + ' 个');
        }
        if (args.expect?.noFailedRequests !== false && (counts.failedRequests ?? 0) > 0) {
          failures.push('失败请求 ' + counts.failedRequests + ' 个');
        }
        const expectNoConsoleErrors = args.expect?.noConsoleErrors === true
          || (args.expect?.noConsoleErrors === undefined && config.failOnConsoleError === true);
        if (expectNoConsoleErrors && (counts.consoleErrors ?? 0) > 0) failures.push('console 错误 ' + counts.consoleErrors + ' 个');
        else if ((counts.consoleErrors ?? 0) > 0) warnings.push('console 错误 ' + counts.consoleErrors + ' 个（未要求失败，见诊断）');
        const expectNoHttpErrors = args.expect?.noHttpErrors === true
          || (args.expect?.noHttpErrors === undefined && config.failOnHttpError === true);
        if (expectNoHttpErrors && (counts.httpErrors ?? 0) > 0) failures.push('HTTP 4xx/5xx ' + counts.httpErrors + ' 个');
        else if ((counts.httpErrors ?? 0) > 0) warnings.push('HTTP 4xx/5xx ' + counts.httpErrors + ' 个（未要求失败，见诊断）');
        if ((counts.dialogs ?? 0) > 0) warnings.push('浏览器对话框 ' + counts.dialogs + ' 个（已自动关闭）');
        const ok = failures.length === 0;
        const durationMs = Date.now() - startedAt;
        const reportPath = typeof args.reportPath === 'string' && args.reportPath.trim() !== ''
          ? path.resolve(args.reportPath.trim())
          : path.join(config.artifactsDir, 'verify-' + stamp(startedAt) + '.md');
        const markdown = buildReport({
          startedAt,
          url,
          title: run.title,
          ok,
          checks,
          steps: run.results,
          diagnostics,
          screenshots,
          browser: { executablePath: ensured.executablePath, headless: ensured.headless },
          durationMs,
        });
        let written = reportPath;
        try {
          written = await writeReport(reportPath, markdown);
        } catch (error) {
          warnings.push('报告写入失败：' + (error instanceof Error ? error.message : String(error)));
        }
        entry.lastUsedAt = Date.now();
        return {
          ok,
          url,
          title: run.title,
          verdict: { ok, failures, warnings },
          checks,
          steps: run.results,
          diagnostics,
          screenshots,
          reportPath: written,
          ...(serverInfo === null ? {} : { server: serverInfo }),
          browser: { executablePath: ensured.executablePath, headless: ensured.headless, viewport: ensured.viewport },
          durationMs,
        };
      },
    },
    {
      name: 'browser_close',
      description: '关闭当前浏览器会话（以及 browser_verify 启动的 dev server），释放内存与端口。验证结束后若不打算继续操作浏览器，可主动调用；插件也会在空闲超时后自动关闭。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      output: {
        schema: outSchema({
          closed: { type: 'boolean' },
          sessionClosed: { type: 'boolean' },
          serverStopped: { type: 'boolean' },
        }, ['closed']),
        render: (_args, value) => [{
          type: 'text',
          text: '已清理：浏览器' + (value.sessionClosed === true ? '已关闭' : '本来就没有')
            + '，dev server' + (value.serverStopped === true ? '已停止' : '未运行'),
        }],
      },
      isConcurrencySafe: () => false,
      async execute(_args, exec) {
        const entry = entryFor(state, exec.agent);
        const sessionClosed = await releaseSession(state, entry);
        const serverStopped = await releaseServer(entry);
        return { closed: true, sessionClosed, serverStopped };
      },
    },
  ];
}
// @AI-End W6a3d 20261020 DSH

// @AI-Begin X8b6f 20261020 DSH
/**
 * Write the small report produced when the dev server never became reachable.
 * @param config - resolved options.
 * @param args - verify arguments.
 * @param startedAt - run start timestamp.
 * @param url - target URL.
 * @param serverInfo - server status.
 * @returns the report path, or an empty string when writing failed.
 */
async function writeFailureReport(config, args, startedAt, url, serverInfo) {
  const reportPath = typeof args.reportPath === 'string' && args.reportPath.trim() !== ''
    ? path.resolve(args.reportPath.trim())
    : path.join(config.artifactsDir, 'verify-' + stamp(startedAt) + '.md');
  const lines = [
    '# 浏览器验证报告',
    '',
    '- 时间：' + stamp(startedAt),
    '- 目标：' + url,
    '- 结论：❌ dev server 未就绪，未能打开页面',
    '- 启动命令：' + (serverInfo.command ?? ''),
    '- 工作目录：' + (serverInfo.cwd ?? ''),
    '- 原因：' + (serverInfo.reason ?? 'unknown') + (serverInfo.exitCode === null || serverInfo.exitCode === undefined ? '' : '（退出码 ' + serverInfo.exitCode + '）'),
    '',
    '## 服务日志尾部',
    '',
    '    ' + (typeof serverInfo.logTail === 'string' && serverInfo.logTail !== '' ? serverInfo.logTail.split('\n').join('\n    ') : '(无输出)'),
    '',
  ].join('\n');
  try {
    return await writeReport(reportPath, lines);
  } catch {
    return '';
  }
}

/**
 * Close browsers and dev servers that have been idle past the configured budget.
 * @param state - plugin state.
 */
function reapIdle(state) {
  const now = Date.now();
  for (const entry of state.entriesSet) {
    if (now - entry.lastUsedAt < state.config.idleTimeoutMs) continue;
    if (entry.session !== null) void releaseSession(state, entry);
    if (entry.server !== null) void releaseServer(entry);
  }
}

/**
 * Host plugin entry: register the browser tools, reap idle sessions, and close
 * everything this plugin started when the row unloads.
 * @param ctx - Host context carrying the tool registry.
 * @param config - raw row config from the Loader.
 */
export function apply(ctx, config) {
  const state = createState(normalizeConfig(config));
  for (const definition of buildTools(ctx, state)) {
    ctx.tools.register(definition);
  }
  const timer = setInterval(() => {
    reapIdle(state);
  }, 30000);
  if (typeof timer.unref === 'function') timer.unref();
  ctx.effect(() => () => {
    clearInterval(timer);
    return shutdown(state);
  });
}
// @AI-End X8b6f 20261020 DSH
