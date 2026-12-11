// `cap sync ios` rewrites Package.swift without Amplitude-Swift; the post-sync hook puts it back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withAmplitude, AMPLITUDE_URL, AMPLITUDE_VERSION } from '../mobile/scripts/ios-amplitude-spm.mjs';

// What Capacitor 8 generates for this app (no Amplitude).
const GENERATED = `// swift-tools-version: 5.9
import PackageDescription

// DO NOT MODIFY THIS FILE - managed by Capacitor CLI commands
let package = Package(
    name: "CapApp-SPM",
    platforms: [.iOS(.v15)],
    products: [
        .library(
            name: "CapApp-SPM",
            targets: ["CapApp-SPM"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", exact: "8.6.0"),
        .package(name: "CapacitorCommunityAdmob", path: "../../../node_modules/@capacitor-community/admob"),
        .package(name: "CapacitorApp", path: "../../../node_modules/@capacitor/app")
    ],
    targets: [
        .target(
            name: "CapApp-SPM",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova", package: "capacitor-swift-pm"),
                .product(name: "CapacitorCommunityAdmob", package: "CapacitorCommunityAdmob"),
                .product(name: "CapacitorApp", package: "CapacitorApp")
            ]
        )
    ]
)
`;

const committed = readFileSync(new URL('../mobile/ios/App/CapApp-SPM/Package.swift', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('a freshly generated Package.swift gets the pinned Amplitude-Swift package and product', () => {
  const out = withAmplitude(GENERATED);
  assert.ok(out.includes(`.package(url: "${AMPLITUDE_URL}", exact: "${AMPLITUDE_VERSION}")`));
  assert.ok(out.includes('.product(name: "AmplitudeSwift", package: "Amplitude-Swift")'));
  assert.equal(out, committed, 'matches the committed Package.swift');
});

test('it is idempotent and leaves the committed file alone', () => {
  assert.equal(withAmplitude(committed), committed);
  assert.equal(withAmplitude(withAmplitude(GENERATED)), withAmplitude(GENERATED));
});

test('an unrecognised file is an error, not a silent no-op', () => {
  assert.throws(() => withAmplitude('let package = Package(name: "x")'));
});
