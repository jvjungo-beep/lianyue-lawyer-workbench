import { chromium } from 'playwright-core';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9223');
const context = browser.contexts()[0];
const page = context!.pages().find((p) => p.url().includes('kinglex.cn'))!;
const frame = page.frames().find((f) => f.url().includes('.action'));
if (!frame) { console.log('无 .action iframe'); process.exit(0); }
const html = await frame.evaluate(`(() => {
  const walker = document.evaluate('//*[contains(text(),"买卖合同纠纷")] | //*[contains(.,"买卖合同纠纷") and not(.//*[contains(.,"买卖合同纠纷")])]', document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
  const out = [];
  for (let i = 0; i < walker.snapshotLength && out.length < 6; i++) {
    const el = walker.snapshotItem(i);
    if (!el || el.nodeType !== 1) continue;
    const clickable = el.closest('[onclick], .item, li, [class*="item"], [class*="cat"]');
    out.push({
      tag: el.tagName, cls: String(el.className).slice(0, 80),
      clickableCls: clickable ? String(clickable.className).slice(0, 80) : null,
      clickableTag: clickable ? clickable.tagName : null,
      onclick: clickable ? String(clickable.getAttribute('onclick') || '').slice(0, 120) : null,
      html: clickable ? clickable.outerHTML.slice(0, 400) : el.outerHTML.slice(0, 400)
    });
  }
  return out;
})()`);
console.log(JSON.stringify(html, null, 2));
await browser.close().catch(() => {});
