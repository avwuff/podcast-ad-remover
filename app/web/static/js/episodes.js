const episodePage = JSON.parse(document.getElementById('episode-page-data').textContent);
    // Lazy Loading State
    let currentOffset = episodePage.offset;
    const pageSize = episodePage.pageSize;
    const subscriptionId = episodePage.subscriptionId;
    let isLoading = false;
    let totalEpisodes = episodePage.total;

    // Search State
    let currentSearchTerm = '';
    let searchDebounceTimer = null;

    let currentFilter = localStorage.getItem('episode-filter-preference') || 'all';
    let pageRequest = null;
    let pageSequence = 0;
    let retryReset = false;

    async function fetchEpisodePage(reset = false) {
        if (isLoading && !reset) return;
        if (pageRequest) pageRequest.abort();
        const controller = new AbortController();
        pageRequest = controller;
        const sequence = ++pageSequence;
        isLoading = true;
        const grid = document.getElementById('episodes-grid');
        const count = document.getElementById('episode-count');
        const retry = document.getElementById('episodes-retry-btn');
        grid.setAttribute('aria-busy', 'true');
        if (retry) retry.hidden = true;
        if (count) count.textContent = 'Loading episodes…';
        setSentinelStatus('Loading more episodes…');
        const params = new URLSearchParams({limit: pageSize, offset: reset ? 0 : currentOffset, search: currentSearchTerm, filter: currentFilter});
        try {
            const response = await fetch(`/api/subscriptions/${subscriptionId}/episodes?${params}`, {signal: controller.signal, headers: {Accept: 'application/json'}});
            if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw new Error('Could not load episodes. Please retry.');
            const data = await response.json();
            if (sequence !== pageSequence) return;
            const selected = new Set(Array.from(document.querySelectorAll('.episode-checkbox:checked'), cb => cb.value));
            if (reset) grid.replaceChildren();
            // An empty later page renders a "No episodes found." card; never
            // append that below the episodes already shown.
            if (reset || data.episodes.length) grid.insertAdjacentHTML('beforeend', data.html);
            formatEpisodeDates(grid);
            currentOffset = (reset ? 0 : currentOffset) + data.episodes.length;
            totalEpisodes = data.total;
            retryReset = false;
            if (!currentOffset) grid.innerHTML = '<p class="col-span-full card p-6">No episodes match these filters. Try another filter or search.</p>';
            for (const checkbox of grid.querySelectorAll('.episode-checkbox')) checkbox.checked = selected.has(checkbox.value);
            updateBatchActions();
            if (count) count.textContent = `Showing ${currentOffset} of ${totalEpisodes} matching episodes`;
            hasMore = Boolean(data.has_more) && data.episodes.length > 0;
            loadFailed = false;
            const sentinel = document.getElementById('episodes-sentinel');
            if (sentinel) sentinel.hidden = !hasMore;
        } catch (error) {
            if (error.name !== 'AbortError' && sequence === pageSequence) {
                retryReset = reset;
                loadFailed = true;
                if (count) count.textContent = 'Could not load episodes. Your current results are kept.';
                appToast(error.message, {type: 'error'});
                const sentinel = document.getElementById('episodes-sentinel');
                if (sentinel) sentinel.hidden = false;
                setSentinelStatus('Could not load more episodes.');
                if (retry) retry.hidden = false;
            }
        } finally {
            if (sequence === pageSequence) {
                isLoading = false;
                grid.setAttribute('aria-busy', 'false');
                // If the next page's trigger point is still in range (a tall
                // window or short cards), keep loading until it is not.
                if (!loadFailed) watchSentinel();
            }
        }
    }

    // Infinite scroll: load the next page while the sentinel below the grid is
    // still well below the viewport, so new cards are ready before they show.
    let hasMore = document.getElementById('episodes-sentinel')?.dataset.hasMore === 'true';
    let loadFailed = false;
    let sentinelObserver = null;
    function setSentinelStatus(text) {
        const status = document.getElementById('episodes-sentinel-status');
        if (status) status.textContent = text;
    }
    function watchSentinel() {
        const sentinel = document.getElementById('episodes-sentinel');
        if (!sentinel || typeof IntersectionObserver === 'undefined') return;
        if (!sentinelObserver) {
            sentinelObserver = new IntersectionObserver(entries => {
                if (entries.some(entry => entry.isIntersecting) && hasMore && !isLoading && !loadFailed) {
                    fetchEpisodePage(false);
                }
            }, {rootMargin: '0px 0px 1200px 0px'});
        }
        // Observing again reports the current position, which an observer
        // otherwise only does when the sentinel crosses the margin.
        sentinelObserver.unobserve(sentinel);
        sentinelObserver.observe(sentinel);
    }

    function loadMoreEpisodes() {
        if (!retryReset && !hasMore && !loadFailed) return Promise.resolve();
        return fetchEpisodePage(retryReset);
    }

    // Re-render the named cards in place, so the list keeps its length and
    // scroll position after an action on a few episodes.
    async function refreshCards(ids) {
        const wanted = [...new Set(ids.map(String))].filter(id => document.getElementById(`card-${id}`));
        for (let i = 0; i < wanted.length; i += 100) {
            const chunk = wanted.slice(i, i + 100);
            const response = await fetch(`/api/subscriptions/${subscriptionId}/episodes/cards?ids=${chunk.join(',')}`, {headers: {Accept: 'application/json'}});
            if (!response.ok) throw new Error('Could not refresh episodes. Reload the page to see the latest state.');
            const data = await response.json();
            for (const [id, html] of Object.entries(data.cards || {})) {
                const old = document.getElementById(`card-${id}`);
                if (!old) continue;
                const template = document.createElement('template');
                template.innerHTML = html.trim();
                const card = template.content.firstElementChild;
                if (!card) continue;
                const checked = old.querySelector('.episode-checkbox')?.checked;
                const expanded = old.classList.contains('expanded');
                old.replaceWith(card);
                const checkbox = card.querySelector('.episode-checkbox');
                if (checkbox) checkbox.checked = Boolean(checked);
                if (expanded) toggleDescription(id);
                formatEpisodeDates(card);
            }
        }
        updateBatchActions();
    }
    function performServerSearch(term) {
        currentSearchTerm = term.trim();
        return fetchEpisodePage(true);
    }
    document.addEventListener('DOMContentLoaded', () => {
        watchSentinel();
        const input = document.getElementById('episode-search');
        input?.addEventListener('input', () => {
            clearTimeout(searchDebounceTimer);
            pageRequest?.abort();
            ++pageSequence;
            currentSearchTerm = input.value.trim();
            searchDebounceTimer = setTimeout(() => fetchEpisodePage(true), 300);
        });
    });

    // Batch Actions Functions
    function updateBatchActions() {
        const checkboxes = document.querySelectorAll('.episode-checkbox:checked');
        const toolbar = document.getElementById('batch-actions');
        const countEl = document.getElementById('batch-count');

        if (checkboxes.length > 0) {
            if (toolbar) {
                toolbar.style.display = 'flex';
                // Trigger reflow for transition
                toolbar.offsetHeight;
                toolbar.style.opacity = '1';
                toolbar.style.pointerEvents = 'auto';
                toolbar.style.transform = 'translateY(0)';
            }
            if (countEl) countEl.textContent = checkboxes.length + ' selected';
        } else {
            if (toolbar) {
                toolbar.style.opacity = '0';
                toolbar.style.transform = 'translateY(20px)';
                toolbar.style.pointerEvents = 'none';
                setTimeout(() => {
                    if (document.querySelectorAll('.episode-checkbox:checked').length === 0) {
                        toolbar.style.display = 'none';
                    }
                }, 300);
            }
        }
    }

    function selectAllEpisodes() {
        const visibleCards = document.querySelectorAll('.episode-card:not(.hidden)');
        visibleCards.forEach(card => {
            const cb = card.querySelector('.episode-checkbox');
            if (cb) cb.checked = true;
        });
        updateBatchActions();
    }

    function clearSelection() {
        document.querySelectorAll('.episode-checkbox:checked').forEach(cb => cb.checked = false);
        updateBatchActions();
    }

    async function managementRequest(url, method = 'POST') {
        const response = await fetch(url, {method, headers: {Accept: 'application/json'}});
        let data;
        try { data = await response.json(); } catch { throw new Error('Session expired or an unexpected response was received. Reload and try again.'); }
        if (!response.ok || ['ignored', 'error', 'failed'].includes(data.status)) throw new Error(data.detail || data.reason || `Request failed (${response.status})`);
        return data;
    }

    // Statuses that show the per-card Download button.
    const DOWNLOADABLE_STATUSES = ['unprocessed', 'ignored'];
    const BATCH_ACTIONS = {
        reprocess: {verb: 'Reprocess', url: id => `/api/episodes/${id}/reprocess`},
        ignore: {verb: 'Ignore and remove files for', url: id => `/api/episodes/${id}/ignore`, danger: true},
        download: {verb: 'Download and process', url: id => `/episodes/${id}/download`, noConfirm: true,
            eligible: checkbox => DOWNLOADABLE_STATUSES.includes(checkbox.closest('.episode-card')?.dataset.status)},
    };

    async function batchAction(action) {
        const spec = BATCH_ACTIONS[action];
        const selected = Array.from(document.querySelectorAll('.episode-checkbox:checked'));
        const eligible = spec.eligible ? selected.filter(spec.eligible) : selected;
        const skipped = selected.length - eligible.length;
        if (!selected.length) return;
        if (!eligible.length) {
            appToast('None of the selected episodes can be downloaded. Only episodes that are not downloaded yet can be.', {type: 'error'});
            return;
        }
        const note = skipped ? ` ${skipped} selected episode(s) are already downloaded or in progress and will be skipped.` : '';
        if (!spec.noConfirm && !await appConfirm(`${spec.verb} ${eligible.length} episode(s)?${note}`, {danger: Boolean(spec.danger)})) return;
        const ids = eligible.map(cb => cb.value);
        const done = [];
        const failed = [];
        for (const id of ids) {
            try {
                await managementRequest(spec.url(id));
                const checkbox = document.querySelector(`.episode-checkbox[value="${id}"]`);
                if (checkbox) checkbox.checked = false;
                done.push(id);
            } catch (error) { failed.push(`${id}: ${error.message}`); }
        }
        const skippedText = skipped ? ` ${skipped} skipped.` : '';
        appToast(`${done.length} succeeded; ${failed.length} failed.${skippedText}${failed.length ? ' Failed items remain selected. ' + failed.join('; ') : ''}`, {type: failed.length ? 'error' : 'success', timeout: 10000});
        try { await refreshCards(done); }
        catch (error) { appToast(error.message, {type: 'error'}); }
        updateBatchActions();
    }
    function batchReprocess() { return batchAction('reprocess'); }
    function batchDelete() { return batchAction('ignore'); }
    function batchDownload() { return batchAction('download'); }

    function filterEpisodes(filter) {
        currentFilter = filter || localStorage.getItem('episode-filter-preference') || 'all';
        localStorage.setItem('episode-filter-preference', currentFilter);
        document.querySelectorAll('#episode-filters .filter-btn').forEach(button => {
            const active = button.dataset.filter === currentFilter;
            button.classList.toggle('badge-info', active);
            button.classList.toggle('badge-soft', !active);
            button.setAttribute('aria-pressed', String(active));
        });
        return fetchEpisodePage(true);
    }

    function toggleProcessingSettings(button) {
        const panel = document.getElementById('settings-form');
        if (!panel) return;
        const expanded = panel.classList.toggle('hidden') === false;
        button.setAttribute('aria-expanded', String(expanded));
    }

    // local-time.js owns date rendering: the server emits <time data-lt>
    // carrying a UTC instant and the hydrator rewrites it into the viewer's
    // timezone. It self-hydrates on DOMContentLoaded, so this only needs to
    // run for cards inserted afterwards by fetchEpisodePage().
    function formatEpisodeDates(root = document) {
        window.AppLocalTime?.hydrate(root);
    }

    function toggleDescription(id) {
        const card = document.getElementById('card-' + id);
        if (card) {
            const expanded = card.classList.toggle('expanded');
            card.querySelector('[data-description-toggle]')?.setAttribute('aria-expanded', String(expanded));
            card.querySelector('[id^=episode-description-]')?.classList.toggle('expanded', expanded);
        }
    }



    async function episodeAction(id, url, message, confirmation, method = 'POST', danger = false) {
        if (confirmation && !await appConfirm(confirmation, {danger})) return;
        const card = document.getElementById(`card-${id}`);
        card?.setAttribute('aria-busy', 'true');
        try {
            await managementRequest(url, method);
            appToast(message, {type: 'success'});
            await refreshCards([id]);
        } catch (error) { appToast(error.message, {type: 'error'}); }
        finally { card?.setAttribute('aria-busy', 'false'); }
    }
    function deleteEpisode(id) {
        return episodeAction(id, `/api/episodes/${id}`, 'Episode ignored and file removal requested.', 'Ignore this episode and remove its local files?', 'DELETE', true);
    }
    function downloadEpisode(id) {
        return episodeAction(id, `/episodes/${id}/download`, 'Download queued.', null);
    }

    function showActionSheet(e, episodeId, hasTranscript, hasReport) {
        e.stopPropagation();
        const sheet = document.getElementById('action-sheet');
        const content = document.getElementById('action-sheet-content');

        // Build menu items
        let html = '';
        if (hasTranscript) {
            html += `<a href="/episodes/${episodeId}/transcript" class="block w-full text-left px-4 py-3 text-sm font-semibold text-text-secondary hover:text-text-primary hover:bg-ink/5 rounded-xl flex items-center gap-3">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"></path></svg>
                View Transcript
            </a>`;
        }
        if (hasReport) {
            html += `<a href="/artifacts/report/${episodeId}" target="_blank" class="block w-full text-left px-4 py-3 text-sm font-semibold text-text-secondary hover:text-text-primary hover:bg-ink/5 rounded-xl flex items-center gap-3">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"></path></svg>
                View Report
            </a>`;
        }
        if (episodePage.canManage) {
        const status = document.getElementById(`card-${episodeId}`)?.dataset.status;
        if (['pending', 'processing', 'rate_limited'].includes(status)) {
            html += `<button onclick="closeActionSheet(); cancelEpisode(${episodeId})" class="w-full text-left px-4 py-3 text-sm font-semibold hover:bg-ink/5 rounded-xl">Cancel processing</button>`;
        }
        html += `<button onclick="closeActionSheet(); processEpisode(${episodeId}, false)" class="w-full text-left px-4 py-3 text-sm font-semibold text-text-secondary hover:text-text-primary hover:bg-ink/5 rounded-xl flex items-center gap-3">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"></path></svg>
            Full Reprocess
        </button>`;
        if (hasTranscript) {
            html += `<button onclick="closeActionSheet(); processEpisode(${episodeId}, true)" class="w-full text-left px-4 py-3 text-sm font-semibold text-text-secondary hover:text-text-primary hover:bg-ink/5 rounded-xl flex items-center gap-3">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"></path></svg>
                Reprocess (Keep Transcript)
            </button>`;
        }
        html += `<button onclick="closeActionSheet(); deleteEpisode(${episodeId})" class="w-full text-left px-4 py-3 text-sm font-semibold text-danger hover:bg-red-500/10 rounded-xl flex items-center gap-3">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"></path></svg>
            Ignore Episode and Remove Files
        </button>`;

        }
        content.innerHTML = html;
        sheet.classList.remove('hidden');
        sheet.showModal();
    }

    function closeActionSheet() {
        const sheet = document.getElementById('action-sheet');
        sheet.close();
        sheet.classList.add('hidden');
    }

    async function checkNow(id) {
        if (!await appConfirm('Check for new episodes now?')) return;
        try {
            await managementRequest(`/api/subscriptions/${id}/check`);
            appToast('Feed check triggered.', {type: 'success'});
            await fetchEpisodePage(true);
        } catch (error) { appToast(error.message, {type: 'error'}); }
    }
    function processEpisode(id, skipTranscription) {
        return episodeAction(id, `/api/episodes/${id}/reprocess?skip_transcription=${Boolean(skipTranscription)}`, 'Processing queued. Previous audio remains available.', 'Reprocess using the current settings?');
    }
    function cancelEpisode(id) {
        return episodeAction(id, `/api/episodes/${id}/cancel`, 'Cancellation requested. Published audio is retained.', 'Cancel processing for this episode?');
    }

    async function deleteSubscription(id) {
        if (!await appConfirm('Delete this subscription and all local files for its episodes? This removes the subscription from the app.', { danger: true })) return;
        const res = await fetch(`/api/subscriptions/${id}`, { method: 'DELETE' });
        if (res.ok) window.location.href = '/';
        else appToast('Failed to delete subscription.', { type: 'error' });
    }

    if (episodePage.hasProcessing) {
    (function () {
        const toggle = document.getElementById('auto-refresh-toggle');
        const intervalInput = document.getElementById('refresh-interval');
        const countdownDisplay = document.getElementById('refresh-countdown');

        const savedInterval = localStorage.getItem('episodes-refresh-interval');
        const savedToggle = localStorage.getItem('episodes-refresh-enabled');
        if (savedInterval) intervalInput.value = savedInterval;
        if (savedToggle !== null) toggle.checked = savedToggle === 'true';

        let timeLeft = parseInt(intervalInput.value);
        let intervalId = null;

        function updateCountdown() {
            if (!toggle.checked) return;
            timeLeft--;
            if (timeLeft <= 0) {
                localStorage.setItem('episodes-refresh-enabled', toggle.checked);
                localStorage.setItem('episodes-refresh-interval', intervalInput.value);
                // Refresh the in-progress cards in place, so the list does
                // not jump back to the top while you are scrolled down it.
                const active = Array.from(document.querySelectorAll('.episode-card'))
                    .filter(card => ['pending', 'processing', 'rate_limited'].includes(card.dataset.status))
                    .map(card => card.id.replace('card-', ''));
                refreshCards(active).catch(() => {});
                timeLeft = Number(intervalInput.value) || 30;
            } else { countdownDisplay.textContent = timeLeft + 's'; }
        }

        function startTimer() {
            if (intervalId) clearInterval(intervalId);
            timeLeft = parseInt(intervalInput.value);
            if (isNaN(timeLeft) || timeLeft < 5) timeLeft = 5;
            countdownDisplay.textContent = timeLeft + 's';
            if (toggle.checked) {
                countdownDisplay.classList.remove('bg-ink/5', 'text-text-muted');
                countdownDisplay.classList.add('bg-primary-500/20', 'text-link');
                intervalId = setInterval(updateCountdown, 1000);
            } else {
                countdownDisplay.textContent = 'Off';
                countdownDisplay.classList.remove('bg-primary-500/20', 'text-link');
                countdownDisplay.classList.add('bg-ink/5', 'text-text-muted');
            }
        }

        toggle.onchange = function () { localStorage.setItem('episodes-refresh-enabled', toggle.checked); startTimer(); };
        intervalInput.onchange = function () {
            let val = parseInt(this.value);
            if (isNaN(val) || val < 5) { val = 5; this.value = 5; }
            if (val > 300) { val = 300; this.value = 300; }
            localStorage.setItem('episodes-refresh-interval', val);
            startTimer();
        };
        startTimer();
    })();
    }
    // View Toggle Logic for Episodes
    document.addEventListener('DOMContentLoaded', () => {
        function setEpisodeView(mode) {
            const grid = document.getElementById('episodes-grid');
            if (!grid) return;

            // Set attribute
            grid.setAttribute('data-view', mode);

            // Save preference (reset to v4 for the new default)
            try {
                localStorage.setItem('episodes-view-mode-v4', mode);
            } catch (e) { }

            // Update buttons
            ['grid', 'list'].forEach(m => {
                const btn = document.getElementById(`view-${m}`);
                if (btn) {
                    if (m === mode) {
                        btn.classList.add('bg-primary-500', 'text-on-brand');
                        btn.classList.remove('text-text-muted', 'hover:bg-ink/[0.1]');
                    } else {
                        btn.classList.remove('bg-primary-500', 'text-on-brand');
                        btn.classList.add('text-text-muted', 'hover:bg-ink/[0.1]');
                    }
                }
            });
        }

        // Init view (using v4 to force the new Grid default)
        const savedView = localStorage.getItem('episodes-view-mode-v4') || 'grid';
        setEpisodeView(savedView);

        // Attach listeners
        ['grid', 'list'].forEach(m => {
            const btn = document.getElementById(`view-${m}`);
            if (btn) {
                btn.addEventListener('click', () => setEpisodeView(m));
            }
        });

        // Hoist toolbar to body to avoid stacking context/transform issues
        const toolbar = document.getElementById('batch-actions');
        if (toolbar) {
            document.body.appendChild(toolbar);
        }
    });

document.addEventListener('DOMContentLoaded', () => {
    const sheet = document.getElementById('action-sheet');
    if (currentFilter !== 'all') filterEpisodes(currentFilter);
    sheet?.addEventListener('cancel', event => { event.preventDefault(); closeActionSheet(); });
});
