// Keeps the Amplitude-Swift package in the iOS app after `cap sync`.
//
// `cap sync ios` regenerates ios/App/CapApp-SPM/Package.swift from the Capacitor plugins, which drops
// the Amplitude-Swift dependency that ios/App/App/AmplitudeBoot.swift imports, so the iOS build
// fails. This runs as the `capacitor:sync:after` hook (and can be run by hand) and adds the
// dependency back. Idempotent; it changes nothing when the dependency is already there.
//
//   node scripts/ios-amplitude-spm.mjs [path/to/Package.swift]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const AMPLITUDE_URL = 'https://github.com/amplitude/Amplitude-Swift.git';
export const AMPLITUDE_VERSION = '1.20.0';
const PACKAGE_LINE = `.package(url: "${AMPLITUDE_URL}", exact: "${AMPLITUDE_VERSION}")`;
const PRODUCT_LINE = '.product(name: "AmplitudeSwift", package: "Amplitude-Swift")';

/** Package.swift text with the Amplitude-Swift package and product added (unchanged if present). */
export function withAmplitude(text) {
  let out = String(text);
  if (!out.includes(AMPLITUDE_URL)) {
    out = out.replace(/(\n(\s*)dependencies:\s*\[)([\s\S]*?)(\n\s*\],?\s*\n\s*targets:)/, (m, head, indent, body, tail) => {
      const items = body.replace(/\s+$/, '');
      const sep = items.trim() ? ',' : '';
      return `${head}${items}${sep}\n${indent}    ${PACKAGE_LINE}${tail}`;
    });
    if (!out.includes(AMPLITUDE_URL)) throw new Error('Package.swift: could not find the package dependencies list');
  }
  if (!out.includes('"AmplitudeSwift"')) {
    out = out.replace(/(\.target\(\s*name:\s*"CapApp-SPM",\s*dependencies:\s*\[)([\s\S]*?)(\n(\s*)\])/, (m, head, body, tail, indent) => {
      const items = body.replace(/\s+$/, '');
      const sep = items.trim() ? ',' : '';
      return `${head}${items}${sep}\n${indent}    ${PRODUCT_LINE}${tail}`;
    });
    if (!out.includes('"AmplitudeSwift"')) throw new Error('Package.swift: could not find the CapApp-SPM target dependencies');
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // Capacitor runs hooks for every platform; only iOS has this file.
  if (process.env.CAPACITOR_PLATFORM_NAME && process.env.CAPACITOR_PLATFORM_NAME !== 'ios') process.exit(0);
  const file = process.argv[2] || fileURLToPath(new URL('../ios/App/CapApp-SPM/Package.swift', import.meta.url));
  if (!existsSync(file)) process.exit(0);
  const before = readFileSync(file, 'utf8');
  const after = withAmplitude(before);
  if (after !== before) {
    writeFileSync(file, after);
    console.log('ios-amplitude-spm: added Amplitude-Swift to CapApp-SPM/Package.swift');
  }
}
