// 把变体对应的 Android 壳覆盖到 tauri init 生成的工程里（每次构建都要跑）
// 用法：node ci/apply-android.mjs <phone|tv>
import fs from 'node:fs';
import path from 'node:path';

const variant = process.argv[2];
if (!['phone', 'tv'].includes(variant)) {
  console.error('✗ 用法: node ci/apply-android.mjs <phone|tv>');
  process.exit(1);
}
const TV = variant === 'tv';
const PKG = TV ? 'com.libretv.tv' : 'com.libretv.app';

const MAIN = 'src-tauri/gen/android/app/src/main';
const SRC_KT = `ci/android/${variant}/MainActivity.kt`;
const DST_KT = `${MAIN}/java/${PKG.replace(/\./g, '/')}/MainActivity.kt`;
const MANIFEST = `${MAIN}/AndroidManifest.xml`;

if (!fs.existsSync(SRC_KT)) {
  console.error('✗ 找不到 ' + SRC_KT);
  process.exit(1);
}
fs.mkdirSync(path.dirname(DST_KT), { recursive: true });
// 手机壳不止 MainActivity：还有前台下载服务和 TS→MP4 封装器
for (const f of fs.readdirSync(`ci/android/${variant}`)) {
  if (!f.endsWith('.kt')) continue;
  fs.copyFileSync(`ci/android/${variant}/${f}`, path.join(path.dirname(DST_KT), f));
  console.log(`✓ 已替换 ${f}（${variant} 壳）`);
}

// ---- 应用内更新：安装未知应用 + FileProvider（手机/电视都要，先于变体分支处理） ----
{
  const src = 'ci/android/common/ApkUpdater.kt';
  if (!fs.existsSync(src)) {
    console.error('✗ 找不到 ' + src);
    process.exit(1);
  }
  const dst = path.join(path.dirname(DST_KT), 'ApkUpdater.kt');
  const kt = fs.readFileSync(src, 'utf8').replace(/^package\s+\S+/m, 'package ' + PKG);
  fs.writeFileSync(dst, kt);
  console.log('✓ 已放入 ApkUpdater.kt');

  const rsrc = 'ci/android/common/ApkInstallReceiver.kt';
  const rdst = path.join(path.dirname(DST_KT), 'ApkInstallReceiver.kt');
  fs.writeFileSync(rdst, fs.readFileSync(rsrc, 'utf8').replace(/^package\s+\S+/m, 'package ' + PKG));
  console.log('✓ 已放入 ApkInstallReceiver.kt');

  const xmlDir = `${MAIN}/res/xml`;
  fs.mkdirSync(xmlDir, { recursive: true });
  fs.writeFileSync(`${xmlDir}/lv_file_paths.xml`,
    '<?xml version="1.0" encoding="utf-8"?>\n<paths>\n    <files-path name="lvupdate" path="lvupdate/" />\n    <cache-path name="cache" path="." />\n</paths>\n');

  let um = fs.readFileSync(MANIFEST, 'utf8');
  if (!um.includes('REQUEST_INSTALL_PACKAGES')) {
    um = um.replace(
      '<uses-permission android:name="android.permission.INTERNET" />',
      '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />'
    );
  }
  /* 不能复用 Tauri 自带的 ${applicationId}.fileprovider：
     它只暴露 external-path / cache-path，files/lvupdate 不在里面，
     getUriForFile 会报 "Failed to find configured root that contains ..."。
     所以给更新单独注册一个 authority，互不干扰。 */
  if (!um.includes('.lvupdate')) {
    um = um.replace(
      '</application>',
      '    <provider\n' +
      '            android:name="androidx.core.content.FileProvider"\n' +
      '            android:authorities="${applicationId}.lvupdate"\n' +
      '            android:exported="false"\n' +
      '            android:grantUriPermissions="true">\n' +
      '        <meta-data\n' +
      '            android:name="android.support.FILE_PROVIDER_PATHS"\n' +
      '            android:resource="@xml/lv_file_paths" />\n' +
      '    </provider>\n' +
      '    </application>'
    );
  }
  if (!um.includes('ApkInstallReceiver')) {
    um = um.replace(
      '</application>',
      '    <receiver\n' +
      '            android:name=".ApkInstallReceiver"\n' +
      '            android:exported="false" />\n' +
      '</application>'
    );
  }
  if (um === fs.readFileSync(MANIFEST, 'utf8')) {
    console.log('✓ 更新清单已就绪（无需改动）');
  } else {
    fs.writeFileSync(MANIFEST, um);
    console.log('✓ 清单已加：REQUEST_INSTALL_PACKAGES + 更新专用 FileProvider(.lvupdate)');
  }
  if (!um.includes('.lvupdate')) {
    console.error('✗ 更新专用 FileProvider(.lvupdate) 没有写进清单');
    process.exit(1);
  }
}

if (!TV) {
  let m = fs.readFileSync(MANIFEST, 'utf8');
  const perms = [
    ['android.permission.MANAGE_EXTERNAL_STORAGE', ''],
    ['android.permission.WRITE_EXTERNAL_STORAGE', ' android:maxSdkVersion="29"'],
    ['android.permission.READ_EXTERNAL_STORAGE', ' android:maxSdkVersion="32"'],
    ['android.permission.POST_NOTIFICATIONS', ''],
    ['android.permission.FOREGROUND_SERVICE', ''],
    ['android.permission.FOREGROUND_SERVICE_DATA_SYNC', ''],
    ['android.permission.WAKE_LOCK', '']
  ];
  for (const [name, extra] of perms) {
    if (!m.includes(`android:name="${name}"`)) {
      m = m.replace(
        '<uses-permission android:name="android.permission.INTERNET" />',
        `<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="${name}"${extra} />`
      );
    }
  }
  if (!m.includes('android:requestLegacyExternalStorage')) {
    m = m.replace('<application', '<application\n        android:requestLegacyExternalStorage="true"');
  }
  if (!m.includes('android:name=".DownloadService"')) {
    m = m.replace(
      '</application>',
      '    <service\n            android:name=".DownloadService"\n            android:exported="false"\n            android:foregroundServiceType="dataSync" />\n    </application>'
    );
  }
  if (!m.includes('android:name=".DlActionReceiver"')) {
    m = m.replace(
      '    </application>',
      '        <receiver\n            android:name=".DlActionReceiver"\n            android:exported="false" />\n    </application>'
    );
  }
  fs.writeFileSync(MANIFEST, m);
  console.log('✓ 手机清单已加：全盘存储、通知、前台下载服务');
}

if (TV) {
  const bannerSrc = 'ci/android/res/drawable-nodpi/tv_banner.png';
  const bannerDst = `${MAIN}/res/drawable-nodpi/tv_banner.png`;
  fs.mkdirSync(path.dirname(bannerDst), { recursive: true });
  fs.copyFileSync(bannerSrc, bannerDst);
  console.log('✓ 已放入电视横幅 tv_banner.png');

  let m = fs.readFileSync(MANIFEST, 'utf8');
  let changed = false;
  if (!m.includes('android:banner')) {
    m = m.replace('<application', '<application\n        android:banner="@drawable/tv_banner"');
    changed = true;
  }
  const feats = [];
  if (!m.includes('android.software.leanback')) feats.push('    <uses-feature android:name="android.software.leanback" android:required="false" />');
  if (!m.includes('android.hardware.touchscreen')) feats.push('    <uses-feature android:name="android.hardware.touchscreen" android:required="false" />');
  if (!m.includes('android.hardware.gamepad')) feats.push('    <uses-feature android:name="android.hardware.gamepad" android:required="false" />');
  if (feats.length) {
    m = m.replace('<application', '\n    <!-- TV：无触摸屏也能装，遥控器可操作 -->\n' + feats.join('\n') + '\n\n    <application');
    changed = true;
  }
  if (!m.includes('LEANBACK_LAUNCHER')) {
    m = m.replace(
      /<category android:name="android\.intent\.category\.LAUNCHER" ?\/>/,
      '<category android:name="android.intent.category.LAUNCHER" />\n            <category android:name="android.intent.category.LEANBACK_LAUNCHER" />'
    );
    changed = true;
  }
  if (changed) {
    fs.writeFileSync(MANIFEST, m);
    console.log('✓ 已写入 Leanback 入口 / 横幅 / 触摸屏可选');
  }

  const out = fs.readFileSync(MANIFEST, 'utf8');
  const checks = {
    'leanback feature': out.includes('android.software.leanback'),
    'leanback launcher': out.includes('LEANBACK_LAUNCHER'),
    'banner': out.includes('android:banner'),
    'touchscreen optional': out.includes('android.hardware.touchscreen')
  };
  let bad = false;
  for (const [k, ok] of Object.entries(checks)) {
    console.log((ok ? '✓ ' : '✗ ') + k);
    if (!ok) bad = true;
  }
  if (bad) process.exit(1);
}

// ---- 系统栏配色：Tauri 模板默认用 Material 的紫色 colorPrimaryDark，
// 真机上就是状态栏那条 #3700B3 紫带，和深色 UI 断层。init 之后再改一次。
const THEME_FILES = [`${MAIN}/res/values/themes.xml`, `${MAIN}/res/values-night/themes.xml`];
for (const f of THEME_FILES) {
  if (!fs.existsSync(f)) continue;
  let t = fs.readFileSync(f, 'utf8');
  const bar = '#FF0B0B0B';
  t = t.replace(/<item name="android:statusBarColor">[^<]*<\/item>/g, `<item name="android:statusBarColor">${bar}</item>`);
  t = t.replace(/<item name="android:navigationBarColor">[^<]*<\/item>/g, `<item name="android:navigationBarColor">${bar}</item>`);
  if (!t.includes('android:windowBackground')) {
    t = t.replace(
      /(<style name="Theme\.app"[^>]*>)/,
      `$1\n        <item name="android:windowBackground">${bar}</item>`
    );
  }
  if (!t.includes('android:windowLightStatusBar')) {
    t = t.replace(
      /(<style name="Theme\.app"[^>]*>)/,
      `$1\n        <item name="android:windowLightStatusBar" tools:targetApi="m">false</item>`
    );
  }
  fs.writeFileSync(f, t);
  console.log('✓ 系统栏配色已改为 #0B0B0B：' + f);
}

// 包名与清单一致
const appId = fs.readFileSync(MANIFEST, 'utf8').match(/package="([^"]+)"/);
if (appId && appId[1] !== PKG) {
  console.error(`✗ 清单包名 ${appId[1]} 与预期 ${PKG} 不一致`);
  process.exit(1);
}
if (!fs.readFileSync(DST_KT, 'utf8').includes(`package ${PKG}`)) {
  console.error(`✗ MainActivity 的 package 不是 ${PKG}`);
  process.exit(1);
}
console.log(`✓ Android 壳就绪：${variant} / ${PKG}`);
