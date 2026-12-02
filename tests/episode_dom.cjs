// Execute the shipped script against actual server-rendered HTML. No browser/network.
const {JSDOM} = require('jsdom');
const fs = require('node:fs');
const assert = require('node:assert/strict');

async function run() {
  const dom = new JSDOM(fs.readFileSync(0, 'utf8'), {url: 'http://localhost/subscriptions/90', runScripts: 'outside-only'});
  const w = dom.window;
  const messages = [];
  const calls = [];
  w.appConfirm = async () => true;
  w.appToast = message => messages.push(message);
  const episode = {id: 90, title: 'Result', status: 'unprocessed', guid: '..', description: 'Description'};
  const originalCard = w.document.getElementById('card-90').cloneNode(true);
  const page = title => {
    const card = originalCard.cloneNode(true);
    card.querySelector('[data-description-toggle]').textContent = title;
    return {episodes: [{...episode, title}], html: card.outerHTML, total: 1, has_more: false};
  };
  w.fetch = async (url, options) => {
    calls.push({url, options});
    return Response.json(options?.method ? {status: 'deleted'} : page('Result'));
  };
  w.eval(fs.readFileSync('app/web/static/js/episodes.js', 'utf8'));
  await w.deleteEpisode(90); // There is deliberately no btn-delete-90 element.
  assert(calls.some(c => c.options?.method === 'DELETE'));
  assert(messages.some(m => m.includes('removal requested')));

  let releaseOld;
  w.fetch = url => {
    if (url.includes('search=older')) return new Promise(resolve => { releaseOld = resolve; });
    return Promise.resolve(Response.json(page('Latest result')));
  };
  const older = w.performServerSearch('older');
  await w.performServerSearch('newer');
  releaseOld(Response.json(page('Stale result')));
  await older;
  assert(w.document.getElementById('episodes-grid').textContent.includes('Latest result'));
  assert(!w.document.getElementById('episodes-grid').textContent.includes('Stale result'));

  w.fetch = async () => Response.json({detail: 'Forbidden by ownership policy'}, {status: 403});
  messages.length = 0;
  await w.deleteEpisode(90);
  assert.deepEqual(messages, ['Forbidden by ownership policy']);

  const descriptionToggle = w.document.querySelector('[data-description-toggle]');
  w.toggleDescription(90);
  assert.equal(descriptionToggle.getAttribute('aria-expanded'), 'true');
  assert(w.document.getElementById('episode-description-90').classList.contains('expanded'));
  assert.equal(w.document.getElementById('episode-search').getAttribute('aria-label'), 'Search episodes');
  const toggle = w.document.querySelector('[aria-controls="settings-form"]');
  w.toggleProcessingSettings(toggle);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(w.document.getElementById('action-sheet').tagName, 'DIALOG');

  // The list uses infinite scroll, not a Load More button.
  assert(!w.document.getElementById('load-more-btn'));
  assert(w.document.getElementById('episodes-sentinel'));

  // Batch download sends only not-downloaded episodes, then updates their
  // cards in place instead of reloading the list from the top.
  const grid = w.document.getElementById('episodes-grid');
  grid.replaceChildren();
  for (const [id, status] of [[90, 'completed'], [91, 'unprocessed']]) {
    const card = originalCard.cloneNode(true);
    card.id = `card-${id}`;
    card.dataset.status = status;
    card.querySelector('.episode-checkbox').value = String(id);
    card.querySelector('.episode-checkbox').checked = true;
    grid.appendChild(card);
  }
  const refreshed = originalCard.cloneNode(true);
  refreshed.id = 'card-91';
  refreshed.dataset.status = 'pending';
  refreshed.querySelector('[data-description-toggle]').textContent = 'Refreshed';
  calls.length = 0;
  messages.length = 0;
  let batchConfirmed = 0;
  w.appConfirm = async () => { batchConfirmed++; return true; };
  w.fetch = async (url, options) => {
    calls.push({url, options});
    if (url.includes('/episodes/cards')) return Response.json({cards: {91: refreshed.outerHTML}});
    return Response.json({status: 'queued'});
  };
  await w.batchDownload();
  const posted = calls.filter(c => c.options?.method === 'POST').map(c => c.url);
  assert.deepEqual(posted, ['/episodes/91/download']);
  assert.equal(batchConfirmed, 0, 'batch download must not ask for confirmation');
  assert(calls.some(c => c.url.includes('/episodes/cards?ids=91')));
  assert(!calls.some(c => /\/episodes\?/.test(c.url)), 'list must not be reloaded');
  assert.equal(grid.children.length, 2);
  assert.equal(grid.children[1].dataset.status, 'pending');
  assert(grid.children[1].textContent.includes('Refreshed'));
  assert(messages.some(m => m.includes('1 succeeded') && m.includes('1 skipped')));

  // At the end of the list: an empty last page adds no "No episodes found"
  // card, the sentinel and Retry are hidden, and nothing more is requested.
  const sentinel = w.document.getElementById('episodes-sentinel');
  calls.length = 0;
  w.fetch = async (url, options) => {
    calls.push({url, options});
    return Response.json({episodes: [], html: '<div class="col-span-full">No episodes found.</div>', total: 2, has_more: false});
  };
  await w.fetchEpisodePage(false);
  assert.equal(grid.children.length, 2);
  assert(!grid.textContent.includes('No episodes found'));
  assert.equal(sentinel.hidden, true);
  assert.equal(w.document.getElementById('episodes-retry-btn').hidden, true);
  calls.length = 0;
  await w.loadMoreEpisodes();
  assert.equal(calls.length, 0, 'no request once the last page is loaded');

  // A single download queues straight away, with no confirmation.
  let confirmed = 0;
  w.appConfirm = async () => { confirmed++; return true; };
  calls.length = 0;
  await w.downloadEpisode(91);
  assert.equal(confirmed, 0);
  assert(calls.some(c => c.url === '/episodes/91/download' && c.options?.method === 'POST'));
  dom.window.close();
}
run().catch(error => { console.error(error); process.exitCode = 1; });
