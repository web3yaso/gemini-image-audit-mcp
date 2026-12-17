import { sha256 } from './images.js';

const number = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);
const label = (v) => (typeof v === 'string' && v.length <= 256 && v.trim() ? v : null);
const list = (v) => (Array.isArray(v) ? v : []);
function imageCount(details) {
  const entries = list(details).filter((entry) => entry?.modality === 'IMAGE');
  const counts = entries.map((e) => number(e.tokenCount ?? e.token_count));
  return counts.length && !counts.includes(null) ? number(counts.reduce((a, b) => a + b, 0)) : null;
}

// These are vendor-reported observations. No field authenticates the transport.
export function responseEvidence(data, native) {
  const usage = data.usageMetadata ?? data.usage_metadata ?? {};
  const signatures = [];
  for (const [candidate, c] of list(data.candidates).entries()) {
    for (const [part, p] of list(c?.content?.parts).entries()) {
      const value = p?.thoughtSignature ?? p?.thought_signature;
      if (typeof value !== 'string' || !value.trim()) continue;
      signatures.push({
        candidate,
        part,
        imagePart: Boolean(p.inlineData || p.inline_data),
        thought: p.thought === true,
        characters: value.length,
        startsWithAY89: value.startsWith('AY89'),
        sha256: sha256(value),
      });
    }
  }
  const created = label(data.createTime ?? data.create_time);
  const traffic = label(usage.trafficType ?? usage.traffic_type);
  const details = {
    createTime: created && Number.isFinite(Date.parse(created)) ? created : null,
    trafficType: traffic,
    responseId: label(data.responseId ?? data.response_id),
    modelVersion: label(data.modelVersion ?? data.model_version),
    thoughts_tokens: number(usage.thoughtsTokenCount ?? usage.thoughts_token_count),
    output_image_tokens: imageCount(usage.candidatesTokensDetails ?? usage.candidates_tokens_details),
    input_image_tokens: imageCount(usage.promptTokensDetails ?? usage.prompt_tokens_details),
    signatures,
  };
  const missing = [];
  if (!signatures.length) missing.push('thoughtSignature');
  if (!signatures.some((s) => s.imagePart && !s.thought)) missing.push('imagePart.thoughtSignature');
  if (!details.createTime) missing.push('createTime');
  if (!traffic) missing.push('trafficType');
  if (details.thoughts_tokens === null) missing.push('thoughtsTokenCount');
  if (details.output_image_tokens === null) missing.push('candidatesTokensDetails.IMAGE');
  return {
    ...details,
    missing: native ? missing : [],
    unobservable: native ? [] : missing,
    status: native ? (missing.length ? 'partial' : 'observed') : 'compatibility_wrapper',
  };
}

export function bindingEvidence(credentials = {}) {
  const c = credentials ?? {};
  const codes = list(c.manifestStore?.validation_results?.activeManifest?.success).map((r) => r.code);
  const valid =
    c.status === 'present' &&
    c.embedded === true &&
    c.signerTrusted === true &&
    c.validationState === 'Trusted' &&
    codes.includes('claimSignature.validated') &&
    codes.some((code) => ['assertion.dataHash.match', 'assertion.boxesHash.match'].includes(code));
  const issuer = label(c.signature?.issuer),
    commonName = label(c.signature?.common_name);
  // Only attribute the active, bound signer. Claim generator strings and ingredient history are insufficient.
  const google = ['Google LLC', 'Google Inc.', 'Google'].includes(issuer);
  return {
    status: c.status ?? 'not_checked',
    issuer,
    commonName,
    embedded: c.embedded ?? null,
    signerTrusted: c.signerTrusted ?? null,
    validationState: c.validationState ?? null,
    boundAndTrusted: valid,
    googleSigner: valid && google,
    manifestCount: c.manifestStore?.manifests ? Object.keys(c.manifestStore.manifests).length : null,
    timestamp: c.timestamp?.status ?? null,
    revocation: c.revocation ?? null,
  };
}

// Read actual container sizes, never use a reported MIME type, file extension or upstream size as a substitute.
export function containerEvidence(bytes, ext) {
  if (ext === 'png') {
    return { container: 'PNG caBX' };
  }
  if (ext === 'jpg') {
    let width,
      height,
      manifestBytes = null;
    for (let pos = 2; pos + 4 <= bytes.length; ) {
      if (bytes[pos] !== 255) break;
      while (bytes[pos + 1] === 255) pos++;
      const marker = bytes[pos + 1];
      if (marker === 0xda || marker === 0xd9) break;
      if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) {
        pos += 2;
        continue;
      }
      if (pos + 4 > bytes.length) break;
      const n = bytes.readUInt16BE(pos + 2);
      if (n < 2 || pos + 2 + n > bytes.length) break;
      if (n >= 8 && [192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker)) {
        height = bytes.readUInt16BE(pos + 5);
        width = bytes.readUInt16BE(pos + 7);
      }
      // First JPEG XT APP11 fragment declares the full JUMBF store length.
      if (
        marker === 235 &&
        n >= 42 &&
        bytes.toString('latin1', pos + 4, pos + 6) === 'JP' &&
        bytes.readUInt32BE(pos + 8) === 1 &&
        bytes.toString('latin1', pos + 16, pos + 20) === 'jumb' &&
        bytes.toString('latin1', pos + 24, pos + 32) === 'jumdc2pa'
      ) {
        const length = bytes.readUInt32BE(pos + 12);
        if (length >= 32 && length <= bytes.length) manifestBytes = (manifestBytes ?? 0) + length;
      }
      pos += 2 + n;
    }
    return { container: 'JPEG APP11', manifestBytes, width, height };
  }
  let width,
    height,
    manifestBytes = null;
  for (let pos = 12; pos + 8 <= bytes.length; ) {
    const type = bytes.toString('latin1', pos, pos + 4),
      n = bytes.readUInt32LE(pos + 4),
      start = pos + 8;
    if (start + n > bytes.length) break;
    if (type === 'C2PA') manifestBytes = (manifestBytes ?? 0) + n;
    if (type === 'VP8X' && n >= 10) {
      width = 1 + bytes.readUIntLE(start + 4, 3);
      height = 1 + bytes.readUIntLE(start + 7, 3);
    }
    if (!width && type === 'VP8 ' && n >= 10 && bytes.readUIntBE(start + 3, 3) === 0x9d012a) {
      width = bytes.readUInt16LE(start + 6) & 16383;
      height = bytes.readUInt16LE(start + 8) & 16383;
    }
    if (!width && type === 'VP8L' && n >= 5 && bytes[start] === 47) {
      const dims = bytes.readUInt32LE(start + 1);
      width = (dims & 16383) + 1;
      height = ((dims >>> 14) & 16383) + 1;
    }
    pos = start + n + (n % 2);
  }
  return { container: 'WebP C2PA', manifestBytes, width, height };
}

export function checkDimensions(spec, { width, height }) {
  const actual = width && height ? width + 'x' + height : null;
  const [x, y] = spec.aspectRatio.split(':').map(Number);
  return {
    ...spec,
    actual,
    ratioMatches: actual ? width * y === height * x : null,
    status: !actual
      ? 'unknown'
      : spec.size === 'auto'
        ? width * y === height * x
          ? 'ratio_only'
          : 'mismatch'
        : actual === spec.size
          ? 'match'
          : 'mismatch',
  };
}
