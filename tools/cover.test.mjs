// cover.js 单测：归一化 / 选路 / 占位 / 索引
// 运行：node tools/cover.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const code = fs.readFileSync(new URL('../public/js/cover.js', import.meta.url), 'utf8');

let pass = 0;
let fail = 0;
function ok(cond, msg) {
  if (cond) {
    pass++;
    console.log('  ✓ ' + msg);
  } else {
    fail++;
    console.log('  ✗ ' + msg);
  }
}

const store = {};
const sandbox = {
  console,
  setTimeout,
  clearTimeout,
  localStorage: {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => {
      store[k] = String(v);
    }
  },
  document: {
    readyState: 'complete',
    addEventListener() {},
    body: null,
    querySelectorAll: () => []
  }
};
sandbox.window = sandbox;
sandbox.MutationObserver = undefined;
vm.createContext(sandbox);
vm.runInContext(code, sandbox);
const C = sandbox.LVCover;

ok(!!C, 'LVCover 挂到 window');
ok(typeof C.normalize === 'function', '暴露 normalize');

/* ---------------- 归一化 ---------------- */
ok(C.normalize({ large: 'https://a/1.jpg', normal: 'https://a/2.jpg' }) === 'https://a/2.jpg', '对象取 normal 优先');
ok(C.normalize({ cover: 'https://a/3.jpg' }) === 'https://a/3.jpg', '对象取 cover 兜底');
ok(C.normalize('https://a/x.jpg?a=1&amp;b=2') === 'https://a/x.jpg?a=1&b=2', '&amp; → &');
ok(C.normalize('//img3.doubanio.com/x.jpg') === 'https://img3.doubanio.com/x.jpg', '协议相对补 https');
ok(C.normalize('http://img3.doubanio.com/x.jpg') === 'https://img3.doubanio.com/x.jpg', '豆瓣 http 升 https');
ok(C.normalize('') === '', '空值 → 空');
ok(C.normalize(null) === '', 'null → 空');
ok(C.normalize('[object Object]') === '', '残留的 [object Object] 被丢弃');
ok(C.normalize('https://encrypted-tbn0.gstatic.com/images?q=1') === '', 'gstatic 直接丢弃');

/* ---------------- 选路 ---------------- */
ok(C.isDouban('https://img9.doubanio.com/a.jpg') === true, '识别豆瓣图床');
ok(C.isDouban('https://www.imgzy360.com:7788/a.webp') === false, '识别采集站图床');
ok(C.isBlocked('https://encrypted-tbn2.gstatic.com/x') === true, '识别坏图床');

const dImg = C.img('https://img3.doubanio.com/p.jpg', '坏猴子');
ok(dImg.indexOf('data-cover="https://img3.doubanio.com/p.jpg"') >= 0, '豆瓣图带 data-cover 等转码');
ok(dImg.indexOf('data:image/svg+xml') >= 0, '豆瓣图先给占位，不发必 418 的请求');
ok(dImg.indexOf('onerror="LVCover.fail(this)"') >= 0, '带兜底回调');

const zImg = C.img('https://www.imgzy360.com:7788/a.webp', '宝岛西米乐');
ok(zImg.indexOf('src="https://www.imgzy360.com:7788/a.webp"') >= 0, '采集站图直连');
ok(zImg.indexOf('referrerpolicy="no-referrer"') >= 0, '直连图带 no-referrer');

ok(C.img('', '空') === '', '无图不输出 img');
ok(C.img('https://encrypted-tbn0.gstatic.com/x', 'x') === '', '坏图床不出 img（交给占位层）');

/* ---------------- 索引（续看用） ---------------- */
C.remember('坏猴子 第二季', 'https://img3.doubanio.com/p.jpg');
ok(C.coverForTitle('坏猴子第二季') === 'https://img3.doubanio.com/p.jpg', '片名去标点/空格后能取回封面');
ok(C.coverForTitle('不存在的片') === '', '没有记录返回空');

/* ---------------- 变体标题 ---------------- */
C.remember('悲惨世界', 'https://img3.doubanio.com/p2937801208.jpg');
ok(C.coverForTitle('悲惨世界2019[电影解说]') === 'https://img3.doubanio.com/p2937801208.jpg', '带 [电影解说] 的变体能命中母片海报');
ok(C.coverForTitle('悲惨世界（国语）') === 'https://img3.doubanio.com/p2937801208.jpg', '带全角括号后缀也能命中');

/* ---------------- 回填 ---------------- */
await new Promise((resolve) => {
  sandbox.LVSearchRank = {
    suggest: () =>
      Promise.resolve([
        { title: '别的片', img: 'https://img3.doubanio.com/other.jpg' },
        { title: '归来', img: 'https://img3.doubanio.com/gui.jpg' }
      ])
  };
  C.backfill('归来', (url) => {
    ok(url === 'https://img3.doubanio.com/gui.jpg', '回填按片名取到对应海报');
    ok(C.coverForTitle('归来') === 'https://img3.doubanio.com/gui.jpg', '回填结果写进索引');
    resolve();
  });
});

/* ---------------- 失败兜底 ---------------- */
const ph = { style: { display: 'flex' } };
const parent = { querySelector: () => ph };
const img = {
  style: { display: '' },
  parentNode: parent,
  onerror() {},
  setAttribute() {}
};
C.fail(img);
ok(img.style.display === 'none', '失败时隐藏碎图');
ok(ph.style.display === 'flex', '失败时露出占位');

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
