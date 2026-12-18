import { expect, test, type Page } from '@playwright/test';

const session = {
  id: 'station-inspector', name: '测试分组巡检', archived: false,
  created_at: '2026-11-09T00:00:00Z', updated_at: '2026-11-09T01:00:00Z',
};

const axisSummary = { count: 3, change: 0.002 };

const gnssResult = (id: string, stationName: string, beginDay: string, points: Array<[string, number | null]>) => ({
  type: 'tool', id: `${id}-result`, tool_call_id: id, name: 'get_displacement',
  content: '模型专用内容不得展示', status: 'success',
  artifact: {
    version: 1, kind: 'gnss_series', status: 'success',
    data: {
      station_uuid: stationName === '测试点 A' ? 'test-a' : 'test-b',
      station_name: stationName, begin_time: `${beginDay} 00:00:00`, end_time: '2026-11-03 00:00:00',
      timezone: 'Asia/Shanghai', total_points: points.length, returned_points: points.length, downsampled: false,
      points: points.map(([time, north]) => ({ time, n: north, e: 200.002, u: 300.003 })),
      summary: {
        n: axisSummary, e: axisSummary, u: axisSummary,
        gaps: [{ from: '2026-11-02 00:00:00', to: '2026-11-02 06:00:00', missing_hours: 6 }],
      },
    },
    sources: [{ name: '自动化测试数据' }],
  },
});

const points: Array<[string, number | null]> = [
  ['2026-11-01 00:00:00', 100.001],
  ['2026-11-02 00:00:00', null],
  ['2026-11-03 00:00:00', 100.003],
];

const messages = [
  { type: 'human', id: 'question-1', content: '查看测试分组近期变化' },
  { type: 'ai', id: 'query-1', content: [], tool_calls: [
    { id: 'gnss-a', name: 'get_displacement', args: {} },
    { id: 'gnss-b', name: 'get_displacement', args: {} },
    { id: 'weather-failed', name: 'query_weather', args: {} },
  ] },
  gnssResult('gnss-a', '测试点 A', '2026-11-01', points),
  gnssResult('gnss-b', '测试点 B', '2026-11-01', points),
  { type: 'tool', id: 'weather-result', tool_call_id: 'weather-failed', name: 'query_weather',
    status: 'error', content: '气象服务暂不可用，未取得本次降雨数据。' },
  { type: 'ai', id: 'answer-1', content: [
    { type: 'reasoning', reasoning: 'PRIVATE_CHAIN_SHOULD_NOT_RENDER' },
    { type: 'text', text: '测试点 A 需要优先复核。气象数据本次未取得，暂不能核查降雨关联。' },
  ] },
];

async function openInvestigation(page: Page, width: number, history: readonly unknown[] = messages) {
  await page.route('**/api/stations', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/inspections/latest', (route) => route.fulfill({ json: { running: null, latest_attempt: null, inspection: null, stations: [] } }));
  await page.route('**/api/sessions?*', (route) => route.fulfill({ json: [session] }));
  await page.route('**/api/sessions/station-inspector', (route) => route.fulfill({ json: session }));
  await page.route('**/api/sessions/station-inspector/state', (route) => route.fulfill({
    json: { values: { messages: history }, latest_run: { id: 'run-1', status: 'success' } },
  }));
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/?threadId=station-inspector');
  await expect(page.getByText('测试点 A 需要优先复核')).toBeVisible();
}

const inspector = (page: Page) => page.locator('[data-station-inspector]');
const stationEntry = (page: Page) => page.getByRole('button', { name: '查看 测试点 A 的依据' });

test('部分查询失败时只标明失败项，重新生成保留在回答操作区', async ({ page }) => {
  const history = messages.map((message) => {
    if (message.id !== 'weather-result') {
      return message;
    }
    const reason = '气象数据源暂时无法连接。';
    return {
      ...message,
      artifact: {
        version: 1, kind: 'acquisition_failure', status: 'error',
        data: { station_name: '测试点 A', requested_station: '测试点 A', station_uuid: 'test-a', message: reason },
        error: { code: 'unavailable', category: 'upstream', message: reason, retryable: true },
      },
    };
  });
  await openInvestigation(page, 320, history);
  const process = page.locator('[data-slot="investigation"]');
  const summary = process.getByRole('button', { name: '已完成 2 项 · 1 项失败' });
  await expect(summary).toHaveAttribute('aria-expanded', 'false');
  await summary.click();
  await expect(process.getByText('天气查询失败')).toBeVisible();
  await expect(process).not.toContainText('气象数据源暂时无法连接');
  await expect(process.getByRole('button', { name: /重试|重新生成/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '重新生成', exact: true })).toHaveCount(1);
});

test('320px 测点时间轴可打开并恢复草稿与焦点', async ({ page }) => {
  await openInvestigation(page, 320);
  const input = page.getByRole('textbox', { name: '输入监测问题' });
  await input.fill('保留的追问草稿');

  await expect(page.getByText('气象服务暂不可用，未取得本次降雨数据。')).toHaveCount(0);
  await expect(page.getByText('测试点 A 需要优先复核。气象数据本次未取得，暂不能核查降雨关联。')).toBeVisible();
  await expect(page.getByText('PRIVATE_CHAIN_SHOULD_NOT_RENDER')).toHaveCount(0);
  await expect(page.getByText('模型专用内容不得展示')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  const processHeight = (await page.locator('[data-slot="investigation"]').boundingBox())!.height;
  expect(processHeight).toBeLessThan(180);

  await stationEntry(page).click();
  await expect(inspector(page).getByRole('heading', { name: '测试点 A' })).toBeVisible();
  await expect(inspector(page).locator('canvas').first()).toBeVisible();
  const box = (await inspector(page).boundingBox())!;
  expect(box.y).toBe(0);
  expect(box.height).toBe(900);
  expect(box.x + box.width).toBeCloseTo(320);
  expect(box.width).toBe(320);
  expect(await inspector(page).evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

  await page.getByRole('tab', { name: '明细' }).click();
  await inspector(page).getByText(/^原始坐标/).click();
  await expect(inspector(page).getByRole('cell', { name: '—', exact: true })).toBeVisible();
  await expect(inspector(page).getByText('自动化测试数据')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(inspector(page)).toHaveCount(0);
  await expect(input).toHaveValue('保留的追问草稿');
  await expect(stationEntry(page)).toBeFocused();
  await expect(input).toBeInViewport();
});

test('框选时间段后就地追问或放大，还原后恢复完整窗口', async ({ page }) => {
  await openInvestigation(page, 1440);
  await page.getByRole('textbox', { name: '输入监测问题' }).fill('也看看东向变化');
  await stationEntry(page).click();
  const canvas = inspector(page).locator('canvas').first();
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + 140);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + 140, { steps: 8 });
  await page.mouse.up();

  const selectionBar = inspector(page).getByRole('toolbar', { name: '所选时间段' });
  await expect(selectionBar.getByRole('button', { name: '问这段' })).toBeVisible();
  const originalCanvas = await canvas.elementHandle();
  await page.getByRole('navigation', { name: '快捷导航' }).getByRole('button', { name: '设置' }).click();
  await page.getByRole('menuitem', { name: /外观/ }).click();
  await page.getByRole('menuitemradio', { name: '深色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(selectionBar.getByRole('button', { name: '问这段' })).toBeVisible();
  expect(await canvas.evaluate((element, original) => element === original, originalCanvas)).toBe(true);
  await inspector(page).getByRole('tab', { name: '明细', exact: true }).click();
  await expect(canvas).toBeHidden();
  await inspector(page).getByRole('tab', { name: '时间轴', exact: true }).click();
  await expect(canvas).toBeVisible();
  await expect(selectionBar.getByRole('button', { name: '问这段' })).toBeVisible();
  expect(await canvas.evaluate((element, original) => element === original, originalCanvas)).toBe(true);

  await selectionBar.getByRole('button', { name: '问这段' }).click();
  const input = page.getByRole('textbox', { name: '输入监测问题' });
  await expect(input).toHaveValue('也看看东向变化');
  await expect(page.getByRole('list', { name: '追问对象' }).getByRole('listitem')).toHaveText([/^测试点 A · 11月\d+日/]);
  await expect(input).toBeFocused();

  await expect(selectionBar).toHaveCount(0);

  await page.mouse.move(box.x + box.width * 0.3, box.y + 140);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + 140, { steps: 8 });
  await page.mouse.up();
  await selectionBar.getByRole('button', { name: '放大所选时间段' }).click();
  await expect(inspector(page).getByRole('button', { name: '问当前范围' })).toBeVisible();
  const rangeText = await inspector(page).locator('p').filter({ hasText: /2026-11-.* 至 / }).innerText();
  await inspector(page).getByRole('button', { name: '展开依据全屏' }).click();
  await expect(inspector(page)).toHaveAttribute('role', 'dialog');
  await expect(inspector(page).getByRole('button', { name: '问当前范围' })).toBeVisible();
  await expect(inspector(page).getByText(rangeText, { exact: true })).toBeVisible();
  await inspector(page).getByRole('button', { name: '恢复依据分栏' }).click();
  await expect(page.getByRole('separator', { name: '调整聊天与依据宽度' })).toBeVisible();
  await expect(inspector(page).getByText(rangeText, { exact: true })).toBeVisible();
  await inspector(page).getByRole('button', { name: '关闭依据' }).click();
  await expect(inspector(page)).toHaveCount(0);
  await stationEntry(page).click();
  await expect(inspector(page).getByText(rangeText, { exact: true })).toBeVisible();
  await expect(inspector(page).getByRole('button', { name: '问当前范围' })).toBeVisible();
  await inspector(page).getByRole('button', { name: '还原' }).click();
  await expect(inspector(page).getByRole('button', { name: '问当前范围' })).toHaveCount(0);
});

test('场地引用定位原始资料，地图不可用和调整面板不影响核查', async ({ page }) => {
  await page.route('**/api/map-config', (route) => route.fulfill({ json: { amap_token: null } }));
  const site = {
    type: 'tool', id: 'site-result', tool_call_id: 'site-a', name: 'inspect_site_environment',
    content: '自动化测试场地', status: 'success',
    artifact: {
      version: 1, kind: 'site_environment', status: 'success',
      evidence_id: 'EsiteOld',
      sources: [{ name: '首次现场资料' }],
      data: {
        version: 1, observed_at: '2026-11-09T00:00:00Z', coordinate_system: 'WGS84',
        center_station: { station_uuid: 'test-a', station_name: '测试点 A', longitude: 120, latitude: 30, coordinate_system: 'WGS84' },
        group_stations: [{ station_uuid: 'invalid', station_name: '坐标填反的测试点', longitude: 39.87, latitude: 116.48, coordinate_system: 'WGS84' }],
        terrain: { dem_elevation_m: 2193, slope_degrees: 12, aspect: '东南', aspect_degrees: 135, relief_500m_m: 180, resolution_m: 90 },
        geology: { name: '测试地层', lithology: '石灰岩', age: '泥盆纪' },
      },
    },
  };
  const latestSite = {
    ...site, id: 'latest-site-result', tool_call_id: 'site-latest',
    artifact: {
      ...site.artifact, evidence_id: 'EsiteLatest', sources: [{ name: '第二次现场资料' }],
      data: {
        ...site.artifact.data,
        center_station: { ...site.artifact.data.center_station, longitude: 121 },
      },
    },
  };
  const history = [
    messages[0],
    { ...messages[1], tool_calls: [
      ...messages[1].tool_calls!,
      { id: 'site-a', name: 'inspect_site_environment', args: {} },
      { id: 'site-latest', name: 'inspect_site_environment', args: {} },
    ] },
    ...messages.slice(2, -1), site, latestSite, messages.at(-1),
    { type: 'ai', id: 'site-answer', content: '核对首次资料。[1](#evidence-EsiteOld)' },
  ];
  await openInvestigation(page, 1920, history);
  await stationEntry(page).click();
  const timelineCanvas = inspector(page).locator('canvas').first();
  await expect(timelineCanvas).toBeVisible();
  const originalTimelineCanvas = await timelineCanvas.elementHandle();
  await inspector(page).getByRole('tab', { name: '场地', exact: true }).click();
  await expect(inspector(page).getByText('未配置高德地图密钥，暂时无法加载地图。')).toBeVisible();
  await expect(inspector(page).getByText(/以下测点坐标缺失或超出经纬度范围，未绘制：坐标填反的测试点/)).toBeVisible();
  await expect(inspector(page).getByText('30.000000, 121.000000')).toBeVisible();
  await expect(inspector(page).getByText('高程 2193 m · 坡度 12° · 坡向 东南 · 500 m 起伏 180 m')).toBeVisible();
  await expect(inspector(page).getByText('测试地层 · 石灰岩')).toBeVisible();
  await expect(inspector(page).getByText('构造', { exact: true })).toHaveCount(0);
  await expect(inspector(page).getByRole('radio', { name: '卫星图', exact: true })).toBeChecked();
  const roads = inspector(page).getByRole('checkbox', { name: '道路与地名', exact: true });
  await expect(roads).not.toBeChecked();
  await roads.check();
  await expect(roads).toBeChecked();
  await expect(inspector(page).getByRole('button', { name: '地层（区域图）', exact: true })).toHaveCount(0);
  await expect(inspector(page).getByRole('button', { name: '构造线', exact: true })).toHaveCount(0);
  await inspector(page).getByRole('radio', { name: '普通地图', exact: true }).click();
  await expect(inspector(page).getByRole('radio', { name: '普通地图', exact: true })).toBeChecked();
  await inspector(page).getByRole('radio', { name: '卫星图', exact: true }).click();
  await expect(roads).toBeChecked();
  const handle = page.getByRole('separator', { name: '调整聊天与依据宽度' });
  const originalWidth = (await inspector(page).boundingBox())!.width;
  const grip = (await handle.boundingBox())!;
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 40, y, { steps: 5 });
  await expect.poll(async () => (await inspector(page).boundingBox())!.width).toBeGreaterThan(originalWidth);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect.poll(async () => (await inspector(page).boundingBox())!.width).toBeCloseTo(originalWidth, 0);
  await handle.focus();
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(async () => (await inspector(page).boundingBox())!.width).toBeLessThan(originalWidth);
  await expect(inspector(page).getByText('30.000000, 121.000000')).toBeVisible();
  await expect(inspector(page).getByText('现场环境地图渲染异常')).toHaveCount(0);
  await inspector(page).getByRole('tab', { name: '时间轴', exact: true }).click();
  expect(await timelineCanvas.evaluate((element, original) => element === original, originalTimelineCanvas)).toBe(true);
  await page.getByRole('button', { name: /查看依据 1：/ }).click();
  await expect(inspector(page).getByRole('tab', { name: '场地', exact: true })).toHaveAttribute('data-state', 'active');
  await expect(inspector(page).getByText('30.000000, 120.000000')).toBeVisible();
  await expect(inspector(page).getByText('首次现场资料')).toBeVisible();
  await expect(inspector(page).getByText('第二次现场资料')).toHaveCount(0);
});
