import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import type { ClientState } from '../../apps/web/src/api';

test('navigates provenance, branches without sending, and converges reviewed sources', async ({
  page,
  request,
}) => {
  const catalog = await request.post('/api/canvases', {
    data: { name: '思路圖驗證', request_id: randomUUID() },
  });
  expect(catalog.ok()).toBeTruthy();
  const canvas = (await catalog.json()).id as string;
  const url = (path: string) => '/api' + path + '?canvas=' + canvas;
  const roots = [];
  for (const title of ['讓對話更清楚', '讓操作更輕盈']) {
    const result = await request.post(url('/conversations'), { data: { title } });
    const root = await result.json();
    roots.push(root);
    const sent = await request.post(url('/send'), {
      data: {
        conversation_id: root.conversation.id,
        prompt: title,
        selected_node_ids: [],
        request_id: randomUUID(),
      },
    });
    expect(sent.ok()).toBeTruthy();
    await sent.body();
  }
  await page.addInitScript((id) => localStorage.setItem('canvas-active-v1', id), canvas);
  await page.goto('/');
  await page.getByRole('button', { name: '思路圖', exact: true }).click();
  const atlas = page.getByRole('region', { name: '思路圖', exact: true });
  await atlas.getByRole('button', { name: '查看思路：讓對話更清楚', exact: true }).click();
  await atlas.getByRole('button', { name: '從這裡分支', exact: true }).click();
  await atlas.getByRole('textbox', { name: '分支問題' }).fill('如何讓來源一眼可見？');
  await atlas.getByRole('button', { name: '建立分支', exact: true }).click();
  await expect(atlas).toHaveCount(0);
  let state: ClientState = await (await request.get(url('/state'))).json();
  const branch = state.conversations.find(
    (c) => c.fork_origin?.initial_prompt === '如何讓來源一眼可見？',
  )!;
  expect(branch).toBeTruthy();
  expect(state.turns.filter((t) => t.conversation_id === branch.id)).toHaveLength(0);
  await page.getByRole('button', { name: '思路圖', exact: true }).click();
  for (const title of ['讓對話更清楚', '讓操作更輕盈'])
    await atlas.getByRole('checkbox', { name: '選取思路：' + title, exact: true }).check();
  await expect(atlas.getByRole('button', { name: '匯流並繼續' })).toBeEnabled();
  await page.screenshot({ path: '/workspace/synduck-thought-map.png' });
  await atlas.getByRole('button', { name: '匯流並繼續' }).click();
  const dialog = page.getByRole('dialog', { name: '讓思路在這裡交會' });
  await expect(dialog.getByRole('combobox')).toHaveCount(2);
  await dialog.getByLabel('新對話名稱').fill('清楚，也輕盈');
  await dialog.getByRole('button', { name: '建立匯流對話' }).click();
  await expect(dialog).toHaveCount(0);
  state = await (await request.get(url('/state'))).json();
  const merge = state.conversations.find((c) => c.title === '清楚，也輕盈')!;
  expect(merge).toBeTruthy();
  const origin = state.excerpts.find((e) => e.id === merge.branch_origin_excerpt_id)!;
  expect(origin.collection_source_ids).toHaveLength(2);
  const compiled = await request.post(url('/compile'), {
    data: {
      conversation_id: merge.id,
      prompt: '比較兩種方向，提出共同方案',
      selected_node_ids: [],
    },
  });
  expect(compiled.ok()).toBeTruthy();
  const pkg = (await compiled.json()).package;
  expect(pkg.sendable).toBe(true);
  expect(
    pkg.items.filter((i: { source_type: string }) => i.source_type === 'excerpt'),
  ).toHaveLength(2);
  await page.reload();
  await page.getByRole('button', { name: '思路圖', exact: true }).click();
  await atlas.getByRole('button', { name: '查看思路：清楚，也輕盈', exact: true }).click();
  const sources = atlas.getByRole('navigation', { name: '思路來源' });
  await expect(sources.getByRole('button')).toHaveCount(2);
  await atlas.getByRole('textbox', { name: '搜尋思路' }).fill('清楚，也輕盈');
  await expect(atlas.locator('.thought-tile')).toHaveCount(1);
  await atlas.getByRole('textbox', { name: '搜尋思路' }).fill('');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(atlas).toBeVisible();
  expect(
    await atlas.evaluate((element) => element.getBoundingClientRect().right),
  ).toBeLessThanOrEqual(390);
  expect(
    await page.locator('.board-header').evaluate((element) => element.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.screenshot({ path: '/workspace/synduck-thought-map-mobile.png' });
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.screenshot({ path: '/workspace/synduck-thought-map.png' });
  await atlas.getByRole('button', { name: '進入對話', exact: true }).click();
  await expect(atlas).toHaveCount(0);
  await page.getByRole('button', { name: '思路圖', exact: true }).click();
  await atlas.getByRole('button', { name: '查看思路：讓對話更清楚', exact: true }).click();
  await atlas.getByRole('button', { name: '探索下一步', exact: true }).click();
  await expect(atlas).toHaveCount(0);
  const brainstorm = page.getByRole('dialog', { name: '讓對話更清楚', exact: true });
  await brainstorm.getByRole('button', { name: '3', exact: true }).click();
  await expect(brainstorm.getByRole('list', { name: '方向' }).getByRole('checkbox')).toHaveCount(3);
  await brainstorm.getByRole('button', { name: '加入 3 張', exact: true }).click();
  await expect(brainstorm).toHaveCount(0);
  state = await (await request.get(url('/state'))).json();
  expect(state.nodes.filter((node) => node.created_by === 'ai')).toHaveLength(3);
});
