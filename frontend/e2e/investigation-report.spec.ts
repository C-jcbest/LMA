import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

const session = {
  id: 'report-session', name: '测试分组巡检', archived: false,
  created_at: '2026-11-09T00:00:00Z', updated_at: '2026-11-09T01:00:00Z',
};

const preview = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const axisSummary = { count: 2, change: 0.002 };
const support = {
  evidence_id: 'E123abc', station_uuid: '11111111-1111-1111-1111-111111111111',
  begin_time: '2026-11-01 00:00:00', end_time: '2026-11-03 00:00:00',
  claim: 'numeric_change', axis: 'n', rationale: '北向窗口净变化支持该发现',
};

const gnssResult = (id: string, beginTime: string) => ({
  type: 'tool', id: `${id}-result`, tool_call_id: id, name: 'get_displacement', content: '模型专用内容不得展示', status: 'success',
  artifact: {
    version: 1, kind: 'gnss_series', status: 'success',
    data: {
      station_uuid: support.station_uuid,
      station_name: '测试点 A', begin_time: beginTime, end_time: '2026-11-03 00:00:00', timezone: 'Asia/Shanghai',
      total_points: 2, returned_points: 2, downsampled: false,
      points: [{ time: beginTime, n: 100, e: 200, u: 300 }, { time: '2026-11-03 00:00:00', n: 100.002, e: 200, u: 300 }],
      summary: { n: axisSummary, e: axisSummary, u: axisSummary, gaps: [] },
    },
  },
});

const conclusions = {
  stations: [
    { station_uuid: '22222222-2222-2222-2222-222222222222', station_name: '测试点 B', status: '未见明显变化', reason: '三个方向均无持续变化', begin_time: support.begin_time, end_time: support.end_time, evidence: ['E123abc'] },
    { station_uuid: support.station_uuid, station_name: '测试点 A', status: '需人工复核', reason: '长期同向变化', begin_time: support.begin_time, end_time: support.end_time, evidence: ['E123abc'] },
  ],
};
const fallbackText = '测试点 A（需人工复核）：长期同向变化';

const messages = [
  { type: 'human', id: 'question-1', content: '测试点 A 最近怎么样？' },
  { type: 'ai', id: 'query-1', content: [], tool_calls: [
    { id: 'gnss-long', name: 'get_displacement', args: {} },
    { id: 'gnss-short', name: 'get_displacement', args: {} },
  ] },
  gnssResult('gnss-long', '2026-08-01 00:00:00'),
  gnssResult('gnss-short', '2026-11-01 00:00:00'),
  { type: 'ai', id: 'report-1', content: [], tool_calls: [{ id: 'report-call', name: 'record_conclusions', args: {} }] },
  {
    type: 'tool', id: 'report-result', tool_call_id: 'report-call', name: 'record_conclusions', content: '{}', status: 'success',
    artifact: { version: 1, kind: 'conclusions', status: 'success', data: conclusions },
  },
];

const stationTimeline = {
  station_uuid: '测试点 A', station_name: '测试点 A', group_name: 'K3 分组',
  series: gnssResult('timeline', '2026-11-01 00:00:00').artifact.data,
  records: [{
    session_id: 'report-session', anchor_id: 'question-1', session_name: '测试分组巡检', status: '需人工复核',
    questions: [{ anchor_id: 'question-1', question: '查看变化' }], reason: '长期同向变化', created_at: '2026-11-08T00:00:00Z',
  }],
};

const stationRainfall = {
  daily: [{ date: '2026-11-02', value: 4 }, { date: '2026-11-03', value: 38 }, { date: '2026-11-04', value: 0 }],
  events: [{
    start: '2026-11-03', end: '2026-11-03', total_mm: 38, peak_mm: 38, antecedent_7d_mm: 6,
    axis: 'n', axis_name: '北向', rate_before_mm_day: 0.08, rate_after_mm_day: 0.21,
  }],
  threshold_mm: 25,
  source: { name: 'Open-Meteo 历史天气', url: 'https://open-meteo.com/' },
  limitations: [],
};

const inspectionRow = (name: string, screening: string, fields: Record<string, unknown> = {}) => ({
  station_uuid: name, station_name: name, group_name: 'K3 分组', screening, reasons: [], findings: [], metrics: {},
  trend: [0, 1, 2, 3], previous_screening: null, last_conclusion: null, ...fields,
});

const inspection = {
  running: null,
  latest_attempt: {
    id: 'inspection-1', status: 'success', finished_at: '2026-11-09T08:30:00+08:00',
    total_stations: 3, completed_stations: 3,
  },
  inspection: { id: 'inspection-1', finished_at: '2026-11-09T08:30:00+08:00' },
  stations: [
    inspectionRow('测试点 A', '建议调查', {
      reasons: ['北向 90 天持续同向变化，约 -11.9 mm'], previous_screening: '未见明显变化',
      findings: [{
        kind: 'trend', role: 'trigger', text: '北向 90 天持续同向变化，约 -11.9 mm', axis: 'n', window: 'long', value_mm: -11.9, days: 90,
      }],
      last_conclusion: { status: '持续关注', reason: '缓慢累积', session_id: 'report-session', created_at: '2026-11-08T00:00:00Z' },
    }),
    inspectionRow('测试点 B', '未见明显变化'),
    inspectionRow('测试点 C', '数据不足', { reasons: ['最近 48 小时没有数据'] }),
  ],
};

async function mockApi(page: Page) {
  await page.route('**/api/stations', (route) => route.fulfill({ json: inspection.stations.map(({ station_uuid, station_name, group_name }, index) => ({
    station_uuid, station_name, group_name, station_type: '移动站RTK模式',
    latitude: 30.1 + index * 0.001, longitude: 103.5 + index * 0.001, platform_status: null,
  })) }));
  await page.route('**/api/inspections/latest', (route) => route.fulfill({
    json: { running: null, latest_attempt: null, inspection: null, stations: [] },
  }));
  await page.route('**/api/stations/*/records', (route) => route.fulfill({ json: stationTimeline.records }));
  await page.route('**/api/sessions?*', (route) => route.fulfill({ json: new URL(route.request().url()).searchParams.has('station_uuid') ? [] : [session] }));
  await page.route('**/api/sessions/report-session', (route) => route.fulfill({ json: session }));
  await page.route('**/api/sessions/report-session/state', (route) => route.fulfill({
    json: { values: { messages }, latest_run: { id: 'run-1', status: 'success' } },
  }));
}

const inspector = (page: Page) => page.locator('[data-station-inspector]');

const withEvidence = (result: ReturnType<typeof gnssResult>, evidenceId: string) => ({
  ...result, artifact: { ...result.artifact, evidence_id: evidenceId },
});

const proseHistory = () => {
  return [
    messages[0],
    messages[1],
    withEvidence(gnssResult('gnss-long', '2026-08-01 00:00:00'), 'Elong'),
    withEvidence(gnssResult('gnss-short', '2026-11-01 00:00:00'), 'Eshort'),
    {
      type: 'ai', id: 'report-1', content: [
        '## 调查结论', '', '测试点 A 需要优先复核，测试点 B 未见明显变化。', '',
        '### 一、数据现象', '', '长期窗口北向持续同向变化。[Elong](#evidence-Elong)', '',
        '近期北向净变化约 2 mm。[99](#evidence-Eshort) 与长期趋势一致。[Elong](#evidence-Elong)', '',
        '### 二、滑坡推断', '', '可能与坡体缓慢变形有关。',
      ].join('\n'),
      tool_calls: [{ id: 'report-call', name: 'record_conclusions', args: {} }],
    },
    messages[5],
  ];
};

test('追问沿用上一轮的依据时定位原测点和原始窗口', async ({ page }) => {
  await mockApi(page);
  const history = [
    ...proseHistory(),
    { type: 'human', id: 'follow-up', content: '之前长期那段呢？' },
    { type: 'ai', id: 'second-answer', content: '还是这段。[1](#evidence-Elong)' },
  ];
  await page.route('**/api/sessions/report-session/state', (route) =>
    route.fulfill({ json: { values: { messages: history }, latest_run: null } }));
  await page.goto('/?threadId=report-session');
  const download = page.waitForEvent('download');
  await page.locator('[data-role="assistant"]').last().getByRole('button', { name: '导出为 Markdown' }).click();
  const markdown = await readFile((await (await download).path())!, 'utf8');
  expect(markdown).toContain('之前长期那段呢？');
  expect(markdown).toContain('2026-08-01');
  expect(markdown).not.toContain('原始依据未随本次结果提供');
  expect(markdown).not.toContain('模型专用内容');
  const reply = page.locator('p').filter({ hasText: '还是这段。' });
  await reply.getByRole('button', { name: /查看依据 1/ }).click();
  await expect(inspector(page).getByRole('heading', { name: '测试点 A' })).toBeVisible();
  await expect(inspector(page).getByText(/08-01/).first()).toBeVisible();
});

test('首页提问创建独立调查，原会话草稿不被覆盖', async ({ page }) => {
  await mockApi(page);
  let created = 0;
  const runs: string[] = [];
  await page.route('**/api/sessions', (route) => {
    created += 1;
    return route.fulfill({ json: { ...session, id: 'new-home-session' } });
  });
  await page.route('**/api/sessions/new-home-session', (route) => route.fulfill({ json: { ...session, id: 'new-home-session' } }));
  await page.route('**/api/title', (route) => route.fulfill({ json: { title: '新调查' } }));
  await page.route('**/api/sessions/*/runs', (route) => {
    runs.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 503, json: { detail: '测试故障' } });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?threadId=report-session');
  const composer = page.getByRole('textbox', { name: '输入监测问题' });
  await composer.fill('原会话未完成的草稿');
  await page.getByRole('button', { name: '今日', exact: true }).click();
  expect(created).toBe(0);
  await expect(composer).not.toBeVisible();
  await page.getByRole('button', { name: '新调查', exact: true }).click();
  await expect(composer).toHaveValue('');
  await composer.fill('调查一个新的问题');
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
  await expect.poll(() => runs).toEqual(['/api/sessions/new-home-session/runs']);
  expect(created).toBe(1);
  await page.getByRole('button', { name: '测试分组巡检', exact: true }).click();
  await expect(composer).toHaveValue('原会话未完成的草稿');
  await expect(page.locator('.aui-message-error-root')).toHaveCount(0);
});

test('调查记录在测点对话栏打开并定位追问', async ({ page }) => {
  await mockApi(page);
  const history = [
    ...messages,
    { type: 'human', id: 'followup', content: '接下来观察什么？' },
    { type: 'ai', id: 'plain-answer', content: '继续观察北向趋势。' },
    { type: 'human', id: 'latest-question', content: '展开说明' },
    { type: 'ai', id: 'latest-answer', content: Array.from({ length: 50 }, (_, index) => `${index + 1}. 后续分析内容`).join('\n') },
  ];
  await page.route('**/api/sessions/report-session/state', (route) => route.fulfill({ json: { values: { messages: history }, latest_run: null } }));
  await page.route('**/api/stations/*/rainfall*', (route) => route.fulfill({ json: stationRainfall }));
  await page.route('**/api/stations/*/timeline*', (route) => route.fulfill({ json: stationTimeline }));
  await page.route('**/api/stations/*/records', (route) => route.fulfill({ json: [{ ...stationTimeline.records[0], anchor_id: 'followup' }] }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?station=测试点 A');
  await page.getByRole('button', { name: /需人工复核.*长期同向变化/ }).click();
  await expect(page).toHaveURL(/station=/);
  await expect(page.getByRole('radio', { name: 'AI 调查', exact: true })).toHaveAttribute('aria-checked', 'true');
  const target = page.getByText('接下来观察什么？');
  await expect(target).toBeInViewport();
  await expect(page).toHaveURL(/stationThread=report-session/);
  await expect(page.getByRole('main').getByTitle('测试分组巡检', { exact: true })).toBeVisible();
  await page.reload();
  await expect(target).toBeInViewport();
  await expect(page.getByRole('radio', { name: 'AI 调查', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: '开始新的测点调查' }).click();
  await expect(page).not.toHaveURL(/stationThread=/);
  await expect(target).toHaveCount(0);
  await page.goBack();
  await expect(target).toBeInViewport();
  await page.getByRole('radio', { name: '数据', exact: true }).click();
  await expect(page.getByRole('button', { name: /需人工复核.*长期同向变化/ })).toHaveAttribute('aria-current', 'true');
});

test('窄屏切换调查保留数据滚动、图表选区与追问草稿', async ({ page }) => {
  await mockApi(page);
  await page.route('**/api/stations/*/rainfall*', (route) => route.fulfill({ json: stationRainfall }));
  await page.route('**/api/stations/*/timeline*', (route) => route.fulfill({ json: stationTimeline }));
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto('/?station=测试点 A');
  const data = page.getByRole('region', { name: '测点数据' });
  const canvas = data.locator('canvas').first();
  await expect(canvas).toBeVisible();
  await canvas.scrollIntoViewIfNeeded();
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + 140);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + 140, { steps: 8 });
  await page.mouse.up();
  const ask = data.getByRole('toolbar', { name: '所选时间段' }).getByRole('button', { name: '问这段' });
  await expect(ask).toBeVisible();
  const originalCanvas = await canvas.elementHandle();
  const scrollTop = await data.evaluate((element) => element.scrollTop);
  await page.getByRole('radio', { name: 'AI 调查', exact: true }).click();
  await page.getByRole('textbox', { name: '输入监测问题' }).fill('也看一下东向');
  await page.getByRole('radio', { name: '数据', exact: true }).click();
  await expect(ask).toBeVisible();
  expect(await data.evaluate((element) => element.scrollTop)).toBe(scrollTop);
  expect(await canvas.evaluate((element, original) => element === original, originalCanvas)).toBe(true);
  await ask.click();
  const composer = page.getByRole('textbox', { name: '输入监测问题' });
  await expect(composer).toHaveValue('也看一下东向');
  const askTargets = page.getByRole('list', { name: '追问对象' });
  await expect(askTargets.getByRole('listitem')).toHaveText([/^测试点 A · 11月\d+日/]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  let runBody: { messages: { content: unknown }[]; ask_targets: { station_uuid: string; start: string; end: string }[] } | undefined;
  await page.route('**/api/sessions', (route) => route.fulfill({ json: { ...session, id: 'station-ask-session' } }));
  await page.route('**/api/sessions/station-ask-session', (route) => route.fulfill({ json: { ...session, id: 'station-ask-session' } }));
  await page.route('**/api/title', (route) => route.fulfill({ json: { title: '追问' } }));
  await page.route('**/api/sessions/station-ask-session/runs', (route) => {
    runBody = route.request().postDataJSON();
    return route.fulfill({ status: 503, json: { detail: '测试故障' } });
  });
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
  await expect.poll(() => runBody?.ask_targets.length).toBe(1);
  expect(runBody!.ask_targets[0]!.station_uuid).toBe(support.station_uuid);
  expect(Date.parse(runBody!.ask_targets[0]!.start)).toBeLessThan(Date.parse(runBody!.ask_targets[0]!.end));
  expect(JSON.stringify(runBody!.messages)).not.toContain('测试点 A');
  await expect(askTargets).toHaveCount(0);
});

test('测点状态、复制导出及引用定位依据时间窗口', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await mockApi(page);
  await page.route('**/api/sessions/report-session/state', (route) => route.fulfill({ json: { values: { messages: proseHistory() }, latest_run: null } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?threadId=report-session');

  const statuses = page.getByRole('list', { name: '测点状态' });
  await expect(statuses.getByRole('button').first()).toHaveAccessibleName('查看 测试点 A 需人工复核 的依据');
  await expect(statuses.getByRole('button').first()).toHaveAttribute('title', '长期同向变化');
  await expect(page.getByText('模型专用内容不得展示')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /已调查 1 个测点 · 2 项查询/ })).toBeVisible();

  const downloaded = page.waitForEvent('download');
  await page.locator('[data-role="assistant"]').last().getByRole('button', { name: '导出调查 PDF' }).click();
  const download = await downloaded;
  expect(download.suggestedFilename()).toBe('调查材料.pdf');
  const pdf = await readFile((await download.path())!);
  expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
  expect(pdf.length).toBeGreaterThan(10000);
  const structure = pdf.toString('latin1');
  expect(structure).toContain('/ToUnicode');
  expect(structure).not.toContain('/Subtype /Image');
  const fontBytes = await page.evaluate(() => performance.getEntriesByType('resource')
    .filter((entry) => new URL(entry.name).pathname.endsWith('.woff'))
    .reduce((bytes, resource) => bytes + (resource as PerformanceResourceTiming).decodedBodySize, 0));
  expect(fontBytes).toBeGreaterThan(0);
  expect(fontBytes).toBeLessThan(1_000_000);
  await download.saveAs(test.info().outputPath('调查材料.pdf'));
  await expect(page.locator('.print-report')).toHaveCount(0);

  const copy = page.locator('[data-role="assistant"]').last().getByRole('button', { name: '复制', exact: true });
  await copy.click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('测点状态：测试点 A：需人工复核；测试点 B：未见明显变化');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('### 一、数据现象');
  expect(copied).toContain('## 依据');
  expect(copied).not.toContain('#evidence-');

  await page.getByRole('button', { name: /查看依据 1：/ }).first().click();
  await expect(inspector(page).getByRole('heading', { name: '测试点 A' })).toBeVisible();
  await expect(inspector(page).getByRole('radio', { name: /08-01 至 11-03/ })).toHaveAttribute('aria-checked', 'true');

  await page.getByRole('button', { name: /查看依据 2：/ }).first().click();
  await expect(inspector(page).getByRole('radio', { name: /11-01 至 11-03/ })).toHaveAttribute('aria-checked', 'true');
  await inspector(page).getByRole('radio', { name: /08-01 至 11-03/ }).click();
  await page.getByRole('button', { name: /查看依据 2：/ }).first().click();
  await expect(inspector(page).getByRole('radio', { name: /11-01 至 11-03/ })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: /查看依据 2：/ }).first().click();
  await expect(inspector(page)).not.toBeVisible();
});

test('天气和计算引用直接打开对应依据，用户消息显示追问对象', async ({ page }) => {
  await mockApi(page);
  const computation = {
    type: 'tool', id: 'compute-result', tool_call_id: 'compute', name: 'compute', content: '模型专用内容不得展示', status: 'success',
    artifact: { version: 1, kind: 'computation', status: 'success', evidence_id: 'Ecmp', data: {
      description: '降雨前后北向变化对比', code: 'result = {}', inputs: [{ evidence_id: 'Elong', description: '位移' }],
      result: {
        降雨前_mm: 1.2, 降雨后_mm: 2.8,
        分段速率: {
          type: 'table', columns: ['时段', '天数', '起', '止', 'N速率(mm/day)', 'E速率(mm/day)', 'U速率(mm/day)', 'H速率(mm/day)'],
          rows: [
            ['全段', 95, '2026-08-01', '2026-11-03', 1, 2, 3, 4],
            ['末周', 7, '2026-10-28', '2026-11-03', 2, 3, 4, 5],
          ],
        },
      },
      truncated: false,
    } },
  };
  const history = [
    { type: 'human', id: 'question-1', content: '这段时间发生了什么？', additional_kwargs: { metadata: { ask_targets: [{
      station_uuid: support.station_uuid, station_name: '测试点 A', start: '2026-10-27T00:00+08:00', end: '2026-10-29T00:00+08:00',
    }] } } },
    { type: 'ai', id: 'query-1', content: [], tool_calls: [
      { id: 'gnss-long', name: 'get_displacement', args: {} },
      { id: 'weather', name: 'query_weather', args: {} },
      { id: 'compute', name: 'compute', args: {} },
    ] },
    { ...gnssResult('gnss-long', '2026-08-01 00:00:00'), artifact: { ...gnssResult('gnss-long', '2026-08-01 00:00:00').artifact, evidence_id: 'Elong' } },
    weather, computation,
    { type: 'ai', id: 'answer-1', content: '北向持续变化。[1](#evidence-Elong)\n\n10 月 27 日降雨 18.2 mm。[2](#evidence-Ewea) 降雨后北向变化略大。[3](#evidence-Ecmp)' },
  ];
  await page.route('**/api/sessions/report-session/state', (route) => route.fulfill({ json: { values: { messages: history }, latest_run: null } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?threadId=report-session');

  await expect(page.locator('[data-role="user"]').getByRole('list', { name: '追问对象' })).toHaveText('测试点 A · 10月27日–10月28日');
  await expect(page.locator('[data-slot="evidence-card"]').filter({ hasText: '测试点 A 同期天气' })).toContainText('10-26 至 10-28');
  await expect(page.locator('[data-slot="evidence-card"]').filter({ hasText: /\[\d\]/ })).toHaveCount(0);

  await page.getByRole('button', { name: /查看依据 2：/ }).click();
  await expect(inspector(page).getByRole('heading', { name: '测试点 A' })).toBeVisible();
  await expect(inspector(page).getByRole('tab', { name: '天气', exact: true })).toHaveAttribute('aria-selected', 'true');

  await page.getByRole('button', { name: /查看依据 3：/ }).click();
  await expect(inspector(page).getByRole('heading', { name: '降雨前后北向变化对比' })).toBeVisible();
  await expect(inspector(page).getByText('2.8', { exact: true })).toBeVisible();
  const period = inspector(page).getByRole('button', { name: /查看曲线/ });
  await expect(period).toHaveCount(1);
  await period.click();
  await inspector(page).getByRole('button', { name: /北向/ }).first().click();
  await inspector(page).getByRole('button', { name: '问这段', exact: true }).click();
  await expect(page.getByRole('list', { name: '追问对象' }).last()).toContainText('北向位移');
  await inspector(page).getByRole('button', { name: '计算表' }).click();
  await expect(period).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await inspector(page).getByRole('button', { name: '关闭依据' }).click();
  await expect(inspector(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /查看依据 3：/ })).toBeFocused();
});

for (const width of [320, 390, 1440]) {
  test(`${width}px 调查过程在回答顶部、相似窗口折叠，核查后返回阅读位置`, async ({ page }) => {
    await mockApi(page);
    await page.route('**/api/sessions/report-session/state', (route) => route.fulfill({ json: { values: { messages: proseHistory() }, latest_run: null } }));
    const chartErrors: string[] = [];
    page.on('console', (message) => {
      if (message.text().includes('[ECharts]')) {
        chartErrors.push(message.text());
      }
    });
    let runs = 0;
    await page.route('**/api/sessions/*/runs', (route) => {
      runs += 1;
      return route.abort();
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/?threadId=report-session');
    const cards = page.locator('[data-slot="evidence-card"]');
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0)).toHaveAttribute('data-state', 'open');
    await expect(cards.nth(1)).toHaveAttribute('data-state', 'closed');
    await cards.nth(0).scrollIntoViewIfNeeded();
    await expect(cards.nth(0).locator('canvas')).toBeVisible();
    const answer = page.getByText('测试点 A 需要优先复核，测试点 B 未见明显变化。', { exact: true });
    const process = page.locator('[data-slot="investigation"]');
    const processBox = (await process.boundingBox())!;
    expect(processBox.y).toBeLessThan((await answer.boundingBox())!.y);
    expect(processBox.height).toBeLessThan(120);
    await answer.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `test-results/answer-${width}.png`, animations: 'disabled' });
    const entry = cards.nth(1).getByRole('button', { name: '展开测试点 A 位移', exact: true });
    await entry.click({ trial: true });
    const entryTop = (await entry.boundingBox())!.y;
    await page.screenshot({ path: `test-results/reading-${width}.png`, animations: 'disabled' });
    await entry.click();
    await expect(inspector(page).getByRole('radio', { name: /11-01 至 11-03/ })).toHaveAttribute('aria-checked', 'true');
    await inspector(page).getByRole('button', { name: '关闭依据' }).click();
    await expect(inspector(page)).toHaveCount(0);
    await expect(entry).toBeFocused();
    if (width < 1024) {
      await expect.poll(async () => Math.abs((await entry.boundingBox())!.y - entryTop)).toBeLessThan(3);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(runs).toBe(0);
    expect(chartErrors).toEqual([]);
  });
}

test('今日页只列建议调查的测点，点击进入测点页直接看数据，不调用模型', async ({ page }) => {
  await mockApi(page);
  await page.route('**/api/inspections/latest', (route) => route.fulfill({ json: inspection }));
  let runRequests = 0;
  await page.route('**/api/sessions/*/runs', (route) => {
    runRequests += 1;
    return route.abort();
  });
  const timelineQueries: string[] = [];
  const timelineStations: string[] = [];
  await page.route('**/api/stations/*/rainfall*', (route) => route.fulfill({ json: stationRainfall }));
  await page.route('**/api/stations/*/timeline*', (route) => {
    const url = new URL(route.request().url());
    timelineQueries.push(url.search);
    timelineStations.push(decodeURIComponent(url.pathname.split('/').at(-2)!));
    return route.fulfill({ json: stationTimeline });
  });
  await page.setViewportSize({ width: 320, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/?page=home');

  await expect(page.getByRole('heading', { name: /3 个测点.*1 个.*建议调查/ })).toBeVisible();
  expect(await page.getByRole('region', { name: '今日页面', exact: true }).evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  await expect(page.getByRole('list', { name: '建议调查的测点' }).getByRole('button', { name: /^查看 / })).toHaveCount(1);
  const attention = page.getByRole('list', { name: '建议调查的测点' });
  await expect(attention.getByText('北向持续变化')).toBeVisible();
  await expect(attention.getByRole('list', { name: '初筛线索' })).not.toContainText('mm');
  await expect(attention.getByText('新出现')).toBeVisible();
  await expect(attention.getByText('上次调查 · 持续关注')).toBeVisible();
  await expect(page.getByRole('button', { name: /1 个未见明显变化.*1 个数据待核查.*全部测点/ })).toBeVisible();

  await page.getByRole('button', { name: '查看 测试点 A' }).click();
  await expect(page).toHaveURL(/station=/);
  await expect(page.getByRole('heading', { name: '测试点 A' })).toBeVisible();
  await expect(page.getByText('本窗口净变化')).toBeVisible();
  await expect(page.getByRole('img', { name: '测试点 A 位移时间轴' })).toBeVisible();
  await expect(page.getByRole('list', { name: '强降雨过程' })).toContainText('11-03');
  await expect(page.getByRole('list', { name: '强降雨过程' })).toContainText('+0.08 → +0.21');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  expect(runRequests).toBe(0);

  await page.getByRole('radio', { name: '30 天' }).click();
  await expect.poll(() => timelineQueries.at(-1)).toBe('?days=30');

  await page.getByRole('button', { name: '自定义' }).click();
  await page.getByLabel('开始日期').fill('2026-10-01');
  await page.getByLabel('结束日期').fill('2026-10-20');
  await page.getByRole('button', { name: '查看' }).click();
  await expect.poll(() => timelineQueries.at(-1)).toBe('?begin=2026-10-01&end=2026-10-20');
  await expect(page.getByText('2026-10-01 至 2026-10-20')).toBeVisible();
  await page.reload();
  await expect.poll(() => timelineQueries.at(-1)).toBe('?begin=2026-10-01&end=2026-10-20');
  await expect(page.getByText('2026-10-01 至 2026-10-20')).toBeVisible();

  await page.getByRole('button', { name: '自定义' }).click();
  await expect(page.getByLabel('开始日期')).toHaveValue('2026-10-01');
  await expect(page.getByLabel('结束日期')).toHaveValue('2026-10-20');
  await page.getByLabel('结束日期').fill('2026-10-21');
  await page.getByRole('button', { name: '查看' }).click();
  await expect.poll(() => timelineQueries.at(-1)).toBe('?begin=2026-10-01&end=2026-10-21');
  await expect(page.getByText('2026-10-01 至 2026-10-21')).toBeVisible();

  expect(timelineStations).not.toContain('测试点 B');
  await page.getByRole('button', { name: '对比测点' }).click();
  await page.getByRole('checkbox', { name: /测试点 B/ }).check();
  await page.getByRole('button', { name: '完成', exact: true }).click();
  await expect.poll(() => timelineStations).toContain('测试点 B');

  await page.getByRole('button', { name: /需人工复核.*长期同向变化/ }).click();
  await expect(page).toHaveURL(/station=/);
  await expect(page.getByRole('complementary', { name: 'AI 调查' }).getByText(fallbackText)).toBeVisible();
  expect(runRequests).toBe(0);
});

test('全站可选视觉初判，专项服务失败时不改发普通巡检', async ({ page }) => {
  await mockApi(page);
  let ordinaryRuns = 0;
  await page.route('**/api/inspections', (route) => {
    ordinaryRuns += 1;
    return route.fulfill({ status: 202, json: { id: 'ordinary' } });
  });
  await page.route('**/api/lab/scopes', (route) => route.fulfill({ json: { groups: [] } }));
  await page.route('**/api/lab/inspections*', (route) => {
    if (route.request().method() === 'POST') {
      return route.fulfill({ status: 409, json: { detail: 'busy' } });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto('/?page=home');
  await page.getByRole('button', { name: '巡检', exact: true }).click();
  await page.getByRole('checkbox', { name: '加入视觉初判' }).check();
  await page.getByRole('button', { name: '开始巡检' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveText('巡检未能启动，请稍后重试。');
  expect(ordinaryRuns).toBe(0);
});

test('巡检中断后可重新启动，显示进度并恢复结果', async ({ page }) => {
  await mockApi(page);
  let state: Record<string, unknown> = {
    running: null, inspection: null, stations: [],
    latest_attempt: { id: 'interrupted-run', status: 'interrupted', finished_at: '2026-11-09T08:30:00+08:00', total_stations: 3, completed_stations: 1 },
  };
  let startCount = 0;
  await page.route('**/api/inspections/latest', (route) => route.fulfill({ json: state }));
  await page.route('**/api/inspections', (route) => {
    startCount += 1;
    state = {
      running: { total_stations: 3, completed_stations: 1 },
      latest_attempt: { id: 'inspection-2', status: 'running', finished_at: null, total_stations: 3, completed_stations: 1 },
      inspection: null, stations: [],
    };
    return route.fulfill({ status: 202, json: { id: 'inspection-2' } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?page=home');

  await expect(page.getByRole('heading', { name: '今日巡检' })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('巡检已中断');
  const input = page.getByRole('textbox', { name: '输入监测问题' });
  await expect(input).not.toBeVisible();
  await page.route('**/api/lab/scopes', (route) => route.fulfill({ json: { groups: [] } }));
  await page.route('**/api/lab/inspections*', (route) => route.fulfill({ json: [] }));
  await page.getByRole('button', { name: '巡检', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: '加入视觉初判' })).not.toBeChecked();
  await page.getByRole('button', { name: '开始巡检' }).click();
  await expect(page.getByRole('button', { name: '巡检中 1/3' })).toBeDisabled();
  expect(startCount).toBe(1);

  state = inspection;
  await expect(page.getByRole('heading', { name: /1 个.*建议调查/ })).toBeVisible({ timeout: 6000 });
  await expect(page.getByRole('button', { name: '巡检', exact: true })).toBeEnabled();
  await expect(input).not.toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('测点列表按分组查看时显示分组地图，平台异常状态只在异常时标出', async ({ page }) => {
  await mockApi(page);
  await page.route('**/api/map-config', (route) => route.fulfill({ json: { amap_token: null } }));
  await page.route('**/api/stations', (route) => route.fulfill({ json: [
    { station_uuid: '测试点 A', station_name: '测试点 A', group_name: 'K3 分组', station_type: '移动站RTK模式', latitude: 30.1, longitude: 103.5, platform_status: null },
    { station_uuid: '测试点 B', station_name: '测试点 B', group_name: 'K3 分组', station_type: '移动站RTK模式', latitude: 30.101, longitude: 103.501, platform_status: '离线' },
    { station_uuid: '测试点 D', station_name: '测试点 D', group_name: 'K5 分组', station_type: '移动站RTK模式', latitude: 31, longitude: 104, platform_status: null },
  ] }));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/?page=stations');

  const list = page.getByRole('list', { name: '测点列表' });
  await expect(list.getByText('离线')).toHaveCount(1);
  await expect(page.getByRole('region', { name: '测点位置与水平位移方向' })).toHaveCount(0);

  await page.getByRole('button', { name: /^K3 分组/ }).click();
  await expect(page.getByRole('region', { name: '测点位置与水平位移方向' })).toBeVisible();
  await expect(list.getByRole('button')).toHaveCount(2);
});

const weather = {
  type: 'tool', id: 'weather-result', tool_call_id: 'weather', name: 'query_weather', content: '模型专用内容不得展示', status: 'success',
  artifact: { version: 1, kind: 'weather', status: 'success', evidence_id: 'Ewea', data: {
    ok: true, location: { station_uuid: support.station_uuid, station_name: '测试点 A', latitude: 30.1, longitude: 103.5 },
    query: { timezone: 'Asia/Shanghai', history_start_date: '2026-10-26', history_end_date: '2026-10-28', forecast_days: 0 },
    history: { daily: { time: ['2026-10-26', '2026-10-27', '2026-10-28'], precipitation_sum: [3, 18.2, 6] } },
  } },
};

for (const timezoneId of ['Asia/Shanghai', 'UTC']) {
  test.describe('正文图追问 · ' + timezoneId, () => {
    test.use({ timezoneId });
    test('分别附上位移、降雨和原依据，失败后选区不回到输入框', async ({ page }) => {
      await mockApi(page);
      const history = [
        messages[0],
        { type: 'ai', id: 'query-1', content: [], tool_calls: [
          { id: 'gnss', name: 'get_displacement', args: {} }, { id: 'weather', name: 'query_weather', args: {} },
        ] },
        withEvidence(gnssResult('gnss', '2026-10-26 00:00:00'), 'Egnss'), weather,
        { type: 'ai', id: 'answer-1', content: '看位移。[1](#evidence-Egnss)\n\n同期降雨。[2](#evidence-Ewea)' },
      ];
      await page.route('**/api/sessions/report-session/state', (route) => route.fulfill({ json: { values: { messages: history }, latest_run: null } }));
      await page.route('**/api/sessions/report-session/runs', (route) => route.fulfill({ status: 503, json: { detail: '测试故障' } }));
      await page.setViewportSize({ width: 1100, height: 900 });
      await page.goto('/?threadId=report-session');
      const chart = page.getByRole('img', { name: /测试点 A .*位移曲线/ }).first();
      await expect(chart.locator('canvas').first()).toBeVisible();
      const composer = page.getByRole('textbox', { name: '输入监测问题' });
      const chips = page.getByRole('list', { name: '追问对象' });
      const drag = async (y: number) => {
        await chart.scrollIntoViewIfNeeded();
        const box = (await chart.boundingBox())!;
        const x = (fraction: number) => box.x + 48 + (box.width - 60) * fraction;
        await page.mouse.move(x(0.2), box.y + y);
        await page.mouse.down();
        await page.mouse.move(x(0.3), box.y + y, { steps: 8 });
        await page.mouse.up();
      };
      await drag(100);
      await page.getByRole('toolbar', { name: '所选时间段' }).getByRole('button', { name: '问这段', exact: true }).click();
      await expect(composer).toHaveValue('');
      await expect(chips).toContainText('位移');
      await composer.fill('这一段变化和雨量有时间上的关系吗？');
      await drag(240);
      await page.getByRole('toolbar', { name: '所选时间段' }).getByRole('button', { name: '问这段降雨' }).click();
      await expect(composer).toHaveValue('这一段变化和雨量有时间上的关系吗？');
      await expect(chips).toContainText('10月27日–10月28日降雨');
      const request = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/runs'));
      await page.getByRole('button', { name: '发送消息', exact: true }).click();
      const body = (await request).postDataJSON();
      expect(body.ask_targets).toMatchObject([
        { kind: 'displacement', evidence_id: 'Egnss' },
        { kind: 'rainfall', evidence_id: 'Ewea', start: '2026-10-26T16:00:00.000Z', end: '2026-10-28T16:00:00.000Z' },
      ]);
      await expect(page.getByRole('alert').filter({ hasText: '本次回答未完成。' })).toBeVisible();
      await expect(chips).toHaveCount(0);
    });
  });
}

test.describe('触屏正文图', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test('点天气柱可把单日雨量附到输入框', async ({ page }) => {
    await mockApi(page);
    const history = [
      messages[0],
      { type: 'ai', id: 'query-1', content: [], tool_calls: [{ id: 'weather', name: 'query_weather', args: {} }] },
      weather,
      { type: 'ai', id: 'answer-1', content: '看同期降雨。[1](#evidence-Ewea)' },
    ];
    await page.route('**/api/sessions/report-session/state', (route) => route.fulfill({ json: { values: { messages: history }, latest_run: null } }));
    await page.goto('/?threadId=report-session');
    const chart = page.getByRole('img', { name: '逐日降雨柱状图' });
    await expect(chart.locator('canvas')).toBeVisible();
    await chart.tap({ position: { x: 170, y: 65 } });
    await page.getByRole('button', { name: '问 10-27 降雨' }).tap();
    const input = page.getByRole('textbox', { name: '输入监测问题' });
    await expect(input).toHaveValue('');
    await expect(page.getByRole('list', { name: '追问对象' })).toHaveText('10月27日降雨 · 测试点 A');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  });
});

test('历史空窗可回到最近一次巡检实际有数据的日期', async ({ page }) => {
  await mockApi(page);
  const lastObserved = '2026-11-02 15:00:00';
  await page.route('**/api/inspections/latest', (route) => route.fulfill({ json: {
    ...inspection,
    stations: [inspectionRow('测试点 A', '建议调查', {
      metrics: { last_observed_at: lastObserved },
      findings: inspection.stations[0]!.findings,
    })],
  } }));
  await page.route('**/api/stations/*/rainfall*', (route) => route.fulfill({ json: stationRainfall }));
  await page.route('**/api/stations/*/timeline*', (route) => {
    const begin = new URL(route.request().url()).searchParams.get('begin');
    return route.fulfill({ json: { ...stationTimeline, series: {
      ...stationTimeline.series,
      points: begin === '2026-11-02' ? [{ time: lastObserved, n: 100, e: 200, u: 300 }] : [],
    } } });
  });
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/?station=测试点 A');
  await page.getByRole('button', { name: '自定义' }).click();
  await page.getByRole('textbox', { name: '开始日期' }).fill('2026-10-01');
  await page.getByRole('textbox', { name: '结束日期' }).fill('2026-10-03');
  await page.getByRole('button', { name: '查看', exact: true }).click();
  await expect(page.getByText('2026-10-01 至 2026-10-03')).toBeVisible();
  await expect(page.getByRole('region', { name: '测点数据' }).getByText('北向持续变化', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '查看 2026-11-02 巡检观测' }).click();
  await expect(page.getByText('最后观测 2026-11-02 15:00')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('巡检报告从本批次取得重点站、质量和截止时间，支持双格式', async ({ page }) => {
  await mockApi(page);
  const batch = {
    inspection_id: 'batch1', label: '示例分组', total: 2, attention: 1, cutoff: '2026-11-03T16:00:00',
    rows: [
      { station_name: '甲站', group_name: '示例分组', screening: '建议调查', triggers: [{text: '北向持续变化'}], quality: [] },
      { station_name: '乙站', group_name: '示例分组', screening: '数据不足', triggers: [], quality: [{text: '有效观测不足'}] },
    ],
  };
  const history = [
    messages[0],
    { type: 'ai', id: 'inspect', content: '', tool_calls: [{id: 'batch', name: 'run_inspection', args: {}}] },
    { type: 'tool', id: 'result', name: 'run_inspection', tool_call_id: 'batch', content: '仅模型可读',
      artifact: { version: 1, status: 'success', kind: 'inspection_brief', evidence_id: 'Eeff123', data: batch } },
    { type: 'ai', id: 'reply', content: '甲站建议调查。[1](#evidence-Eeff123)' },
  ];
  await page.route('**/api/sessions/report-session/state', (route) =>
    route.fulfill({ json: { values: { messages: history }, latest_run: null } }));
  const requested: string[] = [];
  await page.route('**/api/lab/inspections/batch1/report*', (route) => {
    requested.push(new URL(route.request().url()).search);
    return route.fulfill({ json: batch });
  });
  await page.goto('/?threadId=report-session');
  const markdownFile = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出巡检报告' }).click();
  await page.getByRole('menuitem', { name: 'Markdown', exact: true }).click();
  const markdown = await readFile((await (await markdownFile).path())!, 'utf8');
  expect(markdown).toContain('2026-11-03 16:00:00');
  expect(markdown).toContain('1 个建议调查　1 个数据不足');
  expect(markdown).toContain('## 优先复核');
  expect(markdown).toContain('北向持续变化');
  expect(markdown).toContain('有效观测不足');
  expect(markdown).not.toContain('仅模型可读');
  const pdf = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出巡检报告' }).click();
  await page.getByRole('menuitem', { name: '简版 PDF' }).click();
  await (await pdf).saveAs(test.info().outputPath('监测巡检报告.pdf'));
  expect(requested).toEqual(['?include_images=false']);
  const illustrated = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出巡检报告' }).click();
  await page.getByRole('menuitem', { name: '含附图 PDF' }).click();
  expect((await illustrated).suggestedFilename()).toContain('含附图');
  expect(requested).toEqual(['?include_images=false', '']);
});

test('观测不足仍能查看实测图，手机放大后可以返回原位置', async ({ page }) => {
  await mockApi(page);
  await page.setViewportSize({ width: 375, height: 812 });
  const history = [
    messages[0],
    { type: 'ai', id: 'review', content: '', tool_calls: [{ id: 'review-call', name: 'review_deformation_intervals', args: {} }] },
    { type: 'tool', id: 'review-result', name: 'review_deformation_intervals', tool_call_id: 'review-call', content: '',
      artifact: { version: 1, status: 'partial', evidence_id: 'Eeff124', kind: 'navr_review', data: {
        ...support, station_name: '测试点 A', origin: '2025-12-29', state: 'insufficient',
        intervals: [], candidates: [], anchors: [], images: [preview], limitations: ['可比观测不足一年'],
      } } },
    { type: 'ai', id: 'review-reply', content: '本次未进行长期判读。[1](#evidence-Eeff124)' },
  ];
  await page.route('**/api/sessions/report-session/state', (route) =>
    route.fulfill({ json: { values: { messages: history }, latest_run: null } }));
  await page.goto('/?threadId=report-session');
  const expand = page.getByRole('button', { name: '放大查看测试点 A · 日位移总览' });
  await expand.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/相对 2025-12-29/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(expand).toBeFocused();
});

test('同窗长期复核只输出可核算的观测摘要，跨窗保留回答和原始限制', async ({ page }) => {
  await mockApi(page);
  const daily = gnssResult('daily', support.begin_time);
  const data = daily.artifact.data;
  const window = { begin_time: '2026-11-01 15:00:00', end_time: '2026-11-03 15:00:00' };
  const series = {
    ...daily,
    artifact: {
      ...daily.artifact, evidence_id: 'Eaa1122',
      data: {
        ...data, ...window,
        points: data.points.map((point) => ({ ...point, time: point.time.replace('00:00:00', '15:00:00') })),
        sampling: { mode: 'sample_times', sample_times: ['15:00'] },
        quality: { expected: 3, missing: 1, coordinate_excluded: 1, off_calendar: 0, coordinate_note: '核对坐标基准' },
      },
    },
  };
  const review = {
    ...support, ...window, station_name: '测试点 A', state: 'insufficient', origin: '2026-11-01', span: 3,
    intervals: [], candidates: [], anchors: [], images: [preview],
    limitations: ['可比观测不足一年', '核对坐标基准'],
  };
  await page.route('**/api/sessions/report-session/state', (route) => route.fulfill({ json: {
    values: { messages: [
      messages[0],
      { type: 'ai', id: 'query', content: '', tool_calls: [
        { id: 'daily', name: 'get_displacement', args: {} },
        { id: 'review', name: 'review_deformation_intervals', args: {} },
      ] },
      series,
      { type: 'tool', id: 'review-result', name: 'review_deformation_intervals', tool_call_id: 'review', content: '',
        artifact: { version: 1, status: 'partial', evidence_id: 'Ebb1122', kind: 'navr_review', data: review } },
      { type: 'ai', id: 'reply', content: '复核原文 [1](#evidence-Eaa1122) [2](#evidence-Ebb1122)' },
    ] }, latest_run: null,
  } }));
  async function markdown() {
    const file = page.waitForEvent('download');
    await page.getByRole('button', { name: '导出为 Markdown' }).last().click();
    return readFile((await (await file).path())!, 'utf8');
  }
  await page.goto('/?threadId=report-session');
  const text = await markdown();
  expect(text).toContain('暂不能判断长期活动区间 [2]');
  expect(text).toContain('首末有效观测净变化 [1]');
  expect(text).toContain('+2.0 mm');
  expect(text).toContain('坐标不相容 1 天，其余缺测 0 天');
  expect(text.split('核对坐标基准')).toHaveLength(2);
  expect(text).not.toContain('复核原文');

  review.begin_time = '2026-10-01 00:00:00';
  await page.reload();
  const full = await markdown();
  expect(full).toContain('复核原文 [1] [2]');
  expect(full).not.toContain('复核摘要');
});

test('调查进行中切换观测窗口，后续工具和回答完成都不覆盖选择', async ({ page }) => {
  await mockApi(page);
  const history = proseHistory();
  await page.route('**/api/sessions/report-session/state', (route) => route.fulfill({
    json: { values: { messages: [history[0]] }, latest_run: { status: 'running' } },
  }));
  await page.addInitScript(() => {
    const fetch = window.fetch;
    window.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.endsWith('/runs/active')) return fetch(input, init);
      const stream = new ReadableStream({
        start(controller) {
          window.addEventListener('test-retry', () => {
            controller.enqueue(new TextEncoder().encode('event: custom\ndata: {"type":"model_retry"}\n\n'));
          });
          window.addEventListener('test-message', (event) => {
            const data = (event as CustomEvent).detail;
            if (!data) {
              controller.close();
              return;
            }
            controller.enqueue(new TextEncoder().encode('event: messages/complete\ndata: ' + JSON.stringify([data]) + '\n\n'));
          });
          document.body.dataset.stream = 'connected';
        },
      });
      return Promise.resolve(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }));
    };
  });
  await page.goto('/?threadId=report-session');
  await expect(page.locator('body')).toHaveAttribute('data-stream', 'connected');
  const emit = (detail: unknown) => page.evaluate((value) => {
    window.dispatchEvent(new CustomEvent('test-message', { detail: value }));
  }, detail);
  await expect(page.getByText('正在分析问题…')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('test-retry')));
  await expect(page.getByText('正在重新连接…')).toBeVisible();
  await emit(history[1]);
  await emit(history[3]);
  await expect(page.getByText('正在重新连接…')).toHaveCount(0);
  await page.getByRole('button', { name: /测试点 A.*11-01 至 11-03/ }).first().click();
  await emit(history[2]);
  const long = inspector(page).getByRole('radio', { name: /08-01 至 11-03/ });
  await long.click();
  await expect(long).toHaveAttribute('aria-checked', 'true');
  await emit(history.at(-1));
  await emit(null);
  await expect(page.getByRole('button', { name: '导出调查 PDF' }).last()).toBeVisible();
  await expect(long).toHaveAttribute('aria-checked', 'true');
});

test('失效测点链接不重复请求，可以直接回到测点列表', async ({ page }) => {
  await mockApi(page);
  const responses: string[] = [];
  // 开发模式挂载时被取消的请求没有收到响应，不能算作收到 404 后的重试。
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    if (response.status() === 404 && path.startsWith('/api/stations/missing/')) {
      responses.push(path.split('/').at(-1)!);
    }
  });
  for (const resource of ['timeline', 'rainfall']) {
    await page.route('**/api/stations/missing/' + resource + '*', (route) => {
      return route.fulfill({ status: 404, json: { detail: '测点不存在。' } });
    });
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/?station=missing');
  await expect(page.getByRole('alert').filter({ hasText: '找不到这个测点' })).toBeVisible();
  await expect.poll(() => responses.toSorted()).toEqual(['rainfall', 'timeline']);
  await page.getByRole('button', { name: '查看测点列表' }).click();
  await expect(page).toHaveURL(/page=stations/);
});

test('今日只预填调查，用户能继续编辑，取消不会创建会话', async ({ page }) => {
  await mockApi(page);
  let submissions = 0;
  await page.route('**/api/inspections/latest', (route) => route.fulfill({ json: inspection }));
  await page.route('**/api/sessions', (route) => {
    submissions++;
    return route.abort();
  });
  await page.goto('/?page=home');
  await expect(page.getByRole('textbox', { name: '输入监测问题' })).toHaveCount(0);
  await page.getByRole('button', { name: '发起调查 测试点 A' }).click();
  const input = page.getByRole('textbox', { name: '输入监测问题' });
  await expect(input).toHaveValue(/测试点 A/);
  await input.fill('我想调整时间');
  await page.getByRole('button', { name: '今日', exact: true }).click();
  await page.getByRole('button', { name: '新调查', exact: true }).click();
  await expect(input).toHaveValue('我想调整时间');
  expect(submissions).toBe(0);
});
