/**
 * Supervised development server for one-key verification.
 *
 * The supervisor starts a project command (for example npm run dev), keeps the
 * last log lines for failure diagnosis, waits until the target URL answers, and
 * kills the whole process tree on stop. It is optional: verification works
 * against any URL that already responds.
 */

import { spawn } from 'node:child_process';

// @AI-Begin J2c5v 20261020 DSH
/** Maximum retained log lines, so a noisy server cannot grow memory. */
const MAX_LOG_LINES = 300;

/** Probe interval while waiting for a server to answer. */
const POLL_INTERVAL_MS = 400;

/**
 * Probe one URL: any HTTP response (even 404/500) means the server is listening.
 * @param url - target URL.
 * @param timeoutMs - per-probe timeout.
 * @returns whether the server answered.
 */
export async function probeUrl(url, timeoutMs) {
  try {
    await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(Math.max(500, timeoutMs)),
    });
    return true;
  } catch (error) {
    const code = error !== null && typeof error === 'object' ? String(error.cause?.code ?? error.name ?? '') : '';
    if (code.includes('ABORT')) return false;
    return false;
  }
}
// @AI-End J2c5v 20261020 DSH

// @AI-Begin K4d7z 20261020 DSH
/**
 * One supervised child process serving the project under test.
 */
export class DevServer {
  /**
   * @param options - command, working directory, target URL, readiness budget.
   */
  constructor(options) {
    this.command = options.command;
    this.cwd = options.cwd ?? process.cwd();
    this.url = options.url ?? '';
    this.readyTimeoutMs = Number.isFinite(options.readyTimeoutMs) ? options.readyTimeoutMs : 60000;
    this.child = null;
    this.lines = [];
    this.exitCode = null;
    this.startedAt = 0;
    this.ready = false;
  }

  /**
   * Spawn the server command through the platform shell.
   * @returns this supervisor.
   */
  start() {
    if (this.child !== null) return this;
    const isWindows = process.platform === 'win32';
    const child = isWindows
      ? spawn('cmd.exe', ['/d', '/s', '/c', this.command], {
        cwd: this.cwd,
        env: process.env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      : spawn('sh', ['-c', this.command], {
        cwd: this.cwd,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    this.child = child;
    this.startedAt = Date.now();
    const capture = (chunk) => {
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        if (line.trim() === '') continue;
        this.lines.push(line.slice(0, 500));
      }
      if (this.lines.length > MAX_LOG_LINES) this.lines.splice(0, this.lines.length - MAX_LOG_LINES);
    };
    child.stdout.on('data', capture);
    child.stderr.on('data', capture);
    child.on('exit', (code) => {
      this.exitCode = typeof code === 'number' ? code : null;
      this.ready = false;
    });
    child.on('error', (error) => {
      this.lines.push('spawn error: ' + (error instanceof Error ? error.message : String(error)));
      this.exitCode = -1;
    });
    return this;
  }

  /**
   * Wait until the target URL answers or the budget runs out.
   * @returns readiness record (ready flag, elapsed time, log tail).
   */
  async waitForReady() {
    if (this.url === '') return { ready: false, reason: 'no-url', elapsedMs: 0, logTail: this.tail() };
    const startedAt = Date.now();
    while (Date.now() - startedAt < this.readyTimeoutMs) {
      if (this.exitCode !== null) {
        return { ready: false, reason: 'exited', exitCode: this.exitCode, elapsedMs: Date.now() - startedAt, logTail: this.tail() };
      }
      if (await probeUrl(this.url, 2500)) {
        this.ready = true;
        return { ready: true, elapsedMs: Date.now() - startedAt, logTail: this.tail() };
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
    return { ready: false, reason: 'timeout', elapsedMs: Date.now() - startedAt, logTail: this.tail() };
  }

  /**
   * Last server log lines for diagnostics.
   * @param count - maximum lines.
   * @returns the tail as one string.
   */
  tail(count) {
    const limit = Number.isFinite(count) ? count : 30;
    return this.lines.slice(-limit).join('\n');
  }

  /**
   * Kill the whole process tree (Windows children included) and settle.
   * @returns whether a live process was signalled.
   */
  async stop() {
    const child = this.child;
    if (child === null || this.exitCode !== null) return false;
    const pid = child.pid;
    this.child = null;
    if (typeof pid !== 'number') return false;
    try {
      if (process.platform === 'win32') {
        await new Promise((resolve) => {
          const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          killer.on('exit', () => resolve(undefined));
          killer.on('error', () => resolve(undefined));
        });
      } else {
        try {
          process.kill(-pid, 'SIGTERM');
        } catch {
          process.kill(pid, 'SIGTERM');
        }
      }
    } catch {
      // Already gone.
    }
    return true;
  }
}
// @AI-End K4d7z 20261020 DSH
