/**
 * Markdown verification reports for the dsh-browser-verify bundle.
 *
 * A report is the durable artifact of one one-key verification: what was
 * checked, what passed, which console/page/network problems the run observed,
 * and where the screenshots live.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

// @AI-Begin L6f9a 20261020 DSH
/**
 * Format one timestamp as yyyy-MM-dd HH:mm:ss in local time.
 * @param timeMs - epoch milliseconds.
 * @returns the formatted timestamp.
 */
function formatTime(timeMs) {
  const value = new Date(timeMs);
  const pad = (input) => String(input).padStart(2, '0');
  return value.getFullYear() + '-' + pad(value.getMonth() + 1) + '-' + pad(value.getDate())
    + ' ' + pad(value.getHours()) + ':' + pad(value.getMinutes()) + ':' + pad(value.getSeconds());
}

/**
 * Build the Markdown report for one verification run.
 * @param run - verification snapshot collected by the tool.
 * @returns the Markdown document.
 */
export function buildReport(run) {
  const lines = [];
  lines.push('# 浏览器验证报告');
  lines.push('');
  lines.push('- 时间：' + formatTime(run.startedAt));
  lines.push('- 目标：' + run.url);
  lines.push('- 标题：' + (run.title === '' ? '(空)' : run.title));
  lines.push('- 结论：' + (run.ok ? '✅ 通过' : '❌ 未通过'));
  lines.push('- 浏览器：' + (run.browser?.headless === true ? 'headless ' : '有头 ') + (run.browser?.executablePath ?? ''));
  lines.push('- 耗时：' + Math.round(run.durationMs) + ' ms');
  lines.push('');
  lines.push('## 期望校验');
  lines.push('');
  if (Array.isArray(run.checks) && run.checks.length > 0) {
    lines.push('| 检查 | 期望 | 实际 | 结果 |');
    lines.push('| --- | --- | --- | --- |');
    for (const check of run.checks) {
      lines.push('| ' + check.name + ' | ' + stringifyCell(check.expected) + ' | ' + stringifyCell(check.actual) + ' | ' + (check.ok ? '通过' : '失败') + ' |');
    }
  } else {
    lines.push('(本次没有声明期望项)');
  }
  lines.push('');
  lines.push('## 操作步骤');
  lines.push('');
  if (Array.isArray(run.steps) && run.steps.length > 0) {
    lines.push('| # | action | 结果 | 耗时 | 说明 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const step of run.steps) {
      lines.push('| ' + step.index + ' | ' + step.action + ' | ' + (step.ok ? '通过' : '失败') + ' | ' + step.ms + ' ms | ' + stringifyCell(step.error ?? step.description ?? '') + ' |');
    }
  } else {
    lines.push('(本次没有执行交互步骤)');
  }
  lines.push('');
  lines.push('## 运行时诊断');
  lines.push('');
  appendDiagnostics(lines, '控制台错误', run.diagnostics?.consoleErrors, (row) => row.level + ': ' + row.text + (row.location?.url ? ' (' + row.location.url + ':' + row.location.line + ')' : ''));
  appendDiagnostics(lines, '页面未捕获异常', run.diagnostics?.pageErrors, (row) => row.message);
  appendDiagnostics(lines, '失败请求', run.diagnostics?.failedRequests, (row) => row.method + ' ' + row.url + ' — ' + row.error);
  appendDiagnostics(lines, 'HTTP 4xx/5xx', run.diagnostics?.httpErrors, (row) => row.status + ' ' + row.method + ' ' + row.url);
  appendDiagnostics(lines, '浏览器对话框', run.diagnostics?.dialogs, (row) => row.type + ': ' + row.message + '（已自动关闭）');
  lines.push('## 截图');
  lines.push('');
  if (Array.isArray(run.screenshots) && run.screenshots.length > 0) {
    for (const shot of run.screenshots) {
      lines.push('- ' + (shot.kind ?? 'screenshot') + '：' + (shot.path ?? '(未落盘)'));
    }
  } else {
    lines.push('(本次没有截图)');
  }
  lines.push('');
  return lines.join('\n');
}

/**
 * Append one diagnostics section when the buffer is non-empty.
 * @param lines - report lines being built.
 * @param title - section title.
 * @param rows - diagnostics rows.
 * @param format - row formatter.
 */
function appendDiagnostics(lines, title, rows, format) {
  const list = Array.isArray(rows) ? rows : [];
  lines.push('### ' + title + '（' + list.length + '）');
  lines.push('');
  if (list.length === 0) {
    lines.push('无');
  } else {
    for (const row of list) lines.push('- ' + format(row));
  }
  lines.push('');
}

/**
 * Render one table cell without breaking the Markdown table.
 * @param value - cell value.
 * @returns a single-line cell.
 */
function stringifyCell(value) {
  if (value === undefined || value === null) return '';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').slice(0, 300);
}
// @AI-End L6f9a 20261020 DSH

// @AI-Begin M8h2b 20261020 DSH
/**
 * Write one report file, creating its folder first.
 * @param reportPath - absolute destination path.
 * @param markdown - report body.
 * @returns the absolute written path.
 */
export async function writeReport(reportPath, markdown) {
  const absolute = path.resolve(reportPath);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, markdown, 'utf8');
  return absolute;
}
// @AI-End M8h2b 20261020 DSH
