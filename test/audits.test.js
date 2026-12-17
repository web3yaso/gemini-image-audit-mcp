import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Audits } from '../src/audits.js';
import { fixture, provider } from '../src/provider.js';
import { inspect } from '../src/inspect.js';
import { bindingEvidence } from '../src/evidence.js';

const model = 'custom-banana',
  secret = 'local-test-value',
  signature = 'AY89-test-only';
const bytes = await fixture('source.png');
const image = bytes.toString('base64');
const generate = (signed = true) =>
  Response.json({
    candidates: [
      {
        content: {
          parts: [
            {
              inlineData: { mimeType: 'image/png', data: image },
              ...(signed ? { thoughtSignature: signature } : {}),
            },
          ],
        },
      },
    ],
    createTime: '2026-01-01T00:00:00Z',
    responseId: secret,
    usageMetadata: {
      trafficType: 'ON_DEMAND',
      thoughtsTokenCount: 0,
      candidatesTokensDetails: [{ modality: 'IMAGE', tokenCount: 88 }],
    },
  });
function setup(t, send, compat = false) {
  const dir = mkdtempSync(join(tmpdir(), 'gemini-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = {
    GEMINI_API_KEY: secret,
    GEMINI_BASE_URL: 'https://example.invalid',
    GEMINI_PROTOCOL: compat ? 'openai' : 'gemini',
    GEMINI_REPORT_DIR: dir,
    GEMINI_INPUT_DIR: dir,
  };
  const calls = [];
  const audits = new Audits(env, async (url, options) => {
    if (!options.method)
      return Response.json(
        compat ? { data: [{ id: model }] } : { models: [{ name: 'models/' + model }] },
      );
    calls.push({ url, options });
    return send(url, options);
  });
  return { dir, calls, audits };
}
async function run(audits, cases, resolution) {
  const { id } = await audits.start({ model, cases, resolution });
  await audits.active.done;
  return audits.get(id);
}

test('native G1–G7, signature replay, no raw secrets, manual hash binding', async (t) => {
  const { audits, calls, dir } = setup(t, () => generate());
  const r = await run(audits, ['G7', 'G6', 'G5', 'G4', 'G3', 'G2', 'G1'], '4K');
  assert.equal(r.summary.images, 7);
  assert.equal(r.summary.synthIdUnverified, 7);
  assert.equal(r.summary.googleBoundTrusted, 0);
  assert.equal(r.results[0].evidence.response.output_image_tokens, 88);
  assert.equal(r.results[0].evidence.response.thoughts_tokens, 0);
  const bodies = calls.map((c) => JSON.parse(c.options.body));
  assert.equal(bodies[2].contents[0].parts.length, 3);
  assert.equal(bodies[4].contents[1].parts[0].thoughtSignature, signature);
  assert.equal(bodies[5].generationConfig.imageConfig.aspectRatio, '1:4');
  assert.equal(bodies[6].generationConfig.imageConfig.imageSize, '2K');
  assert.equal(bodies[0].generationConfig.imageConfig.imageSize, '4K');
  const saved = readFileSync(join(dir, r.id, 'report.json'), 'utf8');
  for (const raw of [secret, signature, image]) assert(!saved.includes(raw));
  const input = {
    id: r.id,
    caseId: 'G1',
    status: 'detected',
    digest: r.results[0].evidence.file.sha256,
  };
  assert.throws(() => audits.record({ ...input, digest: '0'.repeat(64) }));
  assert.equal(audits.record(input).summary.synthIdGoogleReported, 1);
  writeFileSync(r.results[0].path, 'changed');
  assert.throws(() => audits.record(input));
});
test('missing signature skips G5 and never resends', async (t) => {
  const { audits, calls } = setup(t, () => generate(false));
  const r = await run(audits, ['G4', 'G5']);
  assert.equal(calls.length, 1);
  assert.equal(r.results[1].status, 'skipped');
});
test('reject invalid, duplicate and unavailable cases before paid requests', async (t) => {
  const { audits, calls } = setup(t, () => generate());
  for (const args of [{ model: 'unknown' }, { model, cases: ['G5'] }, { model, cases: ['G1', 'G1'] }]) {
    await assert.rejects(audits.start(args));
  }
  assert.equal(calls.length, 0);
});
test('compatible edits use multipart with no third-party downloads', async (t) => {
  const { audits, calls } = setup(
    t,
    (url) =>
      Response.json({
        data: [url.endsWith('/edits') ? { b64_json: image } : { url: 'https://cdn.invalid/a' }],
      }),
    true,
  );
  await assert.rejects(audits.start({ model, cases: ['G4', 'G5'] }));
  const r = await run(audits, ['G1', 'G2', 'G3']);
  assert.equal(calls.length, 3);
  assert.equal(r.summary.images, 2);
  assert.equal(calls[2].options.body.getAll('image[]').length, 2);
  assert.equal(calls[2].options.headers.Authorization, 'Bearer ' + secret);
  assert.equal(r.results[1].evidence.response.status, 'compatibility_wrapper');
});
test('stop on rate limiting without leaking response', async (t) => {
  const { audits, calls } = setup(t, () => new Response(secret, { status: 429 }));
  const r = await run(audits, ['G1', 'G4']);
  assert.equal(calls.length, 1);
  assert.equal(r.results[0].error, 'HTTP 429');
  assert.equal(r.status, 'stopped');
});
test('cancellation and one active job per process', async (t) => {
  const { audits, calls } = setup(
    t,
    (_, opts) =>
      new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(new Error()))),
  );
  const { id } = await audits.start({ model, cases: ['G4', 'G6'] });
  await assert.rejects(audits.start({ model }));
  const done = audits.active.done;
  audits.stop(id);
  await done;
  assert.equal(audits.get(id).status, 'cancelled');
  assert.equal(calls.length, 1);
});
test('inspect PNG JPEG WebP locally, unsigned is never trusted', async () => {
  for (const format of ['png', 'jpeg', 'webp']) {
    const result = await inspect(await sharp(bytes).toFormat(format).toBuffer());
    assert.equal(result.file.status, 'not_found');
    assert.equal(result.file.googleSigner, false);
    assert.equal(result.synthId.status, 'not_checked');
  }
  assert.equal(
    bindingEvidence({ status: 'present', signature: { issuer: 'Google LLC' } }).googleSigner,
    false,
  );
});
test('configured directory boundary and HTTPS', async (t) => {
  const { audits, dir } = setup(t);
  symlinkSync(resolve('package.json'), join(dir, 'other.png'));
  await assert.rejects(audits.local('other.png'));
  await assert.rejects(audits.local('../other.png'));
  assert.throws(() => provider({ GEMINI_API_KEY: secret, GEMINI_BASE_URL: 'http://example.invalid' }));
});
test('real stdio MCP handshake and local inspection without credentials', async (t) => {
  const { dir } = setup(t);
  writeFileSync(join(dir, 'sample.png'), bytes);
  const client = new Client({ name: 'test', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve('src/server.js')],
    env: { GEMINI_INPUT_DIR: dir },
  });
  await client.connect(transport);
  t.after(() => client.close());
  assert.equal((await client.listTools()).tools.length, 7);
  const output = await client.callTool({ name: 'inspect_image', arguments: { name: 'sample.png' } });
  assert.equal(JSON.parse(output.content[0].text).width, 512);
  assert.equal((await client.callTool({ name: 'list_models', arguments: {} })).isError, true);
});
test('native discovery follows pagination and filters unsupported methods', async () => {
  const audits = new Audits({ GEMINI_API_KEY: secret }, async (url) =>
    Response.json(
      url.includes('pageToken=next')
        ? {
            models: [
              { name: 'models/custom-id' },
              { name: 'models/not-for-generation', supportedGenerationMethods: ['embedContent'] },
            ],
          }
        : { models: [{ name: 'models/first-id' }], nextPageToken: 'next' },
    ),
  );
  assert.deepEqual((await audits.models()).models, ['first-id', 'custom-id']);
});
test('same-origin download uses no vendor authorization', async (t) => {
  const { audits } = setup(
    t,
    () => Response.json({ data: [{ url: 'https://example.invalid/out.png' }] }),
    true,
  );
  const original = audits.fetcher;
  audits.fetcher = async (url, options) => {
    if (url instanceof URL) {
      assert.equal(options.headers, undefined);
      assert.equal(options.redirect, 'error');
      return new Response(bytes);
    }
    return original(url, options);
  };
  assert.equal((await run(audits)).summary.images, 1);
});
