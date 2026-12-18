import { expect, test } from '@playwright/test';

test('推荐请求被阻塞时可输入，迟到结果不覆盖草稿，点击推荐问题直接发送', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.route('**/api/sessions?*', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/sessions', (route) => {
    if (route.request().method() === 'POST') {
      return route.fulfill({ json: { id: 'suggested-session', name: '新会话', updated_at: '2026-10-10T00:00:00Z' } });
    }
    return route.continue();
  });
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const sentTexts: string[] = [];
  await page.route('**/api/sessions/*/runs*', (route) => {
    const body = route.request().postDataJSON() as {
      messages?: { content?: string | { type?: string; text?: string }[] }[];
    } | null;
    const content = body?.messages?.at(-1)?.content;
    const text = typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.map((part) => part.text ?? '').join('')
        : '';
    if (text) {
      sentTexts.push(text);
    }
    return route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: 'event: end\ndata: {}\n\n',
    });
  });
  await page.route('**/api/suggestions', async (route) => {
    await blocked;
    await route.fulfill({ json: { questions: ['演示点的位移趋势如何？'] } });
  });
  await page.goto('/?page=conversation');
  await expect(page.getByRole('heading', { name: '从一个问题开始' })).toBeVisible();
  const input = page.getByRole('textbox', { name: '输入监测问题' });
  await input.fill('保留这段未发送的草稿');
  await expect(page.getByRole('button', { name: '发送消息' })).toBeEnabled();
  const response = page.waitForResponse('**/api/suggestions');
  release();
  await response;
  await expect(page.locator('.new-investigation [aria-hidden].space-y-3')).toHaveCount(0);
  await expect(input).toHaveValue('保留这段未发送的草稿');
  await expect(page.locator('.new-investigation-question')).toHaveCount(0);
  expect(sentTexts).toEqual([]);
  await input.fill('');
  await page.getByRole('button', { name: '演示点的位移趋势如何？' }).click();
  await expect.poll(() => sentTexts).toEqual(['演示点的位移趋势如何？']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
