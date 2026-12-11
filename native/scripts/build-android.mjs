#!/usr/bin/env node
// Builds the Android spike app: the compiled components (native), the web bundle (WebView), the
// Rust core for arm64 and x86_64, then the APK. Needs Rust with the Android targets, cargo-ndk,
// the Android SDK and NDK (ANDROID_HOME / ANDROID_NDK_HOME), Node and JDK 17.
//   node native/scripts/build-android.mjs            (from the repo root)
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const native = join(dirname(fileURLToPath(import.meta.url)), '..');
const run = (cmd, cwd = native) => {
  console.log(`\n> ${cmd}   (in ${cwd})`);
  execSync(cmd, { cwd, stdio: 'inherit' });
};
const android = join(native, 'android');

run(`cargo run --release -p stencilrs_native --example compile-demo -- "${join(android, 'app/src/main/assets/native')}"`);
run('npm install --no-audit --no-fund', join(native, 'web'));
run('npm run build', join(native, 'web'));
run('rustup target add aarch64-linux-android x86_64-linux-android');
run(
  `cargo ndk -t arm64-v8a -t x86_64 -P 28 -o "${join(android, 'app/src/main/jniLibs')}" build --release -p stencilrs_native --no-default-features --features android`,
);
const gradlew = process.platform === 'win32' ? 'gradlew.bat' : './gradlew';
if (!existsSync(join(android, 'gradlew'))) throw new Error('native/android/gradlew is missing');
run(`${gradlew} assembleRelease`, android);
console.log(`\nAPK: ${join(android, 'app/build/outputs/apk/release/app-release.apk')}`);
