// 把固定签名注入 Tauri 生成的 Android 工程（每次 build 都要跑，因为 gen/android 会重建）
import fs from 'node:fs';

const KEY = 'ci/livetv.keystore';
const PASS = process.env.ANDROID_KEYSTORE_PASSWORD;
if (!PASS) {
  console.error('✗ 缺少 ANDROID_KEYSTORE_PASSWORD（GitHub Secret 注入）');
  process.exit(1);
}
const APP_DIR = 'src-tauri/gen/android/app';
const GRADLE = `${APP_DIR}/build.gradle.kts`;

if (!fs.existsSync(KEY)) {
  console.error(`✗ 找不到 ${KEY}`);
  process.exit(1);
}
fs.copyFileSync(KEY, `${APP_DIR}/livetv.keystore`);

let s = fs.readFileSync(GRADLE, 'utf8');
if (s.includes('livetv.keystore')) {
  console.log('签名配置已存在，跳过');
  process.exit(0);
}

const block = `    signingConfigs {
        getByName("debug") {
            storeFile = file("livetv.keystore")
            storePassword = "${PASS}"
            keyAlias = "livetv"
            keyPassword = "${PASS}"
        }
    }
`;

const idx = s.indexOf('android {');
if (idx < 0) {
  console.error('✗ 没找到 android { 块');
  process.exit(1);
}
const insertAt = idx + 'android {'.length;
s = s.slice(0, insertAt) + '\n' + block + s.slice(insertAt);
fs.writeFileSync(GRADLE, s);
console.log('✓ 已注入固定签名配置');
