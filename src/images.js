import { createHash } from 'node:crypto';
export const MAX_IMAGE = 40 * 1024 * 1024;
export function imageType(buffer) {
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return { mime: 'image/png', ext: 'png' };
  if (buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255)
    return { mime: 'image/jpeg', ext: 'jpg' };
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP')
    return { mime: 'image/webp', ext: 'webp' };
  throw new Error('响应不是支持的 PNG、JPEG 或 WebP 图片');
}

export async function readLimited(stream, max) {
  let size = 0;
  const chunks = [];
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > max) throw new Error(`内容超过 ${Math.round(max / 1024 / 1024)} MB 限制`);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export function decodeImage(value) {
  if (typeof value !== 'string') throw new Error('b64_json 必须是字符串');
  const base64 = value.replace(/^data:image\/[\w.+-]+;base64,/, '').replace(/\s/g, '');
  if (!base64 || base64.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64))
    throw new Error('无效的图片 Base64');
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length > MAX_IMAGE) throw new Error('图片超过 40 MB 限制');
  imageType(buffer);
  return buffer;
}

export const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');
