(() => {
  const hotelBadge = document.getElementById('hotel-badge');
  const morningDateInput = document.getElementById('morning-date-input');
  const presetButtons = Array.from(document.querySelectorAll('.btn-preset'));
  const generateBtn = document.getElementById('generate-btn');
  const resetSampleBtn = document.getElementById('reset-sample-btn');
  const emptyFeedBtn = document.getElementById('empty-feed-btn');
  const retryBtn = document.getElementById('retry-btn');

  const hotelJsonEl = document.getElementById('hotel-json');
  const eventsJsonEl = document.getElementById('events-json');
  const proseTextEl = document.getElementById('prose-text');

  const statusBanner = document.getElementById('status-banner');
  const errorBanner = document.getElementById('error-banner');
  const errorMessageEl = document.getElementById('error-message');
  const summaryBar = document.getElementById('summary-bar');
  const warningsSection = document.getElementById('warnings-section');
  const warningsList = document.getElementById('warnings-list');
  const workspaceGrid = document.getElementById('workspace-grid');
  const itemsColumn = document.getElementById('items-column');
  const evidenceSubtitle = document.getElementById('evidence-subtitle');
  const evidenceBody = document.getElementById('evidence-body');

  let sampleCache = null;
  let lastPayload = null;
  let currentResponse = null;
  let selectedItemIndex = -1;

  const STATE_LABELS = {
    still_open: 'Still Open',
    new_tonight: 'New Tonight',
    newly_resolved: 'Newly Resolved',
    resolved_earlier: 'Resolved Earlier',
  };

  const PRIORITY_SECTIONS = [
    { key: 'act', title: 'Act Now (Immediate)' },
    { key: 'pending', title: 'Pending Follow-Up' },
    { key: 'fyi', title: 'FYI / Awareness' },
  ];

  function clearChildren(el) {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  function setLoading(isLoading, message) {
    generateBtn.disabled = isLoading;
    retryBtn.disabled = isLoading;
    for (const btn of presetButtons) {
      btn.disabled = isLoading;
    }

    if (isLoading) {
      statusBanner.textContent = message || 'Generating grounded morning handover...';
      statusBanner.classList.remove('hidden');
      errorBanner.classList.add('hidden');
    } else {
      statusBanner.classList.add('hidden');
    }
  }

  function showError(message) {
    errorMessageEl.textContent = message;
    errorBanner.classList.remove('hidden');
  }

  function hideError() {
    errorBanner.classList.add('hidden');
  }

  function syncPresetButtons(dateValue) {
    for (const btn of presetButtons) {
      btn.classList.toggle('active', btn.dataset.date === dateValue);
    }
  }

  function populateEditors(sample) {
    hotelJsonEl.value = JSON.stringify(sample.hotel, null, 2);
    eventsJsonEl.value = JSON.stringify(sample.events, null, 2);
    proseTextEl.value = sample.proseText;
    hotelBadge.textContent = `${sample.hotel.name} (${sample.hotel.timezone})`;
  }

  function buildPayloadFromInputs() {
    let hotel;
    let events;
    try {
      hotel = JSON.parse(hotelJsonEl.value);
    } catch {
      throw new Error('Hotel JSON is invalid. Please fix the JSON syntax.');
    }
    try {
      events = JSON.parse(eventsJsonEl.value);
    } catch {
      throw new Error('Events JSON is invalid. Please fix the JSON syntax.');
    }

    const morningDate = morningDateInput.value.trim();
    if (!morningDate) {
      throw new Error('Please choose a valid morning date (YYYY-MM-DD).');
    }

    return {
      hotel,
      events,
      proseText: proseTextEl.value,
      morningDate,
    };
  }

  async function requestHandover(payload) {
    lastPayload = payload;
    hideError();
    setLoading(true, `Generating handover for ${payload.morningDate} (07:00 cutoff)...`);

    try {
      const response = await fetch('/handover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const errMsg =
          (data && (data.message || data.error)) ||
          `Server returned HTTP ${response.status}`;
        throw new Error(errMsg);
      }

      currentResponse = data;
      selectedItemIndex = -1;
      renderHandover(data);
    } catch (err) {
      showError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  function renderSummary(data) {
    clearChildren(summaryBar);
    const counts = { act: 0, pending: 0, fyi: 0 };
    for (const item of data.items || []) {
      if (item.priority in counts) counts[item.priority] += 1;
    }

    const pills = [
      { text: `Morning: ${data.morningDate}`, cls: '' },
      ...(data.cutoff ? [{ text: `Cutoff: ${data.cutoff}`, cls: '' }] : []),
      { text: `Act: ${counts.act}`, cls: 'act' },
      { text: `Pending: ${counts.pending}`, cls: 'pending' },
      { text: `FYI: ${counts.fyi}`, cls: 'fyi' },
      { text: `Warnings: ${(data.warnings || []).length}`, cls: '' },
    ];

    for (const pill of pills) {
      const span = document.createElement('span');
      span.className = pill.cls ? `stat-pill ${pill.cls}` : 'stat-pill';
      span.textContent = pill.text;
      summaryBar.appendChild(span);
    }
    summaryBar.classList.remove('hidden');
  }

  function renderWarnings(warnings) {
    clearChildren(warningsList);
    if (!warnings || warnings.length === 0) {
      warningsSection.classList.add('hidden');
      return;
    }

    for (const warning of warnings) {
      const li = document.createElement('li');
      li.textContent = warning;
      warningsList.appendChild(li);
    }
    warningsSection.classList.remove('hidden');
  }

  function renderEvidence(item, sources) {
    clearChildren(evidenceBody);

    if (!item) {
      evidenceSubtitle.textContent = 'Select any handover item to inspect verbatim sources.';
      const p = document.createElement('p');
      p.className = 'empty-hint';
      p.textContent = 'Click an item on the left to inspect the exact log entries backing it.';
      evidenceBody.appendChild(p);
      return;
    }

    evidenceSubtitle.textContent = `Showing ${item.refs.length} grounded source(s) for selected item`;

    for (const refId of item.refs) {
      const source = sources && sources[refId];
      const card = document.createElement('div');
      card.className = 'source-card';

      const header = document.createElement('div');
      header.className = 'source-header';

      const idSpan = document.createElement('span');
      idSpan.className = 'source-id';
      idSpan.textContent = refId;
      header.appendChild(idSpan);

      const kindSpan = document.createElement('span');
      kindSpan.className = 'source-kind';
      kindSpan.textContent = source ? source.kind : 'missing';
      header.appendChild(kindSpan);

      card.appendChild(header);

      if (source) {
        const metaParts = [];
        if (source.timestamp) metaParts.push(`Time: ${source.timestamp}`);
        if (source.room) metaParts.push(`Room: ${source.room}`);
        if (source.guest) metaParts.push(`Guest: ${source.guest}`);
        if (source.status) metaParts.push(`Status: ${source.status}`);
        if (source.sectionContext) metaParts.push(`Section: ${source.sectionContext}`);

        if (metaParts.length > 0) {
          const metaEl = document.createElement('div');
          metaEl.className = 'source-meta';
          metaEl.textContent = metaParts.join(' • ');
          card.appendChild(metaEl);
        }

        const textPre = document.createElement('pre');
        textPre.className = 'source-text';
        // XSS-safe rendering: always use textContent, never innerHTML.
        textPre.textContent = source.text;
        card.appendChild(textPre);
      } else {
        const missingEl = document.createElement('p');
        missingEl.className = 'empty-hint';
        missingEl.textContent = 'Source entry not found.';
        card.appendChild(missingEl);
      }

      evidenceBody.appendChild(card);
    }
  }

  function selectItem(index) {
    selectedItemIndex = index;
    const cards = itemsColumn.querySelectorAll('.item-card');
    for (const card of cards) {
      card.classList.toggle('selected', Number(card.dataset.index) === index);
    }
    const item = currentResponse && currentResponse.items[index];
    renderEvidence(item || null, (currentResponse && currentResponse.sources) || {});
  }

  function renderHandover(data) {
    if (data.hotel && data.hotel.name) {
      hotelBadge.textContent = `${data.hotel.name} (${data.hotel.timezone})`;
    }

    renderSummary(data);
    renderWarnings(data.warnings || []);

    clearChildren(itemsColumn);
    const items = data.items || [];

    if (items.length === 0) {
      const emptyBox = document.createElement('div');
      emptyBox.className = 'source-card';
      const emptyText = document.createElement('p');
      emptyText.className = 'empty-hint';
      emptyText.textContent =
        'No handover items returned for this morning. Check Warnings above before assuming all clear.';
      emptyBox.appendChild(emptyText);
      itemsColumn.appendChild(emptyBox);
      renderEvidence(null, {});
      workspaceGrid.classList.remove('hidden');
      return;
    }

    const indexedItems = items.map((item, idx) => ({ item, idx }));

    for (const section of PRIORITY_SECTIONS) {
      const matching = indexedItems.filter((entry) => entry.item.priority === section.key);
      if (matching.length === 0) continue;

      const group = document.createElement('div');
      group.className = 'priority-group';

      const heading = document.createElement('h2');
      heading.className = `priority-heading ${section.key}`;
      heading.textContent = `${section.title} (${matching.length})`;
      group.appendChild(heading);

      for (const { item, idx } of matching) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `item-card priority-${item.priority}`;
        button.dataset.index = String(idx);

        const meta = document.createElement('div');
        meta.className = 'item-meta';

        const stateBadge = document.createElement('span');
        stateBadge.className = `state-badge ${item.state}`;
        stateBadge.textContent = STATE_LABELS[item.state] || item.state;
        meta.appendChild(stateBadge);

        const refsCount = document.createElement('span');
        refsCount.className = 'refs-count';
        refsCount.textContent = `${item.refs.length} ref${item.refs.length === 1 ? '' : 's'}: ${item.refs.join(', ')}`;
        meta.appendChild(refsCount);

        const textEl = document.createElement('p');
        textEl.className = 'item-text';
        textEl.textContent = item.text;

        button.appendChild(meta);
        button.appendChild(textEl);
        button.addEventListener('click', () => selectItem(idx));

        group.appendChild(button);
      }

      itemsColumn.appendChild(group);
    }

    workspaceGrid.classList.remove('hidden');
    selectItem(0);
  }

  async function init() {
    syncPresetButtons(morningDateInput.value);

    try {
      const res = await fetch('/api/sample');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      sampleCache = await res.json();
      populateEditors(sampleCache);
    } catch (err) {
      hotelBadge.textContent = 'Sample data unavailable';
      showError(
        `Could not load sample hotel data: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }

    // Automatically generate handover for the default selected morningDate
    try {
      const payload = buildPayloadFromInputs();
      await requestHandover(payload);
    } catch (err) {
      showError(err instanceof Error ? err.message : String(err));
    }
  }

  for (const btn of presetButtons) {
    btn.addEventListener('click', () => {
      const date = btn.dataset.date;
      if (!date) return;
      morningDateInput.value = date;
      syncPresetButtons(date);
      try {
        const payload = buildPayloadFromInputs();
        requestHandover(payload);
      } catch (err) {
        showError(err instanceof Error ? err.message : String(err));
      }
    });
  }

  morningDateInput.addEventListener('change', () => {
    syncPresetButtons(morningDateInput.value);
  });

  generateBtn.addEventListener('click', () => {
    try {
      const payload = buildPayloadFromInputs();
      requestHandover(payload);
    } catch (err) {
      showError(err instanceof Error ? err.message : String(err));
    }
  });

  retryBtn.addEventListener('click', () => {
    if (lastPayload) {
      requestHandover(lastPayload);
    } else {
      init();
    }
  });

  resetSampleBtn.addEventListener('click', () => {
    if (sampleCache) {
      populateEditors(sampleCache);
      hideError();
    }
  });

  emptyFeedBtn.addEventListener('click', () => {
    eventsJsonEl.value = '[]';
    proseTextEl.value = '';
    try {
      const payload = buildPayloadFromInputs();
      requestHandover(payload);
    } catch (err) {
      showError(err instanceof Error ? err.message : String(err));
    }
  });

  init();
})();
