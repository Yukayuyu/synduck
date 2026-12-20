import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import type { ClientState } from '../../apps/web/src/api';
async function workspace(page: Page, request: APIRequestContext, name: string) {
  const { id } = await (await request.post('/api/canvases', { data: { name } })).json();
  await page.addInitScript((value) => localStorage.setItem('canvas-active-v1', value), id);
  await page.goto('/');
  await expect(page.getByRole('button', { name: '對話模式', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  return async (): Promise<ClientState> => (await request.get('/api/state?canvas=' + id)).json();
}
test('an unsent question moves to its own card and back with the same cursor and reviewed context', async ({
  page,
  request,
}) => {
  const snapshot = await workspace(page, request, '我的工作區');
  const editor = page.getByLabel('你的问题', { exact: true });
  await page.screenshot({ path: 'test-results/synduck-start.png' });
  await editor.fill('比較不同的提問方式');
  await editor.evaluate((e: HTMLTextAreaElement) => e.setSelectionRange(2, 5, 'backward'));
  expect((await snapshot()).nodes).toHaveLength(0);
  await page.getByRole('button', { name: '畫布模式' }).click();
  await expect(page.locator('.canvas-card.active textarea')).toBeFocused();
  await expect(editor).toHaveValue('比較不同的提問方式');
  expect(
    await editor.evaluate((e: HTMLTextAreaElement) => [
      e.selectionStart,
      e.selectionEnd,
      e.selectionDirection,
    ]),
  ).toEqual([2, 5, 'backward']);
  await page.getByLabel('提问选项', { exact: true }).click();
  await page.getByRole('button', { name: '预览上下文', exact: true }).click();
  await expect(page.getByText('上下文已编译 · 等待发送')).toBeVisible();
  await page.getByRole('button', { name: '對話模式', exact: true }).click();
  await expect(page.getByRole('button', { name: '发送此上下文' })).toBeVisible();
  await page.getByRole('button', { name: '发送此上下文' }).click();
  await expect(page.getByTestId('turn-assistant')).toContainText('本地演示');
  await editor.fill('接續這個問題');
  await editor.evaluate((e: HTMLTextAreaElement) => e.setSelectionRange(3, 3));
  await page.getByRole('button', { name: '畫布模式' }).click();
  await expect(editor).toBeFocused();
  expect(await editor.evaluate((e: HTMLTextAreaElement) => e.selectionStart)).toEqual(3);
  await page.getByRole('button', { name: /在對話模式開啟/ }).click();
  await expect(editor).toHaveValue('接續這個問題');
  const state = await snapshot();
  expect(state.turns).toHaveLength(2);
  expect(state.conversations).toHaveLength(1);
});

test('network rounds link the question, directions and synthesis in both views and after reload', async ({
  page,
  request,
}) => {
  const snapshot = await workspace(page, request, '產品設計');
  const editor = page.getByLabel('你的问题', { exact: true });
  const text = '如何幫助使用者在聊天與畫布之間自由切換？';
  await editor.fill(text);
  await page.getByRole('button', { name: '網狀思考', exact: true }).click();
  await page.getByLabel('思考方向數').selectOption('3');
  await expect(page.locator('.net-options')).toContainText('5 次模型');
  await page.getByRole('button', { name: '傳送', exact: true }).click();
  const path = page.getByRole('navigation', { name: '網狀思考路徑' });
  await expect(page.locator('.chat-title h1')).toHaveText('綜合回答');
  await expect(path).toContainText(text);
  await expect(path.locator('.net-branch')).toHaveCount(3);
  await expect(path.locator('.net-synthesis')).toHaveAttribute('aria-current', 'step');
  await page.screenshot({ path: 'test-results/synduck-chat.png' });
  await page.getByRole('button', { name: '畫布模式' }).click();
  await expect(page.locator('.react-flow__node .conversation')).toHaveCount(5);
  await page.waitForTimeout(650);
  await page.screenshot({ path: 'test-results/synduck-canvas.png' });
  await page.getByRole('button', { name: '對話模式', exact: true }).click();
  await path.locator('.net-branch').first().click();
  await expect(path.locator('.net-branch[aria-current]')).toHaveCount(1);
  await page.reload();
  await expect(path.locator('.net-branch[aria-current]')).toHaveCount(1);
  await editor.fill('這個方向還需要哪些證據？');
  await editor.press('Enter');
  await expect(page.getByTestId('turn-assistant')).toHaveCount(2);
  await expect(page.getByTestId('turn-assistant').last()).toContainText('本地演示');
  const state = await snapshot();
  expect(state.turns.filter((t) => t.actor === 'human')).toHaveLength(2);
  expect(state.conversations).toHaveLength(5);
  expect(state.packages).toHaveLength(6);
});

test('touch chat is usable without first naming a card, and keeps a fresh draft on reload', async ({
  browser,
  request,
}) => {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const snapshot = await workspace(page, request, '手機工作區');
  const editor = page.getByLabel('你的问题', { exact: true });
  await page.screenshot({ path: 'test-results/synduck-mobile.png' });
  await editor.fill('如何讓操作更自然？');
  await page.reload();
  await expect(editor).toHaveValue('如何讓操作更自然？');
  await editor.press('Enter');
  expect((await snapshot()).nodes).toHaveLength(0);
  await page.getByRole('button', { name: '網狀思考', exact: true }).tap();
  await page.getByRole('button', { name: '傳送', exact: true }).tap();
  await expect(page.locator('.chat-title h1')).toHaveText('綜合回答');
  expect(await page.locator('.board-header').evaluate((e) => e.scrollWidth)).toBeLessThanOrEqual(
    390,
  );
  await page.screenshot({ path: 'test-results/synduck-network-mobile.png' });
  await page.close();
});
