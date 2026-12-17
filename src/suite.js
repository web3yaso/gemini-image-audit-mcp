import { randomBytes } from 'node:crypto';
import { GEMINI_CASES, geminiModelId, geminiSpec } from './catalog.js';
import { responseEvidence, checkDimensions } from './evidence.js';
import { fixture, readUpstreamJson, clean } from './provider.js';
import { decodeImage, imageType, sha256, readLimited, MAX_IMAGE } from './images.js';

const headersFor = ({ secret, authType }) =>
  authType === 'bearer' ? { Authorization: `Bearer ${secret}` } : { 'x-goog-api-key': secret };
export async function listGeminiModels(provider, fetcher = fetch, target) {
  const native = provider.protocol === 'gemini',
    signal = AbortSignal.timeout(60000);
  const available = new Set(),
    seenPages = new Set();
  let token,
    incomplete = false;
  for (let page = 0; page < 10; page++) {
    const url = new URL(provider.baseUrl + '/models');
    if (token) url.searchParams.set('pageToken', token);
    const response = await fetcher(url.href, {
      headers: headersFor(provider),
      signal,
      redirect: 'error',
    });
    const data = await readUpstreamJson(response);
    if (!response.ok || data.error) throw new Error('模型清单 HTTP ' + response.status);
    const items = native ? data.models : data.data;
    if (!Array.isArray(items)) throw new Error('模型清单响应结构不匹配所选协议');
    for (const item of items) {
      const id = native
        ? typeof item?.name === 'string'
          ? item.name.replace(/^models\//, '')
          : null
        : item?.id;
      const methods = item?.supportedGenerationMethods ?? item?.supported_generation_methods;
      if (
        !geminiModelId(id) ||
        id.includes(provider.secret) ||
        (native && Array.isArray(methods) && !methods.includes('generateContent'))
      )
        continue;
      available.add(id);
      if (available.size > 5000) throw new Error('模型清单过大');
    }
    token = native ? data.nextPageToken : undefined;
    incomplete = Boolean(token || data.has_more);
    if (!token || available.has(target)) break;
    if (typeof token !== 'string' || token.length > 2048 || seenPages.has(token))
      throw new Error('模型清单分页标识无效');
    seenPages.add(token);
  }
  return { models: [...available], incomplete };
}

export async function runGeminiCase(
  input,
  { secret, baseUrl, protocol, authType, fetcher = fetch, signal, saveImage, conversation },
) {
  const c = GEMINI_CASES.find((c) => c.id === input.caseId);
  if (!c || !geminiModelId(input.model)) throw new Error('Gemini 测试配置无效');
  const started = Date.now(),
    native = protocol === 'gemini';
  const endpoint = native
    ? `${baseUrl}/models/${encodeURIComponent(input.model)}:generateContent`
    : `${baseUrl}/images/${c.images.length ? 'edits' : 'generations'}`;
  const result = {
    caseId: c.id,
    name: c.name,
    status: 'fail',
    apiStatus: 'fail',
    requestSent: false,
    protocol,
  };
  const spec = geminiSpec(c, input.resolution);
  const evidence = (result.evidence = {
    route: 'unverified',
    startedAt: new Date(started).toISOString(),
  });
  if (c.id === 'G5' && (!native || !conversation?.history)) {
    return {
      ...result,
      status: 'skipped',
      apiStatus: 'skipped',
      error: 'G4 没有可回传的原生签名或未成功出图，本项未发送。',
    };
  }
  let data, contents;
  try {
    let prompt = c.prompt;
    if (c.id === 'G4') {
      evidence.challenge = 'LAB-' + randomBytes(8).toString('hex').toUpperCase();
      prompt += ' Print this exact reference code under MORNING on the card: ' + evidence.challenge;
    }
    let body, contentType;
    const assets = await Promise.all(
      c.images.map(async (name) => ({ name, buffer: await fixture(name) })),
    );
    if (native) {
      signal?.throwIfAborted();
      const user = {
        role: 'user',
        parts: [
          { text: prompt },
          ...assets.map((a) => ({
            inlineData: { mimeType: 'image/png', data: a.buffer.toString('base64') },
          })),
        ],
      };
      contents = c.id === 'G5' ? [...conversation.history, user] : [user];
      if (c.id === 'G5') {
        evidence.followUp = { historyIncluded: true, sourceImageSha256: conversation.sourceImageSha256 };
        delete conversation.history;
      }
      const payload = {
        contents,
        generationConfig: {
          responseModalities: ['TEXT', 'IMAGE'],
          imageConfig: {
            aspectRatio: spec.aspectRatio,
            ...(spec.resolution !== 'auto' ? { imageSize: spec.resolution } : {}),
          },
        },
      };
      body = JSON.stringify(payload);
      contentType = 'application/json';
    } else {
      const params = {
        model: input.model,
        prompt,
        n: 1,
        ...(spec.size !== 'auto' ? { size: spec.size } : {}),
      };
      if (assets.length) {
        body = new FormData();
        for (const [k, v] of Object.entries(params)) body.set(k, String(v));
        for (const a of assets)
          body.append('image[]', new Blob([a.buffer], { type: 'image/png' }), a.name);
      } else {
        body = JSON.stringify(params);
        contentType = 'application/json';
      }
    }
    result.request = {
      model: input.model,
      ...spec,
      promptSha256: sha256(prompt),
      referenceImages: assets.map((a) => ({ name: a.name, sha256: sha256(a.buffer) })),
    };
    signal?.throwIfAborted();
    result.requestSent = true;
    const response = await fetcher(endpoint, {
      method: 'POST',
      headers: {
        ...headersFor({ secret, authType }),
        ...(contentType ? { 'Content-Type': contentType } : {}),
      },
      body,
      signal,
      redirect: 'error',
    });
    data = await readUpstreamJson(response);
    evidence.response = responseEvidence(data, native);
    evidence.receivedAt = new Date().toISOString();
    if (data.error) throw new Error('上游返回错误');
    let item;
    if (native) {
      data.usageMetadata ??= data.usage_metadata;
      result.usage = data.usageMetadata
        ? Object.fromEntries(
            ['prompt', 'candidates', 'thoughts', 'total', 'cachedContent'].map((k) => [
              k + '_tokens',
              Number.isSafeInteger(data.usageMetadata[k + 'TokenCount'])
                ? data.usageMetadata[k + 'TokenCount']
                : null,
            ]),
          )
        : null;
      result.costUsage = {
        total: Number.isSafeInteger(data.usageMetadata?.totalTokenCount)
          ? data.usageMetadata.totalTokenCount
          : null,
      };
      result.returnedModel = evidence.response.modelVersion;
      const candidates = data.candidates || [];
      const images = candidates.flatMap((candidate) =>
        (candidate.content?.parts || [])
          .filter((p) => !p.thought)
          .map((p) => p.inlineData || p.inline_data)
          .filter((p) => p && (p.mimeType || p.mime_type)?.startsWith('image/')),
      );
      if (images.length !== 1) throw new Error('要求返回一张图片，实际收到 ' + images.length + ' 张');
      item = { b64_json: images[0].data };
    } else {
      result.usage = data.usage
        ? Object.fromEntries(
            Object.entries(data.usage).filter(
              ([k, v]) =>
                [
                  'input_tokens',
                  'output_tokens',
                  'total_tokens',
                  'prompt_tokens',
                  'completion_tokens',
                ].includes(k) && Number.isSafeInteger(v),
            ),
          )
        : null;
      if (!Array.isArray(data.data) || data.data.length !== 1)
        throw new Error('测试要求返回且仅返回一张图片');
      item = data.data[0];
    }
    let bytes;
    if (item?.b64_json) bytes = decodeImage(item.b64_json);
    else if (item?.url) {
      const url = new URL(item.url);
      if (
        url.protocol !== 'https:' ||
        url.origin !== new URL(baseUrl).origin ||
        url.username ||
        url.password
      )
        throw new Error('仅接受同源 HTTPS 图片或 Base64');
      const image = await fetcher(url, { signal, redirect: 'error' });
      if (!image.ok) throw new Error('图片下载 HTTP ' + image.status);
      bytes = await readLimited(image.body, MAX_IMAGE);
    } else throw new Error('上游缺少图片数据');
    const { path, ...inspection } = await saveImage(bytes, imageType(bytes).ext);
    result.path = path;
    Object.assign(evidence, inspection);
    evidence.dimensions = checkDimensions(spec, inspection);
    if (
      c.id === 'G4' &&
      native &&
      conversation &&
      data.candidates?.length === 1 &&
      evidence.response.signatures.length
    ) {
      conversation.history = [contents[0], { ...data.candidates[0].content, role: 'model' }];
      conversation.sourceImageSha256 = evidence.file.sha256;
    }
    if (evidence.followUp)
      evidence.followUp.identicalBytes = evidence.file.sha256 === evidence.followUp.sourceImageSha256;
    result.apiStatus = 'pass';
    result.status = 'review';
  } catch (error) {
    const safe = /^(HTTP [0-9]{3}$|上游|仅接受|图片|要求返回|测试要求|无效的图片|内容超过)/.test(
      error.message,
    );
    result.error = signal?.aborted
      ? '请求停止或超时，不自动重试'
      : safe
        ? error.message
        : '连接、图片解码或保存失败';
  }
  result.elapsedMs = Date.now() - started;
  return clean(result, secret);
}
