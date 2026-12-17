import sharp from 'sharp';
import { geminiBaseUrl } from './catalog.js';
import { readLimited } from './images.js';

export function provider(env = process.env) {
  const secret = env.GEMINI_API_KEY?.trim();
  if (!secret) throw new Error('请在服务器环境配置 GEMINI_API_KEY');
  const protocol = env.GEMINI_PROTOCOL || 'gemini';
  if (!['gemini', 'openai'].includes(protocol)) throw new Error('GEMINI_PROTOCOL 应为 gemini 或 openai');
  const authType = env.GEMINI_AUTH || (protocol === 'gemini' ? 'x-goog-api-key' : 'bearer');
  if (!['x-goog-api-key', 'bearer'].includes(authType)) throw new Error('GEMINI_AUTH 无效');
  if (protocol === 'openai' && !env.GEMINI_BASE_URL) throw new Error('请配置兼容接口 GEMINI_BASE_URL');
  const baseUrl = geminiBaseUrl(
    env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta',
    protocol,
  );
  return { secret, protocol, baseUrl, authType };
}

export async function readUpstreamJson(response) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('HTTP ' + response.status);
  }
  const bytes = await readLimited(response.body, 64 * 1024 * 1024);
  try {
    return JSON.parse(bytes.toString());
  } catch {
    throw new Error('上游未返回有效 JSON');
  }
}

export async function fixture(name) {
  const square = (x) => '<rect x="' + x + '" y="192" width="128" height="128" fill="blue"/>';
  const shape =
    name === 'source.png'
      ? square(88) + square(296)
      : name === 'reference-1.png'
        ? '<circle cx="256" cy="256" r="64" fill="red"/>'
        : square(192);
  return sharp(
    Buffer.from(
      '<svg width="512" height="512" xmlns="http://www.w3.org/2000/svg"><rect width="512" height="512" fill="white"/>' +
        shape +
        '</svg>',
    ),
  )
    .png()
    .toBuffer();
}

export function clean(value, secret) {
  return JSON.parse(
    JSON.stringify(value, (_, v) =>
      typeof v === 'string' ? v.replaceAll(secret, '[redacted]').slice(0, 512) : v,
    ),
  );
}
