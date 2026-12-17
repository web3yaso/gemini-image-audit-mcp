import sharp from 'sharp';
import { Reader, Context } from '@contentauth/c2pa-node';
import { anchors } from './trust.js';
import { credentialValidation } from './validation.js';
import { screenCorner } from './star.js';
import { imageType, sha256, MAX_IMAGE } from './images.js';
import { bindingEvidence, containerEvidence } from './evidence.js';

async function credentials(buffer, mimeType, trustAnchors) {
  let reader;
  try {
    const context = new Context({
      verify: {
        verifyAfterReading: true,
        verifyTrust: Boolean(trustAnchors),
        ocspFetch: false,
        remoteManifestFetch: false,
      },
      ...(trustAnchors ? { trust: { trustAnchors } } : {}),
    });
    reader = await Reader.fromAsset({ buffer, mimeType }, context);
    if (!reader) return { status: 'not_found' };
    const raw = reader.json();
    const manifestStore = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const active = manifestStore.manifests?.[manifestStore.active_manifest];
    if (!active) return { status: 'unreadable' };
    const { state, invalid, signerTrusted } = credentialValidation(manifestStore);
    return {
      status: invalid ? 'invalid' : 'present',
      validationState: state,
      signerTrusted: Boolean(trustAnchors) && signerTrusted,
      embedded: reader.isEmbedded(),
      signature: active.signature_info,
      manifestStore,
    };
  } catch (e) {
    return {
      status: /ManifestNotFound|JumbfNotFound|no (?:C2PA )?manifest|manifest not found|no JUMBF/i.test(
        e.message,
      )
        ? 'not_found'
        : 'error',
    };
  } finally {
    reader?.free?.();
  }
}

function pngBytes(bytes) {
  let total = null;
  for (let pos = 8; pos + 12 <= bytes.length; ) {
    const n = bytes.readUInt32BE(pos);
    if (pos + 12 + n > bytes.length) return null;
    const type = bytes.toString('latin1', pos + 4, pos + 8);
    if (type === 'caBX') total = (total ?? 0) + n;
    if (type === 'IEND') break;
    pos += n + 12;
  }
  return total;
}

export async function inspect(bytes) {
  if (bytes.length > MAX_IMAGE) throw new Error('Image too large');
  const { mime, ext } = imageType(bytes);
  const image = sharp(bytes, { limitInputPixels: 25000000, failOn: 'error' });
  const { width, height, format } = await image.metadata();
  if ('image/' + format !== mime) throw new Error('Image type mismatch');
  const n = Math.max(1, Math.round(Math.min(width, height) * 0.24));
  const crop = await image
    .extract({ left: width - n, top: height - n, width: n, height: n })
    .resize(Math.min(256, n))
    .toColourspace('srgb')
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const visibleStar = screenCorner({ ...crop.info, data: crop.data });
  const roots = anchors();
  const credential = await credentials(bytes, mime, roots);
  const { container, manifestBytes } = containerEvidence(bytes, ext);
  const file = {
    mime,
    sha256: sha256(bytes),
    container,
    manifestBytes: ext === 'png' ? pngBytes(bytes) : manifestBytes,
    ...bindingEvidence(credential),
    trustConfigured: Boolean(roots),
    revocation: 'not_checked_online',
  };
  return { width, height, file, visibleStar, synthId: { status: 'not_checked' }, route: 'unverified' };
}
