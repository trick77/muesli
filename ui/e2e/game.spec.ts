import { expect, test, type Page } from '@playwright/test';

interface Hook {
  top: {
    name: string;
    session?: {
      t: number;
      hits: number;
      prey: { pos: { x: number; y: number }; catchable: boolean; state: string; sub: string; r: number };
    };
  };
}

const top = (page: Page) => page.evaluate(() => (window as unknown as { __app: Hook }).__app.top.name);

/** Pointer events straight on the canvas: several fingers at once, which Playwright's touchscreen cannot hold. */
async function pointer(page: Page, type: string, id: number, x: number, y: number) {
  await page.evaluate(
    ([type, id, x, y]) => {
      const c = document.getElementById('screen')!;
      c.dispatchEvent(
        new PointerEvent(`pointer${type}`, { pointerId: id as number, clientX: x as number, clientY: y as number, pointerType: 'touch', bubbles: true }),
      );
    },
    [type, id, x, y] as const,
  );
}

async function start(page: Page) {
  await page.goto('/?seed=5');
  await expect.poll(() => top(page)).toBe('start');
  const box = page.viewportSize()!;
  await pointer(page, 'down', 1, box.width / 2, box.height * 0.45);
  await pointer(page, 'up', 1, box.width / 2, box.height * 0.45);
  await expect.poll(() => top(page)).toBe('hunt');
}

test('a paw on the prey counts as a hit', async ({ page }) => {
  await start(page);
  // Wait for the prey out on the screen and strike where it is in the same callback: no frame can move it in between.
  const struck = await page.waitForFunction(
    () => {
      const s = (window as unknown as { __app: Hook }).__app.top.session;
      if (!s?.prey.catchable || !['creep', 'freeze', 'edge'].includes(s.prey.state)) return null;
      const { x, y } = s.prey.pos;
      const c = document.getElementById('screen')!;
      for (const type of ['pointerdown', 'pointerup'])
        c.dispatchEvent(new PointerEvent(type, { pointerId: 2, clientX: x, clientY: y, pointerType: 'touch', bubbles: true }));
      // an object, so that a miss (0) ends the wait too instead of striking again
      return { hits: s.hits };
    },
    null,
    { timeout: 45_000 },
  );
  expect(await struck.jsonValue()).toEqual({ hits: 1 });
});

test('two opposite spots held pause the hunt, one spot does not', async ({ page }) => {
  await start(page);
  const { width: w, height: h } = page.viewportSize()!;
  await pointer(page, 'down', 3, 0.12 * w, 0.12 * h);
  // The hold (1.5 s) counts game time, which lags the wall clock on a loaded machine. A pause ends the wait too.
  const t0 = await page.evaluate(() => (window as unknown as { __app: Hook }).__app.top.session?.t ?? 0);
  await page.waitForFunction(
    (until) => {
      const top = (window as unknown as { __app: Hook }).__app.top;
      return top.name !== 'hunt' || top.session!.t > until;
    },
    t0 + 2,
    { timeout: 30_000 },
  );
  expect(await top(page)).toBe('hunt');
  await pointer(page, 'down', 4, 0.88 * w, 0.88 * h);
  await expect.poll(() => top(page)).toBe('pause');
});

test('the service worker caches the page once and only the current build', async ({ page }) => {
  await page.goto('/?seed=1');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.goto('/?seed=2');
  await expect
    .poll(async () =>
      page.evaluate(async () => {
        const c = await caches.open('muesli-v2');
        return (await c.keys()).map((r) => new URL(r.url).pathname);
      }),
    )
    // each response is stored on its own, in any order
    .toEqual(expect.arrayContaining(['/', expect.stringContaining('/assets/')]));
  const paths = await page.evaluate(async () => {
    const c = await caches.open('muesli-v2');
    return (await c.keys()).map((r) => new URL(r.url).pathname + new URL(r.url).search);
  });
  // one page, whatever its query string
  expect(paths.filter((p) => p.startsWith('/?'))).toEqual([]);
  expect(paths.some((p) => p.includes('/assets/'))).toBe(true);
});

test('serves the manifest and the service worker relative to the page', async ({ page, request }) => {
  await page.goto('/');
  const href = await page.locator('link[rel=manifest]').getAttribute('href');
  expect(href).toBe('./manifest.webmanifest');
  const m = await (await request.get('/manifest.webmanifest')).json();
  expect(m.start_url).toBe('./');
  expect(m.display).toBe('fullscreen');
  expect((await request.get('/sw.js')).ok()).toBe(true);
});

for (const [locale, lang] of [
  ['de-CH', 'de'],
  ['en-US', 'en'],
  ['fr-FR', 'en'],
] as const) {
  test.describe(`browser language ${locale}`, () => {
    test.use({ locale });
    test(`picks ${lang}`, async ({ page }) => {
      await page.goto('/');
      await expect.poll(() => top(page)).toBe('start');
      expect(await page.evaluate(() => document.documentElement.lang)).toBe(lang);
    });
  });
}
