/**
 * Chrome session layer for the dsh-browser-verify bundle.
 *
 * One BrowserSession owns one headed/headless Chrome instance, its context, the
 * active page, and the diagnostics recorded while the page runs (console
 * messages, uncaught page errors, failed and 4xx/5xx network traffic, dialogs).
 * Tools call into this layer; nothing here knows about DSH tools.
 */

import { chromium } from 'playwright-core';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

// @AI-Begin B7k2m 20261020 DSH
/** Chrome/Edge executables probed when no explicit chromePath is configured. */
const BROWSER_CANDIDATES = [
  path.join(process.env.LOCALAPPDATA ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

/** Stable launch flags: no first-run wizards, no restore bubbles, no search prompt. */
const LAUNCH_ARGS = [
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-search-engine-choice-screen',
  '--hide-crash-restore-bubble',
];

/** Upper bound for each diagnostics buffer, so a chatty page cannot grow memory. */
const DIAGNOSTICS_LIMIT = 400;

/** Default page action timeout in milliseconds. */
const DEFAULT_TIMEOUT_MS = 20000;
// @AI-End B7k2m 20261020 DSH

// @AI-Begin C9x4p 20261020 DSH
/**
 * Resolve the browser executable to drive.
 * @param configured - explicit path from plugin config or a tool argument.
 * @returns the resolved executable path and which layer supplied it.
 * @throws when no installed Chrome/Edge exists at any known location.
 */
export function resolveChromePath(configured) {
  const candidates = [];
  if (typeof configured === 'string' && configured.trim() !== '') candidates.push(configured.trim());
  if (typeof process.env.CHROME_PATH === 'string' && process.env.CHROME_PATH.trim() !== '') {
    candidates.push(process.env.CHROME_PATH.trim());
  }
  candidates.push(...BROWSER_CANDIDATES);
  for (const candidate of candidates) {
    if (candidate === '' || !candidate.toLowerCase().endsWith('.exe')) continue;
    if (existsSync(candidate)) {
      return { executablePath: candidate, source: candidate === configured ? 'config' : 'detected' };
    }
  }
  throw new Error(
    '未找到可用的 Chrome/Edge。请在插件 config.chromePath 中显式指定浏览器路径（例如 C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe）。',
  );
}
// @AI-End C9x4p 20261020 DSH

// @AI-Begin E3n8t 20261020 DSH
/**
 * Rejection carrying the caller's abort reason, so a cancelled tool body can
 * propagate cancellation instead of a generic timeout.
 * @param signal - the caller-owned signal.
 * @returns an Error shaped from the signal reason.
 */
function abortError(signal) {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  return new Error('browser action aborted by caller');
}

/**
 * Settle a promise early when the signal aborts. Playwright operations cannot be
 * cancelled in place, so the caller is expected to tear the session down.
 * @param promise - in-flight operation.
 * @param signal - optional caller signal.
 * @returns the operation result.
 */
function abortable(promise, signal) {
  if (signal === undefined || signal === null) return promise;
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Throw when the caller already cancelled before the next side effect.
 * @param signal - optional caller signal.
 */
function throwIfAborted(signal) {
  if (signal !== undefined && signal !== null && signal.aborted) throw abortError(signal);
}

/**
 * Normalize an error value into a message string.
 * @param error - thrown value.
 * @returns the message.
 */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
// @AI-End E3n8t 20261020 DSH

// @AI-Begin F5r1w 20261020 DSH
/**
 * One live Chrome session: browser, context, active page, and diagnostics.
 *
 * Sessions are long-lived across tool calls so a flow can be verified step by
 * step. Diagnostics are recorded continuously and read by sequence watermark,
 * which lets one verify call report only what happened during that call.
 */
export class BrowserSession {
  /**
   * @param options - resolved launch result and session defaults.
   */
  constructor(options) {
    this.browser = options.browser ?? null;
    this.context = options.context;
    this.page = options.page ?? null;
    this.executablePath = options.executablePath;
    this.headless = options.headless === true;
    this.viewport = options.viewport ?? { width: 1440, height: 900 };
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.userDataDir = options.userDataDir ?? '';
    this.closed = false;
    this.lastUsedAt = Date.now();
    this.seq = 0;
    this.console = [];
    this.pageErrors = [];
    this.failedRequests = [];
    this.httpErrors = [];
    this.dialogs = [];
    this.tabs = [];
    if (this.browser !== null) {
      this.browser.on('disconnected', () => {
        this.closed = true;
        this.page = null;
      });
    }
  }

  /**
   * Launch Chrome and build a session around the first usable page.
   * @param options - launch options resolved from plugin config and tool args.
   * @returns the new session.
   */
  static async open(options) {
    const executablePath = options.executablePath;
    const headless = options.headless === true;
    const viewport = {
      width: clampNumber(options.viewportWidth, 320, 4096, 1440),
      height: clampNumber(options.viewportHeight, 320, 4096, 900),
    };
    const launchTimeout = clampNumber(options.launchTimeoutMs, 5000, 120000, 30000);
    const args = [...LAUNCH_ARGS, ...(Array.isArray(options.args) ? options.args.filter((a) => typeof a === 'string') : [])];
    let browser = null;
    let context;
    try {
      if (typeof options.userDataDir === 'string' && options.userDataDir.trim() !== '') {
        await mkdir(options.userDataDir, { recursive: true });
        context = await chromium.launchPersistentContext(options.userDataDir, {
          executablePath,
          headless,
          viewport,
          locale: 'zh-CN',
          args,
          timeout: launchTimeout,
        });
        browser = context.browser();
      } else {
        browser = await chromium.launch({ executablePath, headless, args, timeout: launchTimeout });
        context = await browser.newContext({ viewport, locale: 'zh-CN' });
      }
    } catch (error) {
      throw new Error('启动浏览器失败: ' + errorMessage(error) + '（可检查 config.chromePath 是否指向可执行的 Chrome/Edge）');
    }
    const session = new BrowserSession({
      browser,
      context,
      executablePath,
      headless,
      viewport,
      timeoutMs: options.timeoutMs,
      userDataDir: options.userDataDir,
    });
    context.on('page', (page) => {
      session.attachPage(page);
      session.page = page;
      session.tabs.push({ url: page.url(), openedAt: Date.now() });
    });
    const existing = context.pages().find((page) => !page.isClosed());
    if (existing !== undefined) {
      session.attachPage(existing);
      session.page = existing;
    }
    session.touch();
    return session;
  }

  /**
   * Wire diagnostics listeners onto one page.
   * @param page - Playwright page.
   */
  attachPage(page) {
    page.on('console', (message) => {
      this.record(this.console, {
        level: message.type(),
        text: truncateText(message.text(), 2000),
        location: safeLocation(message),
      });
    });
    page.on('pageerror', (error) => {
      this.record(this.pageErrors, {
        message: truncateText(errorMessage(error), 2000),
        stack: truncateText(typeof error?.stack === 'string' ? error.stack : '', 4000),
      });
    });
    page.on('requestfailed', (request) => {
      const failure = request.failure();
      this.record(this.failedRequests, {
        method: request.method(),
        url: truncateText(request.url(), 600),
        resourceType: request.resourceType(),
        error: truncateText(failure !== null && failure !== undefined ? String(failure.errorText ?? '') : 'request failed', 300),
      });
    });
    page.on('response', (response) => {
      const status = response.status();
      if (status < 400) return;
      const url = response.url();
      if (url.startsWith('data:') || url.startsWith('blob:')) return;
      this.record(this.httpErrors, {
        status,
        method: response.request().method(),
        url: truncateText(url, 600),
        resourceType: response.request().resourceType(),
      });
    });
    page.on('dialog', (dialog) => {
      this.record(this.dialogs, {
        type: dialog.type(),
        message: truncateText(dialog.message(), 500),
        dismissed: true,
      });
      dialog.dismiss().catch(() => {});
    });
    page.on('crash', () => {
      this.record(this.pageErrors, { message: 'page crashed', stack: '' });
    });
    page.on('close', () => {
      if (this.page === page) this.page = null;
    });
  }

  /**
   * Append one diagnostics row, trimming the oldest entries past the cap.
   * @param buffer - destination buffer.
   * @param payload - row fields without the sequence number.
   */
  record(buffer, payload) {
    this.seq += 1;
    buffer.push({ seq: this.seq, at: Date.now(), ...payload });
    if (buffer.length > DIAGNOSTICS_LIMIT) buffer.splice(0, buffer.length - DIAGNOSTICS_LIMIT);
  }

  /**
   * Mark the current diagnostics watermark.
   * @returns the next sequence number.
   */
  mark() {
    return this.seq;
  }

  /** Remember activity so the idle reaper leaves an in-use browser alone. */
  touch() {
    this.lastUsedAt = Date.now();
  }

  /**
   * Whether this session still owns a usable browser.
   * @returns closed state.
   */
  isClosed() {
    return this.closed || this.context === undefined || this.context === null;
  }

  /**
   * Create the page used for actions, reusing the active one when possible.
   * @returns the active page.
   */
  async ensurePage() {
    if (this.page !== null && !this.page.isClosed()) return this.page;
    const pages = this.context.pages().filter((page) => !page.isClosed());
    const page = pages.length > 0 ? pages[pages.length - 1] : await this.context.newPage();
    this.attachPage(page);
    this.page = page;
    return page;
  }

  /**
   * Read the active page, failing clearly once the browser is gone.
   * @returns the active page.
   */
  async activePage() {
    if (this.isClosed()) throw new Error('浏览器会话已关闭，请重新调用 browser_open 打开页面');
    return this.ensurePage();
  }

  /**
   * Navigate the active page.
   * @param url - target URL (http(s) or file).
   * @param options - wait strategy, timeout, caller signal.
   * @returns final URL, title, and HTTP status when available.
   */
  async navigate(url, options) {
    throwIfAborted(options.signal);
    const page = await this.activePage();
    const timeout = clampNumber(options.timeoutMs, 1000, 180000, this.timeoutMs);
    const waitUntil = normalizeWaitUntil(options.waitUntil);
    let response = null;
    try {
      response = await abortable(page.goto(url, { waitUntil, timeout }), options.signal);
    } catch (error) {
      if (options.signal?.aborted === true) throw error;
      throw new Error('打开页面失败: ' + errorMessage(error));
    }
    try {
      await page.waitForLoadState('networkidle', { timeout: Math.min(5000, Math.max(1000, Math.floor(timeout / 3))) });
    } catch {
      // Busy apps rarely reach networkidle; the load event already fired.
    }
    const title = await page.title().catch(() => '');
    this.touch();
    return {
      url: page.url(),
      title: truncateText(title, 300),
      status: response !== null && response !== undefined ? response.status() : null,
    };
  }

  /**
   * Capture the accessibility tree, visible interactive elements, or raw text.
   * @param options - snapshot mode, selector, size cap, caller signal.
   * @returns the snapshot text and page identity.
   */
  async snapshot(options) {
    throwIfAborted(options.signal);
    const page = await this.activePage();
    const mode = typeof options.mode === 'string' ? options.mode : 'aria';
    const selector = typeof options.selector === 'string' && options.selector.trim() !== '' ? options.selector : 'body';
    const timeout = clampNumber(options.timeoutMs, 1000, 120000, this.timeoutMs);
    const maxChars = clampNumber(options.maxChars, 1000, 200000, 20000);
    const identity = { url: page.url(), title: truncateText(await page.title().catch(() => ''), 300) };
    if (mode === 'interactive') {
      const collected = await abortable(page.evaluate(collectInteractiveScript), options.signal);
      const items = Array.isArray(collected?.items) ? collected.items : [];
      this.touch();
      return { ...identity, mode, text: truncateText(renderInteractive(items), maxChars), count: items.length };
    }
    try {
      let text;
      if (mode === 'html') {
        text = await abortable(page.locator(selector).first().innerHTML({ timeout }), options.signal);
      } else if (mode === 'text') {
        text = await abortable(page.locator(selector).first().innerText({ timeout }), options.signal);
      } else {
        text = await abortable(page.locator(selector).first().ariaSnapshot({ timeout }), options.signal);
      }
      this.touch();
      return { ...identity, mode, text: truncateText(text, maxChars), truncated: text.length > maxChars };
    } catch (error) {
      throw new Error('获取页面快照失败: ' + errorMessage(error));
    }
  }

  /**
   * Screenshot the page or one element and optionally persist the PNG.
   * @param options - fullPage/selector/path/name, caller signal.
   * @returns PNG bytes, saved path, and page identity.
   */
  async capture(options) {
    throwIfAborted(options.signal);
    const page = await this.activePage();
    const timeout = clampNumber(options.timeoutMs, 1000, 120000, this.timeoutMs);
    const selector = typeof options.selector === 'string' && options.selector.trim() !== '' ? options.selector.trim() : '';
    let buffer;
    try {
      buffer = selector === ''
        ? await abortable(page.screenshot({ type: 'png', fullPage: options.fullPage === true, timeout }), options.signal)
        : await abortable(page.locator(selector).first().screenshot({ type: 'png', timeout }), options.signal);
    } catch (error) {
      throw new Error('截图失败: ' + errorMessage(error));
    }
    const savedPath = typeof options.path === 'string' && options.path.trim() !== ''
      ? await savePng(options.path.trim(), buffer)
      : '';
    this.touch();
    return {
      buffer,
      path: savedPath,
      fullPage: options.fullPage === true,
      selector,
      url: page.url(),
      title: truncateText(await page.title().catch(() => ''), 300),
    };
  }
// @AI-End F5r1w 20261020 DSH
// @AI-Begin G7m4q 20261020 DSH
  /**
   * Evaluate one JavaScript expression inside the page and return its JSON value.
   * @param expression - expression string evaluated in page context.
   * @param options - timeout and caller signal.
   * @returns serialized result plus truncation flag.
   */
  async evaluate(expression, options) {
    throwIfAborted(options.signal);
    const page = await this.activePage();
    const timeout = clampNumber(options.timeoutMs, 1000, 120000, this.timeoutMs);
    if (typeof expression !== 'string' || expression.trim() === '') throw new Error('eval 需要非空的 expression');
    try {
      const raw = await abortable(page.evaluate(expression), options.signal);
      const limited = limitJson(raw);
      this.touch();
      return { result: limited.value, truncated: limited.truncated, url: page.url() };
    } catch (error) {
      throw new Error('页面内执行失败: ' + errorMessage(error));
    } finally {
      void timeout;
    }
  }

  /**
   * Resolve one step to a locator using the most specific hook the step provided.
   * @param page - active page.
   * @param step - step or target descriptor.
   * @returns the first matching locator.
   */
  locatorFor(page, step) {
    const exact = step.exact === true;
    if (typeof step.selector === 'string' && step.selector.trim() !== '') return page.locator(step.selector).first();
    if (typeof step.role === 'string' && step.role !== '') {
      return page.getByRole(step.role, typeof step.name === 'string' ? { name: step.name, exact } : {}).first();
    }
    if (typeof step.label === 'string' && step.label !== '') return page.getByLabel(step.label, { exact }).first();
    if (typeof step.placeholder === 'string' && step.placeholder !== '') return page.getByPlaceholder(step.placeholder, { exact }).first();
    if (typeof step.testId === 'string' && step.testId !== '') return page.getByTestId(step.testId).first();
    if (typeof step.text === 'string' && step.text !== '') return page.getByText(step.text, { exact }).first();
    throw new Error('缺少定位器：请提供 selector，或 role+name / label / placeholder / text / testId');
  }

  /**
   * Wait for one page condition.
   * @param options - selector/text/url/networkIdle/load and timeout.
   * @returns what was awaited.
   */
  async waitFor(options) {
    const page = await this.activePage();
    const timeout = clampNumber(options.timeoutMs, 100, 180000, this.timeoutMs);
    if (typeof options.selector === 'string' && options.selector !== '') {
      await page.waitForSelector(options.selector, { timeout, state: options.state === 'hidden' ? 'hidden' : 'visible' });
      return { waitedFor: 'selector', value: options.selector };
    }
    if (typeof options.text === 'string' && options.text !== '') {
      await page.getByText(options.text).first().waitFor({ timeout, state: 'visible' });
      return { waitedFor: 'text', value: options.text };
    }
    if (typeof options.url !== 'string' && typeof options.urlFragment === 'string') {
      options = { ...options, url: options.urlFragment };
    }
    if (typeof options.url === 'string' && options.url !== '') {
      await page.waitForFunction((needle) => window.location.href.includes(needle), options.url, { timeout });
      return { waitedFor: 'url', value: options.url };
    }
    if (options.networkIdle === true) {
      await page.waitForLoadState('networkidle', { timeout });
      return { waitedFor: 'networkIdle', value: '' };
    }
    if (options.load === true) {
      await page.waitForLoadState('load', { timeout });
      return { waitedFor: 'load', value: '' };
    }
    await page.waitForTimeout(clampNumber(options.timeoutMs, 100, 60000, 1000));
    return { waitedFor: 'time', value: 'settled' };
  }

  /**
   * Run one ordered batch of interaction steps.
   * @param steps - validated step objects from the tool call.
   * @param options - timeout, caller signal, stop-on-error policy.
   * @returns per-step outcomes and final page identity.
   */
  async runSteps(steps, options) {
    const results = [];
    for (let index = 0; index < steps.length; index += 1) {
      throwIfAborted(options.signal);
      const step = steps[index];
      const startedAt = Date.now();
      try {
        const detail = await this.performStep(step, options);
        results.push({
          index,
          action: String(step.action ?? ''),
          ok: true,
          ms: Date.now() - startedAt,
          ...(typeof step.description === 'string' ? { description: step.description } : {}),
          ...(detail !== undefined && detail !== null ? { detail } : {}),
        });
      } catch (error) {
        results.push({
          index,
          action: String(step.action ?? ''),
          ok: false,
          ms: Date.now() - startedAt,
          ...(typeof step.description === 'string' ? { description: step.description } : {}),
          error: truncateText(errorMessage(error), 800),
        });
        if (options.stopOnError !== false) break;
      }
    }
    const page = await this.activePage();
    this.touch();
    return {
      results,
      url: page.url(),
      title: truncateText(await page.title().catch(() => ''), 300),
    };
  }

  /**
   * Execute one step after resolving its locator.
   * @param step - one step object.
   * @param options - caller signal and default timeout.
   * @returns optional step detail.
   */
  async performStep(step, options) {
    const page = await this.activePage();
    const timeout = clampNumber(step.timeoutMs, 100, 180000, options.timeoutMs ?? this.timeoutMs);
    const action = String(step.action ?? '');
    void timeout;
    switch (action) {
      case 'goto':
      case 'open':
      case 'navigate': {
        if (typeof step.url !== 'string' || step.url.trim() === '') throw new Error('goto 需要 url');
        const navigated = await this.navigate(step.url.trim(), { timeoutMs: timeout, waitUntil: step.waitUntil, signal: options.signal });
        return navigated;
      }
      case 'click':
      case 'dblclick': {
        const locator = this.locatorFor(page, step);
        await abortable(locator.click({
          timeout,
          button: normalizeButton(step.button),
          clickCount: action === 'dblclick' ? 2 : 1,
          force: step.force === true,
        }), options.signal);
        await page.waitForTimeout(120);
        return { url: page.url(), title: truncateText(await page.title().catch(() => ''), 200) };
      }
      case 'fill':
      case 'type': {
        const locator = this.locatorFor(page, step);
        await abortable(locator.fill(String(step.value ?? ''), { timeout }), options.signal);
        if (step.submit === true) {
          await abortable(locator.press('Enter', { timeout }), options.signal);
          await page.waitForTimeout(150);
        }
        return { value: String(step.value ?? '') };
      }
      case 'press': {
        const key = typeof step.key === 'string' && step.key !== '' ? step.key : 'Enter';
        if (typeof step.selector === 'string' && step.selector !== '') {
          await abortable(this.locatorFor(page, step).press(key, { timeout }), options.signal);
        } else {
          await abortable(page.keyboard.press(key), options.signal);
        }
        return { key };
      }
      case 'hover': {
        await abortable(this.locatorFor(page, step).hover({ timeout }), options.signal);
        return { hovered: true };
      }
      case 'scroll': {
        const deltaY = clampNumber(step.deltaY, -20000, 20000, 600);
        const deltaX = clampNumber(step.deltaX, -20000, 20000, 0);
        if (typeof step.selector === 'string' && step.selector !== '') {
          await abortable(this.locatorFor(page, step).scrollIntoViewIfNeeded({ timeout }), options.signal);
          return { scrolledTo: step.selector };
        }
        if (step.toBottom === true) {
          await abortable(page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)), options.signal);
          return { scrolledTo: 'bottom' };
        }
        if (step.toTop === true) {
          await abortable(page.evaluate(() => window.scrollTo(0, 0)), options.signal);
          return { scrolledTo: 'top' };
        }
        await abortable(page.evaluate((delta) => window.scrollBy(delta.x, delta.y), { x: deltaX, y: deltaY }), options.signal);
        return { deltaX, deltaY };
      }
      case 'select': {
        if (typeof step.value !== 'string') throw new Error('select 需要 value');
        const locator = this.locatorFor(page, step);
        await abortable(locator.selectOption(step.value, { timeout }), options.signal);
        return { value: step.value };
      }
      case 'check':
      case 'uncheck': {
        const locator = this.locatorFor(page, step);
        if (action === 'check') await abortable(locator.check({ timeout }), options.signal);
        else await abortable(locator.uncheck({ timeout }), options.signal);
        return { checked: action === 'check' };
      }
      case 'wait':
        return this.waitFor(step);
      case 'eval': {
        const evaluated = await this.evaluate(step.expression, { timeoutMs: timeout, signal: options.signal });
        return { result: evaluated.result, truncated: evaluated.truncated };
      }
      case 'assert':
      case 'expect': {
        const checks = await this.checkExpectations(step.expect ?? step, { timeoutMs: timeout });
        const failed = checks.filter((check) => check.ok !== true);
        if (failed.length > 0) {
          throw new Error('断言失败: ' + failed.map((check) => check.name + ' expected=' + JSON.stringify(check.expected) + ' actual=' + JSON.stringify(check.actual)).join('; '));
        }
        return { checks };
      }
      default:
        throw new Error('不支持的 action: ' + (action === '' ? '(missing)' : action));
    }
  }

  /**
   * Evaluate declarative expectations against the current page.
   * @param expect - expectation object from the tool call.
   * @param options - optional timeout (reserved for future waits).
   * @returns one row per check.
   */
  async checkExpectations(expect, options) {
    void options;
    const page = await this.activePage();
    const checks = [];
    const add = (name, expected, actual, ok) => checks.push({ name, expected, actual, ok: ok === true });
    if (typeof expect.title === 'string') {
      const title = await page.title().catch(() => '');
      add('title', expect.title, title, title.includes(expect.title));
    }
    if (typeof expect.urlContains === 'string') {
      const url = page.url();
      add('urlContains', expect.urlContains, url, url.includes(expect.urlContains));
    }
    if (typeof expect.text === 'string') {
      const found = await pageContainsText(page, expect.text);
      add('text', expect.text, found ? 'found' : 'not found', found);
    }
    if (Array.isArray(expect.text)) {
      for (const wanted of expect.text) {
        if (typeof wanted !== 'string') continue;
        const found = await pageContainsText(page, wanted);
        add('text', wanted, found ? 'found' : 'not found', found);
      }
    }
    if (typeof expect.selector === 'string') {
      const visible = await page.locator(expect.selector).first().isVisible().catch(() => false);
      add('selector visible', expect.selector, visible ? 'visible' : 'not visible', visible);
    }
    if (typeof expect.selectorCount === 'string') {
      const count = await page.locator(expect.selectorCount).count().catch(() => 0);
      add('selectorCount > 0', expect.selectorCount, String(count), count > 0);
    }
    if (typeof expect.value === 'string' && typeof expect.valueSelector === 'string') {
      const actual = await page.locator(expect.valueSelector).first().inputValue().catch(() => '');
      add('input value', expect.value, actual, String(actual) === expect.value);
    }
    return checks;
  }

  /**
   * Read diagnostics recorded after a watermark.
   * @param options - sinceSeq watermark and row cap.
   * @returns buffered diagnostics plus counters.
   */
  diagnostics(options) {
    const since = Number.isFinite(options?.sinceSeq) ? options.sinceSeq : 0;
    const cap = clampNumber(options?.limit, 1, DIAGNOSTICS_LIMIT, 50);
    const cut = (rows) => rows.filter((row) => row.seq > since).slice(-cap);
    const consoleErrors = this.console.filter((row) => row.level === 'error' && row.seq > since);
    const consoleWarnings = this.console.filter((row) => row.level === 'warning' && row.seq > since);
    return {
      sinceSeq: since,
      seq: this.seq,
      consoleErrors: consoleErrors.slice(-cap),
      consoleWarnings: consoleWarnings.slice(-cap),
      pageErrors: cut(this.pageErrors),
      failedRequests: cut(this.failedRequests),
      httpErrors: cut(this.httpErrors),
      dialogs: cut(this.dialogs),
      counts: {
        consoleErrors: consoleErrors.length,
        consoleWarnings: consoleWarnings.length,
        pageErrors: this.pageErrors.filter((row) => row.seq > since).length,
        failedRequests: this.failedRequests.filter((row) => row.seq > since).length,
        httpErrors: this.httpErrors.filter((row) => row.seq > since).length,
      },
    };
  }

  /**
   * Close the browser (or the persistent context) and drop the page reference.
   */
  async close() {
    if (this.closed) return;
    this.closed = true;
    const target = this.browser !== null ? this.browser : this.context;
    this.page = null;
    try {
      if (target !== null && target !== undefined && typeof target.close === 'function') {
        await withTimeout(target.close(), 10000);
      }
    } catch {
      // A killed browser or a hanging close must not block the tool result.
    }
  }
}
// @AI-End G7m4q 20261020 DSH
// @AI-Begin H9w3y 20261020 DSH
/**
 * Clamp one numeric value into a range, falling back when it is unusable.
 * @param value - candidate number.
 * @param min - inclusive lower bound.
 * @param max - inclusive upper bound.
 * @param fallback - value used when the candidate is not finite.
 * @returns the clamped integer.
 */
function clampNumber(value, min, max, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/**
 * Cut a string to a maximum length.
 * @param value - raw text.
 * @param max - maximum characters.
 * @returns the possibly truncated text.
 */
function truncateText(value, max) {
  const text = typeof value === 'string' ? value : String(value ?? '');
  return text.length > max ? text.slice(0, max) + '…(truncated)' : text;
}

/**
 * Reject when a promise exceeds the budget.
 * @param promise - in-flight work.
 * @param ms - budget in milliseconds.
 * @returns the promise result.
 */
function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('operation timed out after ' + ms + 'ms')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Normalize a goto wait strategy.
 * @param value - tool-provided strategy.
 * @returns one of the Playwright lifecycle names.
 */
function normalizeWaitUntil(value) {
  if (value === 'domcontentloaded' || value === 'networkidle' || value === 'commit') return value;
  return 'load';
}

/**
 * Normalize a mouse button name.
 * @param value - tool-provided button.
 * @returns a Playwright button name.
 */
function normalizeButton(value) {
  return value === 'right' || value === 'middle' ? value : 'left';
}

/**
 * Describe a console message location for diagnostics.
 * @param message - Playwright console message.
 * @returns a compact location object.
 */
function safeLocation(message) {
  try {
    const location = message.location();
    if (location === null || location === undefined) return { url: '', line: 0, column: 0 };
    return {
      url: truncateText(String(location.url ?? ''), 300),
      line: Number(location.lineNumber ?? 0),
      column: Number(location.columnNumber ?? 0),
    };
  } catch {
    return { url: '', line: 0, column: 0 };
  }
}

/**
 * Persist a PNG buffer, creating parent folders as needed.
 * @param target - absolute or relative destination path.
 * @param buffer - PNG bytes.
 * @returns the absolute saved path.
 */
async function savePng(target, buffer) {
  const absolute = path.resolve(target);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, buffer);
  return absolute;
}

/**
 * Serialize one evaluated page value for the model, bounded in size.
 * @param value - raw page result.
 * @returns the JSON value and whether it was truncated.
 */
function limitJson(value) {
  const max = 20000;
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    text = String(value);
  }
  if (text === undefined) return { value: null, truncated: false };
  if (text.length > max) return { value: text.slice(0, max) + '…(truncated)', truncated: true };
  try {
    return { value: JSON.parse(text), truncated: false };
  } catch {
    return { value: text, truncated: false };
  }
}

/**
 * Whether the page's visible text contains one expectation string.
 * @param page - active page.
 * @param text - expected substring.
 * @returns true when the text is present.
 */
async function pageContainsText(page, text) {
  try {
    const body = await page.locator('body').innerText({ timeout: 5000 });
    if (body.includes(text)) return true;
  } catch {
    // Fall through to the locator probe.
  }
  try {
    return await page.getByText(text).first().isVisible({ timeout: 2000 });
  } catch {
    return false;
  }
}

/**
 * Browser-context script that lists visible interactive elements with selectors.
 * Self-contained on purpose: Playwright serializes it into the page.
 * @returns page identity plus actionable elements.
 */
function collectInteractiveScript() {
  const isVisible = (el) => {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return rect.width > 1 && rect.height > 1 && style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.05;
  };
  const escapeCss = (value) => (window.CSS !== undefined && typeof window.CSS.escape === 'function'
    ? window.CSS.escape(String(value))
    : String(value).replace(/[^a-zA-Z0-9_-]/g, '\\$&'));
  const attributeSelector = (tag, attribute, value) => tag + '[' + attribute + '="' + String(value).replace(/"/g, '\\"') + '"]';
  const selectorOf = (el) => {
    if (el.id !== '') return '#' + escapeCss(el.id);
    const testId = el.getAttribute('data-testid') ?? el.getAttribute('data-test-id') ?? el.getAttribute('data-test');
    if (testId !== null && testId !== '') return '[data-testid="' + String(testId).replace(/"/g, '\\"') + '"]';
    const name = el.getAttribute('name');
    if (name !== null && name !== '') return attributeSelector(el.tagName.toLowerCase(), 'name', name);
    const aria = el.getAttribute('aria-label');
    if (aria !== null && aria !== '') return attributeSelector(el.tagName.toLowerCase(), 'aria-label', aria);
    const parts = [];
    let node = el;
    let depth = 0;
    while (node !== null && node.nodeType === 1 && depth < 4) {
      const parent = node.parentElement;
      if (parent === null) break;
      const index = Array.prototype.indexOf.call(parent.children, node) + 1;
      parts.unshift(node.tagName.toLowerCase() + ':nth-child(' + index + ')');
      node = parent;
      depth += 1;
    }
    return parts.join(' > ');
  };
  const nameOf = (el) => {
    const raw = el.getAttribute('aria-label') ?? el.getAttribute('placeholder') ?? el.getAttribute('title') ?? el.innerText ?? el.value ?? '';
    return String(raw).replace(/\s+/g, ' ').trim().slice(0, 80);
  };
  const items = [];
  const nodes = document.querySelectorAll('a, button, input, select, textarea, [role], [tabindex], [data-testid], [onclick]');
  for (const el of nodes) {
    if (items.length >= 200) break;
    if (!isVisible(el)) continue;
    const rect = el.getBoundingClientRect();
    items.push({
      role: el.getAttribute('role') ?? el.tagName.toLowerCase(),
      name: nameOf(el),
      tag: el.tagName.toLowerCase(),
      type: el.getAttribute('type') ?? '',
      id: el.id ?? '',
      selector: selectorOf(el),
      value: typeof el.value === 'string' ? el.value.slice(0, 80) : '',
      href: el.getAttribute('href') ?? '',
      disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true',
      rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
    });
  }
  return { title: document.title, url: window.location.href, items };
}

/**
 * Render collected interactive elements as compact model-facing lines.
 * @param items - rows from collectInteractiveScript.
 * @returns one line per element.
 */
function renderInteractive(items) {
  if (!Array.isArray(items) || items.length === 0) return '(没有发现可见的可交互元素)';
  const lines = [];
  for (const item of items) {
    const flags = [];
    if (item.disabled === true) flags.push('disabled');
    if (item.type !== '') flags.push('type=' + item.type);
    if (item.href !== '') flags.push('href=' + item.href);
    if (item.value !== '') flags.push('value=' + item.value);
    lines.push(
      '- [' + item.role + '] "' + String(item.name).replace(/"/g, '') + '"'
      + ' | selector=' + item.selector
      + (flags.length > 0 ? ' | ' + flags.join(' ') : '')
      + ' | @' + item.rect.x + ',' + item.rect.y,
    );
  }
  return lines.join('\n');
}
// @AI-End H9w3y 20261020 DSH
