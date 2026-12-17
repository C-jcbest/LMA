import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import subsetFont from 'subset-font';

const require = createRequire(import.meta.url);
const output = 'src/generated/report-fonts';
await mkdir(output, { recursive: true });
await mkdir('public/licenses', { recursive: true });

function range(start, end) {
  return Array.from({ length: end - start + 1 }, (_, i) => String.fromCodePoint(start + i)).join('');
}

// Fontsource 的末尾分片覆盖常用汉字，另收集界面用字与领域词。无需访问任何用户报告。
const unicode = require('@fontsource/noto-sans-sc/unicode.json');
let common = range(0x20, 0xff) + range(0x2000, 0x206f) + range(0x3000, 0x303f) + range(0xff01, 0xff5e);
for (let index = 112; index <= 119; index++) {
  for (const spec of unicode['[' + index + ']'].split(',')) {
    const [first, last = first] = spec.slice(2).split('-').map((code) => parseInt(code, 16));
    common += range(first, last);
  }
}
for (const file of await readdir('src', { recursive: true })) {
  if (!/\.tsx?$/.test(file)) continue;
  const source = await readFile(path.join('src', file), 'utf8');
  common += source.match(/\p{Script=Han}/gu)?.join('') ?? '';
}
common += '北斗卫星观测逐时序列滤波噪声残差斜率峰值昼夜周期缓慢突增偏移抖动滞后回落尖峰持续加速趋势迹象'
  + '山坡滑塌沉降裂缝崩塌岩石渗流泥雨量气象环境影响主因背景干扰遮挡设备维护复核预警'
  + '四川汶川阿坝藏族羌族自治州马尔康甘孜雅安重庆贵州云南河谷山区乡镇村县'
  + '清晨凌晨上午下午傍晚深夜旬几乎均属反向递增略升延伸紧邻顺序如若因此但是受理及清楚'
  + '振幅均匀呈现逐渐恒定孤立摆动忽略贡献跃迁抬升削弱捕捉剔除正弦余弦掩盖彼此依赖矢量'
  + '鲁棒性凭据支撑恰好统计离群异常陡峭倍数骤降震荡衰减漂移置信区间脉冲锚点误差拟合';
const characters = [...new Set(common)].sort().join('');
await writeFile(path.join(output, 'characters.txt'), characters);

async function generate(file, name, text) {
  const original = await readFile(require.resolve('@fontsource/' + file));
  const data = await subsetFont(original, text, { targetFormat: 'woff' });
  await writeFile(path.join(output, name + '.woff'), data);
}

for (const weight of [400, 700]) {
  await generate('noto-sans-sc/files/noto-sans-sc-chinese-simplified-' + weight + '-normal.woff',
    'report-' + weight, characters);
}
// 与报告的符号字体分段范围一致。
await generate('noto-sans-math/files/noto-sans-math-latin-400-normal.woff', 'report-math',
  range(0x370, 0x3ff) + range(0x2190, 0x22ff));
for (const font of ['noto-sans-sc', 'noto-sans-math']) {
  await copyFile(require.resolve('@fontsource/' + font + '/LICENSE'), 'public/licenses/' + font + '.txt');
}
