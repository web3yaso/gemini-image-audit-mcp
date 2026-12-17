import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { sha256 } from './images.js';

const pinned = 'b3949271a07b007e92ef1d18050b55388f5e0d2686a16fd864176c48421af8ae';
const source =
  'https://raw.githubusercontent.com/c2pa-org/conformance-public/47009eedfe6721edd0ce3e69b89c1101cd6f03e5/trust-list/C2PA-TRUST-LIST.pem';
const file = new URL('../trust.pem', import.meta.url);

function checked(bytes) {
  if (sha256(bytes) !== pinned) throw new Error('Trust list digest mismatch');
  return bytes.toString();
}
export function anchors() {
  if (process.env.C2PA_TRUST_FILE) return readFileSync(process.env.C2PA_TRUST_FILE, 'utf8');
  try {
    return checked(readFileSync(file));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const response = await fetch(source, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error('Trust list download failed');
  writeFileSync(file, checked(Buffer.from(await response.arrayBuffer())));
  console.log('C2PA signer trust list verified and saved');
}
