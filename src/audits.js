import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, renameSync, readFileSync, statSync, realpathSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { homedir } from 'node:os';
import { GEMINI_CASES, geminiModelId } from './catalog.js';
import { listGeminiModels, runGeminiCase } from './suite.js';
import { inspect } from './inspect.js';
import { MAX_IMAGE, sha256 } from './images.js';
import { provider } from './provider.js';
import { anchors } from './trust.js';

export function summary(results) {
  const images = results.filter((r) => r.evidence?.file);
  const count = (fn) => images.filter((r) => fn(r.evidence)).length;
  return {
    completed: results.length,
    images: images.length,
    failed: results.filter((r) => r.status === 'fail').length,
    skipped: results.filter((r) => r.status === 'skipped').length,
    googleBoundTrusted: count((e) => e.file.googleSigner),
    starCandidates: count((e) => e.visibleStar.status === 'candidate'),
    starInconclusive: count((e) => ['uncertain', 'unreadable'].includes(e.visibleStar.status)),
    dimensionMismatches: count((e) => e.dimensions.status === 'mismatch'),
    synthIdUnverified: count((e) => e.synthId.status === 'not_checked'),
    synthIdGoogleReported: count((e) => e.synthId.status === 'detected'),
    route: 'unverified',
  };
}

export class Audits {
  constructor(env = process.env, fetcher = fetch) {
    this.env = env;
    this.fetcher = fetcher;
    this.root = resolve(env.GEMINI_REPORT_DIR || join(homedir(), '.gemini-image-audit'));
  }
  async models(target) {
    try {
      return await listGeminiModels(provider(this.env), this.fetcher, target);
    } catch (e) {
      if (/^(HTTP \d{3}$|请|模型清单|GEMINI_)/.test(e.message)) throw e;
      throw new Error('模型清单获取失败，请检查协议、连接与配置');
    }
  }
  persist(report) {
    const dir = join(this.root, report.id);
    report.summary = summary(report.results);
    const temp = join(dir, randomUUID() + '.tmp');
    writeFileSync(temp, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 });
    renameSync(temp, join(dir, 'report.json'));
  }
  get(id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('无效任务编号');
    const report = JSON.parse(readFileSync(join(this.root, id, 'report.json'), 'utf8'));
    if (report.status === 'running' && this.active?.id !== id)
      report.status = 'running_elsewhere_or_interrupted';
    return report;
  }
  async start({ model, cases = ['G4'], resolution = 'auto' }) {
    if (this.active) throw new Error('已有任务运行中');
    if (!geminiModelId(model)) throw new Error('模型名称无效');
    const ordered = GEMINI_CASES.filter((c) => cases.includes(c.id)).map((c) => c.id);
    if (!ordered.length || ordered.length !== cases.length) throw new Error('用例无效或重复');
    const config = provider(this.env);
    if (ordered.includes('G5') && (!ordered.includes('G4') || config.protocol !== 'gemini'))
      throw new Error('G5 需要原生协议和同批 G4');
    const id = randomUUID(),
      controller = new AbortController();
    this.active = { id, controller };
    try {
      const trustConfigured = Boolean(anchors());
      const { models } = await this.models(model);
      if (!models.includes(model)) throw new Error('模型未在当前 Key 的清单中确认，未发出生图请求');
      const dir = join(this.root, id);
      mkdirSync(this.root, { recursive: true, mode: 0o700 });
      mkdirSync(dir, { mode: 0o700 });
      const report = {
        id,
        model,
        protocol: config.protocol,
        cases: ordered,
        resolution,
        trustConfigured,
        startedAt: new Date().toISOString(),
        status: 'running',
        results: [],
      };
      this.persist(report);
      this.active.done = this.run(report, config, dir, controller.signal)
        .catch(() => {
          report.status = 'storage_error';
          try {
            this.persist(report);
          } catch {
            /* The last atomic checkpoint is still readable. */
          }
        })
        .finally(() => {
          this.active = null;
        });
      return {
        id,
        status: 'running',
        maxRequests: ordered.length,
        trustConfigured,
        report: join(dir, 'report.json'),
      };
    } catch (e) {
      this.active = null;
      throw e;
    }
  }
  async run(report, config, dir, signal) {
    const conversation = {};
    for (const caseId of report.cases) {
      if (signal.aborted) break;
      const saveImage = async (bytes, ext) => {
        const inspection = await inspect(bytes);
        const path = join(dir, caseId + '.' + ext);
        writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
        return { path, ...inspection };
      };
      const result = await runGeminiCase(
        { model: report.model, resolution: report.resolution, caseId },
        {
          ...config,
          fetcher: this.fetcher,
          conversation,
          saveImage,
          signal: AbortSignal.any([signal, AbortSignal.timeout(240000)]),
        },
      );
      report.results.push(result);
      this.persist(report);
      if (/^HTTP (401|403|429)$/.test(result.error || '')) {
        report.status = 'stopped';
        break;
      }
    }
    if (report.status === 'running') report.status = signal.aborted ? 'cancelled' : 'completed';
    report.finishedAt = new Date().toISOString();
    this.persist(report);
  }
  stop(id) {
    if (this.active?.id !== id) throw new Error('当前进程没有此运行中任务');
    this.active.controller.abort();
    return { id, status: 'stopping' };
  }
  record({ id, caseId, digest, status }) {
    const report = this.get(id);
    if (!['completed', 'cancelled', 'stopped'].includes(report.status))
      throw new Error('仅能更新已结束的任务');
    const result = report.results.find((r) => r.caseId === caseId);
    if (
      !result?.path ||
      result.evidence.file.sha256 !== digest ||
      sha256(readFileSync(result.path)) !== digest
    )
      throw new Error('原图与摘要不匹配');
    result.evidence.synthId = { status, source: 'manual', recordedAt: new Date().toISOString() };
    this.persist(report);
    return { id, caseId, synthId: result.evidence.synthId, summary: report.summary };
  }
  async local(name) {
    if (!this.env.GEMINI_INPUT_DIR) throw new Error('请配置 GEMINI_INPUT_DIR');
    const root = realpathSync(this.env.GEMINI_INPUT_DIR);
    if (!/^[^/\\]+\.(jpg|jpeg|png|webp)$/i.test(name)) throw new Error('文件名无效');
    const path = realpathSync(join(root, name));
    const stat = statSync(path);
    if (dirname(path) !== root || !stat.isFile() || stat.size > MAX_IMAGE)
      throw new Error('文件位于目录外或大小超限');
    return inspect(readFileSync(path));
  }
}
