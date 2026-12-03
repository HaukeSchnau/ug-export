function instrumentControls() {
  const player = document.getElementById('pro-player-scroll-container');
  if (!player) return null;
  const heading = [...player.querySelectorAll('h2, h3')].find(node => node.textContent.trim() === 'Instruments');
  const panel = heading?.parentElement?.parentElement?.parentElement?.parentElement;
  if (!panel) return null;

  const instruments = [];
  const seen = new Set();
  for (const label of panel.querySelectorAll('button')) {
    const name = label.textContent.trim();
    if (!name) continue;
    const settings = label.parentElement.parentElement;
    const labels = [...settings.querySelectorAll('button')].map(button => button.textContent.trim());
    if (!labels.includes('S') || !labels.includes('M')) continue;
    const icon = settings.parentElement.querySelector(':scope > button');
    if (!icon?.id || seen.has(icon.id)) continue;
    seen.add(icon.id);
    instruments.push({ name, buttonId: icon.id });
  }
  return instruments.length ? instruments : null;
}

async function selectInstrument(page, instrument, timeout) {
  const button = page.locator(`[id=${JSON.stringify(instrument.buttonId)}]`);
  if (await button.isDisabled()) return;
  await button.press('Enter', { timeout });
  await page.waitForFunction(id => {
    const target = document.getElementById(id);
    return target?.matches(':disabled, [aria-disabled="true"], [data-disabled]');
  }, instrument.buttonId, { timeout });
}

function instrumentDetails(page) {
  return page.evaluate(() => {
    const player = document.getElementById('pro-player-scroll-container');
    const details = {};
    for (const node of player.querySelectorAll('span')) {
      if (node.children.length) continue;
      const label = /^(Tuning|Key|Capo):?$/.exec(node.textContent.trim());
      if (label) details[label[1].toLowerCase()] = node.parentElement.innerText.trim().replace(/^\w+:?\s*/, '');
    }
    return details;
  });
}

async function notationViewport(page, position) {
  return page.evaluate(async y => {
    window.scrollTo({ top: y, behavior: 'instant' });
    await Promise.race([
      new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      new Promise(resolve => setTimeout(resolve, 500)),
    ]);

    const player = document.getElementById('pro-player-scroll-container');
    const canvas = document.getElementById('xtz_canvas')?.getBoundingClientRect();
    if (!canvas || !player) return null;
    const playerBox = player.getBoundingClientRect();
    const settings = player.querySelector('button[aria-label="Settings"]');
    const chords = [...player.querySelectorAll('button')].find(button => button.textContent.trim() === 'Chords');
    let toolbar = settings;
    while (toolbar && chords && !toolbar.contains(chords)) toolbar = toolbar.parentElement;

    let timeline = [...player.querySelectorAll('span')].find(node => node.textContent.trim() === 'Parts');
    while (timeline && timeline.getBoundingClientRect().width < canvas.width) timeline = timeline.parentElement;
    const timelineBox = timeline && timeline !== player ? timeline.getBoundingClientRect() : null;
    const top = Math.ceil(Math.max(0, canvas.top, toolbar && toolbar !== player ? toolbar.getBoundingClientRect().bottom : 0));
    const bottom = timelineBox ? Math.min(playerBox.bottom, timelineBox.top) : playerBox.bottom;
    const edge = Math.floor(Math.min(canvas.bottom, bottom, innerHeight));
    const left = Math.ceil(Math.max(0, canvas.left));
    const right = Math.floor(Math.min(innerWidth, canvas.right));
    return {
      scroll: window.scrollY,
      start: window.scrollY + top,
      end: window.scrollY + edge,
      finished: window.scrollY + edge >= window.scrollY + playerBox.bottom - (timelineBox?.height ?? 0) - 2,
      clip: { x: left, y: top, width: right - left, height: edge - top },
    };
  }, position);
}

async function captureInstrument(page, index, files, pages, timeout) {
  let position = 0;
  let previousEnd;
  while (true) {
    const view = await notationViewport(page, position);
    if (!view || view.clip.width <= 0 || view.clip.height <= 0) throw new Error('The notation is outside the viewport');
    if (previousEnd !== undefined && (view.start > previousEnd || view.end <= previousEnd)) {
      throw new Error('Scrolling did not preserve continuous notation coverage');
    }
    const name = `track-${String(index).padStart(2, '0')}-${String(pages.length + 1).padStart(3, '0')}.png`;
    const bytes = await page.screenshot({ clip: view.clip, type: 'png', scale: 'device', timeout });
    files.push({ name, bytes });
    pages.push({ file: name, startY: view.start, endY: view.end });
    if (view.finished) return;
    previousEnd = view.end;
    position = view.scroll + Math.max(1, Math.floor(view.clip.height * 0.75));
  }
}

export async function captureRenderedScore(page, timeout) {
  const files = [];
  const issues = [];
  let instruments;
  try {
    const ready = await page.waitForFunction(instrumentControls, null, { timeout });
    instruments = await ready.jsonValue();
    await ready.dispose();
  } catch {
    return { files, issues: ['The Official player did not expose its instrument list.'] };
  }

  const tracks = [];
  for (const instrument of instruments) {
    const track = { index: tracks.length + 1, name: instrument.name, pages: [], complete: false };
    tracks.push(track);
    try {
      await selectInstrument(page, instrument, timeout);
      Object.assign(track, await instrumentDetails(page));
      await captureInstrument(page, track.index, files, track.pages, timeout);
      track.complete = true;
    } catch (error) {
      issues.push(`Could not capture the complete ${instrument.name} notation: ${error.message.split('\n')[0]}`);
    }
  }
  const index = { version: 1, coordinateUnit: 'css-pixels', tracks };
  files.push({ name: 'tracks.json', bytes: Buffer.from(JSON.stringify(index, null, 2) + '\n') });
  return { files, issues };
}
