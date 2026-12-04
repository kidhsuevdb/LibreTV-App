// 把定制的 Android 文件覆盖到 tauri android init 生成的工程里（每次构建都要跑）
import fs from 'node:fs';
import path from 'node:path';

const DST = 'src-tauri/gen/android/app/src/main/java/com/libretv/app/MainActivity.kt';
const SRC = 'ci/android/MainActivity.kt';

if (!fs.existsSync(SRC)) {
  console.error('✗ 找不到 ' + SRC);
  process.exit(1);
}
fs.mkdirSync(path.dirname(DST), { recursive: true });
fs.copyFileSync(SRC, DST);
console.log('✓ 已替换 MainActivity.kt（横屏 + 系统栏控制）');
