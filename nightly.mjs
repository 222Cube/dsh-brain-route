#!/usr/bin/env node
// v0.6.3 — nightly local review (no model call):
// shallow/deep lessons + decayed strength + similar-shallow merge proposals,
// region health, candidate taxonomy and validation, rendered as JSON + a read-only HTML page.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorkspaceTaxonomy } from './lib/router.js';
import { loadLessons, deepLessons, shallowClusters, strengthAt } from './lib/lessons.js';
import { loadSessionStates, regionHealth } from './lib/region-health.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

export function buildNightlyReport(workspace, now = Date.now()) {
  const br = path.join(workspace, '.brain-route');
  const taxonomy = loadWorkspaceTaxonomy(workspace);
  const lessons = loadLessons(workspace);
  const states = loadSessionStates(workspace);
  const types = readJson(path.join(br, 'session-types.json'));
  const candidate = readJson(path.join(br, 'taxonomy.candidate.named.json')) || readJson(path.join(br, 'taxonomy.candidate.json'));
  const validation = readJson(path.join(br, 'taxonomy-validation.json'));
  const health = regionHealth(taxonomy, states, now);
  return {
    generatedAt: new Date(now).toISOString(), plugin: 'dsh-brain-route', version: '0.6.3',
    sessionTypes: types?.counts || null,
    candidate: candidate ? { stats: candidate.stats, regions: (candidate.regions || []).map((r) => ({ id: r.id, title: r.title, size: r.size, keywords: r.keywords || [] })) } : null,
    validation: validation?.overall || null,
    lessons: {
      deep: deepLessons(lessons).map((l) => ({ id: l.id, text: l.text, strength: l.strength, occurrences: l.occurrences })),
      shallow: lessons.filter((l) => l.tier === 'shallow').map((l) => ({ id: l.id, text: l.text, strength: Math.round(strengthAt(l, now) * 100) / 100, occurrences: l.occurrences })),
      mergeCandidates: shallowClusters(lessons, now),
    },
    regionHealth: health.regions,
    feedbackCount: states.reduce((s, x) => s + (Array.isArray(x.feedback) ? x.feedback.length : 0), 0),
  };
}

export function renderNightlyHtml(r) {
  const rows = (arr) => arr.map((x) => `<tr>${x.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('\n');
  const healthRows = r.regionHealth.map((x) => `<tr><td>${esc(x.title || x.id)}</td><td>${x.hits}</td><td>${x.vitality}</td><td>${esc(x.status)}</td><td>${esc(x.lastUsedAt ? new Date(x.lastUsedAt).toLocaleString() : '—')}</td></tr>`).join('\n');
  const candRows = (r.candidate?.regions || []).map((x) => `<tr><td>${esc(x.id)}</td><td>${esc(x.title)}</td><td>${x.size ?? ''}</td><td>${esc((x.keywords || []).slice(0, 8).join(', '))}</td></tr>`).join('\n');
  const deep = (r.lessons.deep || []).map((x) => `<li>${esc(x.text)}</li>`).join('\n') || '<li>（暂无）</li>';
  const shallow = (r.lessons.shallow || []).map((x) => `<li>[${x.strength}] ${esc(x.text)}</li>`).join('\n') || '<li>（暂无）</li>';
  const merges = (r.lessons.mergeCandidates || []).map((g) => `<li>${g.count} 条，总强度 ${g.totalStrength}：${esc(g.texts.join(' / '))}</li>`).join('\n') || '<li>（暂无）</li>';
  const st = r.sessionTypes || {};
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>上下文预处理 · 夜报</title>
<style>body{font-family:system-ui,"Microsoft YaHei",sans-serif;max-width:980px;margin:30px auto;line-height:1.6;color:#17232c}h1{margin-bottom:4px}.muted{color:#65747d}table{border-collapse:collapse;width:100%;margin:8px 0 20px}td,th{border:1px solid #cbd5dc;padding:5px 8px;text-align:left}th{background:#eef5f8}code{background:#eef5f8;padding:1px 3px}</style>
<h1>上下文预处理 · 夜报</h1><div class="muted">${esc(r.generatedAt)} · v${esc(r.version)} · 只读本地生成，不调模型</div>
<h2>会话 / 候选 / 验证</h2><p>会话形态：${esc(JSON.stringify(st))}　验证覆盖：${esc(r.validation ? (r.validation.coverage * 100).toFixed(1) + '%' : '—')}（${esc(r.validation ? r.validation.labeled + '/' + r.validation.total : '')}，非准确率）</p>
<h3>候选区域</h3><table><tr><th>id</th><th>title</th><th>size</th><th>keywords</th></tr>${candRows}</table>
<h2>分区活力</h2><table><tr><th>区</th><th>hits</th><th>vitality</th><th>status</th><th>lastUsedAt</th></tr>${healthRows}</table>
<h2>教训</h2><h3>深（会注入）</h3><ul>${deep}</ul><h3>浅（不注入）</h3><ul>${shallow}</ul><h3>相似浅教训合并候选</h3><ul>${merges}</ul>
<p class="muted">feedback: ${r.feedbackCount} 条 · 到这里只是夜报，不改 taxonomy。</p></html>`;
}

function main() {
  const arg = (name) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
  const workspace = path.resolve(arg('--workspace') || process.cwd());
  const now = Date.now();
  const report = buildNightlyReport(workspace, now);
  const outDir = path.join(workspace, '.brain-route');
  const jsonFile = path.join(outDir, 'nightly-report.json');
  const htmlFile = path.join(outDir, 'nightly-report.html');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(jsonFile, JSON.stringify(report, null, 1), 'utf8');
  fs.writeFileSync(htmlFile, renderNightlyHtml(report), 'utf8');
  console.log(`nightly json: ${jsonFile}`);
  console.log(`nightly html: ${htmlFile}`);
  console.log(`deep ${report.lessons.deep.length} | shallow ${report.lessons.shallow.length} | merge candidates ${report.lessons.mergeCandidates.length} | feedback ${report.feedbackCount}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
