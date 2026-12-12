import type { Locator, Page } from '@playwright/test';

/**
 * Activates an element the way the emulated device would: a touchscreen tap
 * at the DOM-rect centre on touch devices, a plain locator click elsewhere.
 *
 * Why not always `locator.click()`? Measured on this stack (#468, Galaxy A55
 * emulation, icon-only close button of `EaDocumentPreviewDialog`): there is
 * no entry animation (document.getAnimations() empty, computed transforms
 * none) and DOM rect and Playwright bounding box agree at x=465 from dialog
 * open through 2000 ms. But Playwright's pre-click scroll pans the visual
 * viewport by 27 px (visualViewport.offsetLeft 0 -> 27 while scale stays 1;
 * innerWidth 547 vs visualViewport.width 480). Afterwards the bounding box
 * reads x=438 while getBoundingClientRect() stays x=465, so the computed
 * click point (459) lands in the header gap next to the 42 px button
 * (465-507) and Playwright retries forever between interceptors. A mouse
 * click at the DOM centre (486, 321) also misses, because CDP mouse
 * coordinates follow the panned visual viewport; a touchscreen tap at the
 * DOM centre hits (elementFromPoint there is the button's icon path) and
 * closes the dialog. Wider labelled buttons mask the offset; narrow
 * icon-only targets at the right edge do not.
 *
 * `force: true` would bypass the actionability check but is deliberately not
 * used: the tap follows the same hit test a user's finger does.
 */
export async function tapOrClick(page: Page, locator: Locator): Promise<void> {
    const hasTouch = await page.evaluate(() => navigator.maxTouchPoints > 0);
    if (!hasTouch) {
        await locator.click();
        return;
    }
    const center = await locator.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    await page.touchscreen.tap(center.x, center.y);
}
