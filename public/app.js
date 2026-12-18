const panelMeta = {
  overview: {
    title: 'Overview',
    subtitle: 'Library health and recent activity',
  },
  library: {
    title: 'Movie Library',
    subtitle: 'Titles currently stored in the catalogue',
  },
  'tv-library': {
    title: 'TV Library',
    subtitle: 'Series currently stored in the catalogue',
  },
  queue: {
    title: 'Review Queue',
    subtitle: 'Files that could not be added to the library',
  },
  torlnk: {
    title: 'Find & Download',
    subtitle: 'Search, start torrents, and track download progress',
  },
  firetv: {
    title: 'Fire TV',
    subtitle: 'Manage Fire Sticks, push APK updates, and auto-configure PROD server URL',
  },
  settings: {
    title: 'Settings',
    subtitle: 'Paths and safety configuration',
  },
  status: {
    title: 'System Status',
    subtitle: 'Lifecycle log, tools, folders, and database health',
  },
};

let latest = null;

function el(id) {
  return document.getElementById(id);
}

function badge(text, kind = '') {
  return `<span class="badge ${kind}">${escapeHtml(text)}</span>`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** Clean title for UI: movie name only — no years, dots, or release tags. */
function displayTitle(raw) {
  let title = String(raw ?? '').trim();
  if (!title) return '';
  title = title.replace(/[._]+/g, ' ');
  title = title.replace(/\(\s*((?:19|20)\d{2})\s*\)/g, ' ');
  title = title.replace(/\[(?:19|20)\d{2}\]/g, ' ');
  title = title.replace(/(?:^|[\s\-])((?:19|20)\d{2})(?=$|[\s\-])/g, ' ');
  title = title.replace(
    /\b(720p|1080p|2160p|480p|bluray|blu-ray|webrip|web-dl|webdl|hdtv|x264|x265|h264|h265|hevc|yify|rarbg|proper|repack)\b/gi,
    ' ',
  );
  title = title.replace(/\s+/g, ' ').trim();
  return title || String(raw ?? '').trim();
}

function statusLabel(movie) {
  if (movie.watched) return { text: 'Watched', kind: 'ok' };
  if (movie.resume_position_seconds > 0) return { text: 'In progress', kind: 'warn' };
  return { text: 'Unwatched', kind: '' };
}

function seriesStatusLabel(series) {
  const episodes = Number(series.episode_count) || 0;
  const watched = Number(series.watched_count) || 0;
  const inProgress = Number(series.in_progress_count) || 0;
  if (series.watched || (episodes > 0 && watched >= episodes)) {
    return { text: 'Watched', kind: 'ok' };
  }
  if (inProgress > 0 || watched > 0) return { text: 'In progress', kind: 'warn' };
  return { text: 'Unwatched', kind: '' };
}

function movieFacts(movie) {
  return [
    movie.year || null,
    movie.genres,
    movie.runtime_minutes ? `${movie.runtime_minutes} min` : null,
    movie.rating != null ? `★ ${movie.rating}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

function seriesFacts(series) {
  const episodes = Number(series.episode_count) || 0;
  const watched = Number(series.watched_count) || 0;
  return [
    series.year || null,
    series.genres,
    episodes ? `${episodes} episode${episodes === 1 ? '' : 's'}` : null,
    episodes ? `${watched}/${episodes} watched` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

function renderPosterCard(movie, { showOverview = false, showActions = false } = {}) {
  const status = statusLabel(movie);
  const facts = movieFacts(movie);
  const title = displayTitle(movie.title);
  const poster = movie.posterUrl
    ? `<img src="${escapeHtml(movie.posterUrl)}" alt="${escapeHtml(title)} poster" loading="lazy" />`
    : `<div class="poster-fallback">${escapeHtml(title)}</div>`;
  const actions = showActions
    ? `<div class="poster-actions">
        <button type="button" class="btn-secondary card-rematch-btn" data-kind="movie" data-id="${movie.id}" data-title="${escapeHtml(title)}" data-year="${movie.year || ''}">Fix Match</button>
        <button type="button" class="btn-danger card-delete-btn" data-kind="movie" data-id="${movie.id}" data-title="${escapeHtml(title)}">Delete</button>
      </div>`
    : '';

  return `
    <article class="poster-card">
      <div class="poster-frame">
        <div class="poster-status">${badge(status.text, status.kind)}</div>
        ${poster}
      </div>
      <div class="poster-meta">
        <strong>${escapeHtml(title)}</strong>
        ${facts ? `<div class="meta">${escapeHtml(facts)}</div>` : ''}
        ${showOverview && movie.overview ? `<div class="meta">${escapeHtml(movie.overview)}</div>` : ''}
        ${actions}
      </div>
    </article>`;
}

function renderSeriesCard(series, { showOverview = false, showActions = false } = {}) {
  const status = seriesStatusLabel(series);
  const facts = seriesFacts(series);
  const title = displayTitle(series.title);
  const poster = series.posterUrl
    ? `<img src="${escapeHtml(series.posterUrl)}" alt="${escapeHtml(title)} poster" loading="lazy" />`
    : `<div class="poster-fallback">${escapeHtml(title)}</div>`;
  const actions = showActions
    ? `<div class="poster-actions">
        <button type="button" class="btn-secondary card-rematch-btn" data-kind="series" data-id="${series.id}" data-title="${escapeHtml(title)}" data-year="${series.year || ''}">Fix Match</button>
        <button type="button" class="btn-danger card-delete-btn" data-kind="series" data-id="${series.id}" data-title="${escapeHtml(title)}">Delete</button>
      </div>`
    : '';

  return `
    <article class="poster-card">
      <div class="poster-frame">
        <div class="poster-status">${badge(status.text, status.kind)}</div>
        ${poster}
      </div>
      <div class="poster-meta">
        <strong>${escapeHtml(title)}</strong>
        ${facts ? `<div class="meta">${escapeHtml(facts)}</div>` : ''}
        ${showOverview && series.overview ? `<div class="meta">${escapeHtml(series.overview)}</div>` : ''}
        ${actions}
      </div>
    </article>`;
}

function setActivePanel(name) {
  document.querySelectorAll('.nav-item').forEach((button) => {
    button.classList.toggle('active', button.dataset.panel === name);
  });
  document.querySelectorAll('.panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `panel-${name}`);
  });
  el('panel-title').textContent = panelMeta[name].title;
  el('panel-subtitle').textContent = panelMeta[name].subtitle;
  if (name === 'status') {
    void loadLifecycleLog();
  }
}

function renderOverview(data) {
  const stats = [
    ['Movies', data.counts.movies],
    ['TV series', data.counts.series],
    ['Queue attention', data.counts.queueNeedingAttention],
    ['Errors logged', data.counts.errors],
  ];

  el('stat-grid').innerHTML = stats
    .map(
      ([label, value]) => `
      <div class="stat">
        <div class="label">${escapeHtml(label)}</div>
        <div class="value">${escapeHtml(value)}</div>
      </div>`,
    )
    .join('');

  if (!data.recentMovies.length) {
    el('recent-movies').innerHTML =
      '<div class="empty">No movies in the catalogue yet. Drop files into the movies folder or wait for a completed download.</div>';
  } else {
    el('recent-movies').innerHTML = data.recentMovies.map((movie) => renderPosterCard(movie)).join('');
  }

  renderActivityAccordion(data.recentActivity || []);
}

const expandedActivityCategories = new Set();
let activityAccordionBootstrapped = false;

function activityLevelRank(level) {
  if (level === 'error') return 3;
  if (level === 'warn') return 2;
  return 1;
}

function renderActivityAccordion(items) {
  const host = el('recent-activity');
  if (!host) return;
  if (!items.length) {
    host.innerHTML = '<div class="empty">No activity yet.</div>';
    return;
  }

  const groups = new Map();
  for (const item of items) {
    const key = String(item.category || 'general');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }

  if (!activityAccordionBootstrapped) {
    for (const [category, rows] of groups) {
      if (rows.some((row) => row.level === 'error' || row.level === 'warn')) {
        expandedActivityCategories.add(category);
      }
    }
    if (!expandedActivityCategories.size) {
      expandedActivityCategories.add([...groups.keys()][0]);
    }
    activityAccordionBootstrapped = true;
  }

  host.innerHTML = [...groups.entries()]
    .map(([category, rows]) => {
      const worst = rows.reduce(
        (best, row) => (activityLevelRank(row.level) > activityLevelRank(best) ? row.level : best),
        'info',
      );
      const isOpen = expandedActivityCategories.has(category);
      const tone = worst === 'error' ? 'danger' : worst === 'warn' ? 'warn' : 'ok';
      return `
        <details class="activity-accordion" data-activity-category="${escapeHtml(category)}"${isOpen ? ' open' : ''}>
          <summary class="activity-accordion-summary">
            <span class="activity-accordion-chevron">▸</span>
            <span class="activity-accordion-title">${escapeHtml(category)}</span>
            <span class="activity-accordion-count">${rows.length}</span>
            ${badge(worst, tone)}
          </summary>
          <div class="activity-accordion-body list">
            ${rows
              .map(
                (item) => `
              <div class="row">
                <div>
                  <strong>${escapeHtml(item.message)}</strong>
                  <div class="meta">${escapeHtml(item.created_at)}</div>
                </div>
                ${badge(item.level, item.level === 'error' ? 'danger' : item.level === 'warn' ? 'warn' : 'ok')}
              </div>`,
              )
              .join('')}
          </div>
        </details>`;
    })
    .join('');

  host.querySelectorAll('.activity-accordion').forEach((details) => {
    details.addEventListener('toggle', () => {
      const key = details.dataset.activityCategory;
      if (!key) return;
      if (details.open) expandedActivityCategories.add(key);
      else expandedActivityCategories.delete(key);
    });
  });
}

const expandedLibraryKeys = new Set();
let latestHealthReport = null;
let healthScanBusy = false;

function faultyInfoForItem(kind, item) {
  if (!latestHealthReport || !Array.isArray(latestHealthReport.items)) return null;
  if (kind === 'movie') {
    return latestHealthReport.items.find((f) => f.mediaType === 'movie' && f.id === item.id) || null;
  }
  const epFaults = latestHealthReport.items.filter(
    (f) => f.mediaType === 'episode' && f.seriesId === item.id,
  );
  return epFaults.length ? { count: epFaults.length, reason: epFaults[0].reason } : null;
}

function renderLibraryRow(kind, item) {
  const isMovie = kind === 'movie';
  const status = isMovie ? statusLabel(item) : seriesStatusLabel(item);
  const facts = isMovie ? movieFacts(item) : seriesFacts(item);
  const title = displayTitle(item.title);
  const key = `${kind}:${item.id}`;
  const isOpen = expandedLibraryKeys.has(key);
  const fault = faultyInfoForItem(kind, item);
  const faultBadge = fault
    ? badge(fault.count ? `${fault.count} faulty` : 'Faulty', 'danger')
    : '';
  const locationBadge = item.isArchiveLocation
    ? badge(item.storageDrive ? `Archive ${item.storageDrive}` : 'Archive', 'warn')
    : item.storageDrive
      ? badge(item.storageDrive, 'ok')
      : '';
  const locationHtml = item.locationPath
    ? `<p class="library-item-overview"><strong>Location:</strong> ${escapeHtml(item.locationPath)}</p>`
    : '';
  const sizeLabel = isMovie ? formatPreviewBytes(item.file_size) : null;
  const sizeHtml = isMovie
    ? `<p class="library-item-overview"><strong>Size:</strong> ${sizeLabel ? escapeHtml(sizeLabel) : '<span class="muted">Unknown</span>'}</p>`
    : '';
  const previewBtn = isMovie
    ? `<button type="button" class="btn-secondary card-preview-btn" data-kind="movie" data-id="${item.id}" data-title="${escapeHtml(title)}" data-location="${escapeHtml(item.locationPath || '')}">Preview</button>`
    : '';
  const posterMarkup = item.posterUrl
    ? `<img data-src="${escapeHtml(item.posterUrl)}" ${isOpen ? `src="${escapeHtml(item.posterUrl)}"` : ''} alt="${escapeHtml(title)} poster" loading="lazy" />`
    : `<div class="poster-fallback">${escapeHtml(title)}</div>`;

  return `
    <details class="library-item" data-library-key="${escapeHtml(key)}"${isOpen ? ' open' : ''}>
      <summary class="library-item-summary">
        <span class="library-item-chevron" aria-hidden="true">▸</span>
        <span class="library-item-title">${escapeHtml(title)}</span>
        ${facts ? `<span class="library-item-facts">${escapeHtml(facts)}</span>` : '<span class="library-item-facts"></span>'}
        <span class="library-item-status">${faultBadge}${locationBadge}${badge(status.text, status.kind)}</span>
      </summary>
      <div class="library-item-body">
        <div class="library-item-poster">${posterMarkup}</div>
        <div class="library-item-details">
          ${fault ? `<p class="library-item-overview" style="color: #fca5a5;"><strong>Health issue:</strong> ${escapeHtml(fault.reason)}</p>` : ''}
          ${sizeHtml}
          ${locationHtml}
          ${item.overview ? `<p class="library-item-overview">${escapeHtml(item.overview)}</p>` : '<p class="library-item-overview">No overview saved yet.</p>'}
          <div class="library-item-actions">
            ${previewBtn}
            <button type="button" class="btn-secondary card-rematch-btn" data-kind="${kind}" data-id="${item.id}" data-title="${escapeHtml(title)}" data-year="${item.year || ''}">Fix Match</button>
            <button type="button" class="btn-danger card-delete-btn" data-kind="${kind}" data-id="${item.id}" data-title="${escapeHtml(title)}" data-location="${escapeHtml(item.locationPath || '')}">Delete</button>
          </div>
        </div>
      </div>
    </details>`;
}

function bindLibraryCardActions(container) {
  container.querySelectorAll('.library-item').forEach((details) => {
    details.addEventListener('toggle', () => {
      const key = details.dataset.libraryKey;
      if (details.open) {
        if (key) expandedLibraryKeys.add(key);
        const img = details.querySelector('img[data-src]:not([src])');
        if (img) img.setAttribute('src', img.getAttribute('data-src') || '');
      } else if (key) {
        expandedLibraryKeys.delete(key);
      }
    });
  });
  container.querySelectorAll('.card-preview-btn').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      const id = Number(btn.dataset.id);
      const fromLibrary = (latest?.movieLibrary || latest?.recentMovies || []).find(
        (movie) => Number(movie.id) === id,
      );
      openMoviePreviewModal(id, btn.dataset.title || fromLibrary?.title || '', {
        locationPath: btn.dataset.location || fromLibrary?.locationPath || '',
        movie: fromLibrary || null,
      });
    });
  });
  container.querySelectorAll('.card-delete-btn').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      openDeleteModal(btn.dataset.kind, Number(btn.dataset.id), btn.dataset.title || '', {
        locationPath: btn.dataset.location || '',
      });
    });
  });
  container.querySelectorAll('.card-rematch-btn').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      openRematchModal(
        btn.dataset.kind,
        Number(btn.dataset.id),
        btn.dataset.title || '',
        btn.dataset.year || '',
      );
    });
  });
}

function movieTitleKey(movie) {
  return String(movie.title || '')
    .trim()
    .toLowerCase()
    .replace(/^(the|a|an)\s+/i, '');
}

function movieOddTitleScore(movie) {
  const title = String(movie.title || '').trim();
  if (!title) return 1000;
  let score = 0;
  if (title.length <= 2) score += 80;
  else if (title.length <= 4) score += 40;
  if (/^["'\(\[\{]/.test(title)) score += 25;
  if (/[._]{2,}/.test(title)) score += 35;
  if (/\d{3,4}p|x264|x265|bluray|web-?dl|yts/i.test(title)) score += 50;
  if (/^[^a-zA-Z0-9]+$/.test(title)) score += 90;
  if ((title.match(/[^a-zA-Z0-9\s:'\-!,.?&]/g) || []).length >= 3) score += 30;
  if (!/[a-zA-Z]/.test(title)) score += 60;
  return score;
}

function compareMoviesForSort(a, b, sortMode) {
  const titleCmp = () => movieTitleKey(a).localeCompare(movieTitleKey(b), undefined, { sensitivity: 'base' });
  const num = (value) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  };
  const dateMs = (value) => {
    const ms = Date.parse(String(value || ''));
    return Number.isFinite(ms) ? ms : null;
  };

  switch (sortMode) {
    case 'title-desc':
      return titleCmp() * -1 || Number(a.id) - Number(b.id);
    case 'year-desc': {
      const ay = num(a.year);
      const by = num(b.year);
      if (ay == null && by == null) return titleCmp();
      if (ay == null) return 1;
      if (by == null) return -1;
      return by - ay || titleCmp();
    }
    case 'year-asc': {
      const ay = num(a.year);
      const by = num(b.year);
      if (ay == null && by == null) return titleCmp();
      if (ay == null) return 1;
      if (by == null) return -1;
      return ay - by || titleCmp();
    }
    case 'added-desc': {
      const ad = dateMs(a.date_added);
      const bd = dateMs(b.date_added);
      if (ad == null && bd == null) return titleCmp();
      if (ad == null) return 1;
      if (bd == null) return -1;
      return bd - ad || titleCmp();
    }
    case 'added-asc': {
      const ad = dateMs(a.date_added);
      const bd = dateMs(b.date_added);
      if (ad == null && bd == null) return titleCmp();
      if (ad == null) return 1;
      if (bd == null) return -1;
      return ad - bd || titleCmp();
    }
    case 'runtime-desc': {
      const ar = num(a.runtime_minutes) ?? -1;
      const br = num(b.runtime_minutes) ?? -1;
      return br - ar || titleCmp();
    }
    case 'runtime-asc': {
      const ar = num(a.runtime_minutes);
      const br = num(b.runtime_minutes);
      if (ar == null && br == null) return titleCmp();
      if (ar == null) return 1;
      if (br == null) return -1;
      return ar - br || titleCmp();
    }
    case 'rating-desc': {
      const ar = num(a.rating);
      const br = num(b.rating);
      if (ar == null && br == null) return titleCmp();
      if (ar == null) return 1;
      if (br == null) return -1;
      return br - ar || titleCmp();
    }
    case 'rating-asc': {
      const ar = num(a.rating);
      const br = num(b.rating);
      if (ar == null && br == null) return titleCmp();
      if (ar == null) return 1;
      if (br == null) return -1;
      return ar - br || titleCmp();
    }
    case 'size-desc': {
      const as = num(a.file_size);
      const bs = num(b.file_size);
      if (as == null && bs == null) return titleCmp();
      if (as == null) return 1;
      if (bs == null) return -1;
      return bs - as || titleCmp();
    }
    case 'size-asc': {
      const as = num(a.file_size);
      const bs = num(b.file_size);
      if (as == null && bs == null) return titleCmp();
      if (as == null) return 1;
      if (bs == null) return -1;
      return as - bs || titleCmp();
    }
    case 'drive': {
      const ad = String(a.storageDrive || 'ZZ').toUpperCase();
      const bd = String(b.storageDrive || 'ZZ').toUpperCase();
      return (
        Number(Boolean(b.isArchiveLocation)) - Number(Boolean(a.isArchiveLocation)) ||
        ad.localeCompare(bd) ||
        String(a.locationPath || '').localeCompare(String(b.locationPath || ''), undefined, {
          sensitivity: 'base',
        }) ||
        titleCmp()
      );
    }
    case 'missing-overview': {
      const aMissing = !String(a.overview || '').trim();
      const bMissing = !String(b.overview || '').trim();
      return Number(bMissing) - Number(aMissing) || titleCmp();
    }
    case 'odd-title':
      return movieOddTitleScore(b) - movieOddTitleScore(a) || titleCmp();
    case 'unwatched': {
      const aWatched = Boolean(a.watched);
      const bWatched = Boolean(b.watched);
      return Number(aWatched) - Number(bWatched) || titleCmp();
    }
    case 'title-asc':
    default:
      return titleCmp() || Number(a.id) - Number(b.id);
  }
}

function renderLibrary(data) {
  const mount = el('movie-table');
  const allMovies = data.movieLibrary || data.recentMovies || [];
  const q = (el('movie-search')?.value || '').trim().toLowerCase();
  const locationFilter = el('movie-location-filter')?.value || 'all';
  const sortMode = el('movie-sort')?.value || 'title-asc';
  const filtered = allMovies
    .filter((m) => {
      if (locationFilter === 'primary' && m.isArchiveLocation) return false;
      if (locationFilter === 'archive' && !m.isArchiveLocation) return false;
      if (!q) return true;
      return `${m.title || ''} ${m.year || ''} ${m.genres || ''} ${m.locationPath || ''} ${m.storageDrive || ''}`
        .toLowerCase()
        .includes(q);
    })
    .slice()
    .sort((a, b) => compareMoviesForSort(a, b, sortMode));

  if (el('movie-count-label')) {
    const archiveCount = allMovies.filter((m) => m.isArchiveLocation).length;
    el('movie-count-label').textContent = q || locationFilter !== 'all'
      ? `${filtered.length} of ${allMovies.length} movies`
      : `${allMovies.length} movie${allMovies.length === 1 ? '' : 's'}${archiveCount ? ` · ${archiveCount} archive/other` : ''}`;
  }

  if (!filtered.length) {
    mount.innerHTML = allMovies.length
      ? '<div class="empty">No movies match that filter.</div>'
      : '<div class="empty">Catalogue is empty. Drop files into movies or click Scan all library folders.</div>';
    return;
  }

  mount.innerHTML = filtered.map((movie) => renderLibraryRow('movie', movie)).join('');
  bindLibraryCardActions(mount);
}

function renderTvLibrary(data) {
  const mount = el('series-table');
  const series = data.seriesLibrary || [];
  const q = (el('series-search')?.value || '').trim().toLowerCase();
  const locationFilter = el('series-location-filter')?.value || 'all';
  const filtered = series.filter((s) => {
    if (locationFilter === 'primary' && s.isArchiveLocation) return false;
    if (locationFilter === 'archive' && !s.isArchiveLocation) return false;
    if (!q) return true;
    return `${s.title || ''} ${s.year || ''} ${s.genres || ''} ${s.locationPath || ''} ${s.storageDrive || ''}`
      .toLowerCase()
      .includes(q);
  });

  if (el('series-count-label')) {
    const archiveCount = series.filter((s) => s.isArchiveLocation).length;
    el('series-count-label').textContent = q || locationFilter !== 'all'
      ? `${filtered.length} of ${series.length} shows`
      : `${series.length} show${series.length === 1 ? '' : 's'}${archiveCount ? ` · ${archiveCount} archive/other` : ''}`;
  }

  if (!filtered.length) {
    mount.innerHTML = series.length
      ? '<div class="empty">No TV shows match that filter.</div>'
      : '<div class="empty">No TV series in the catalogue yet. Finished episode downloads will appear here after import.</div>';
    return;
  }

  mount.innerHTML = filtered.map((item) => renderLibraryRow('series', item)).join('');
  bindLibraryCardActions(mount);
}

function queueBadgeKind(status) {
  if (status === 'error') return 'danger';
  if (status === 'review' || status === 'processing') return 'warn';
  if (status === 'done') return 'ok';
  return '';
}

function renderQueue(data) {
  if (!data.queueItems.length) {
    el('queue-table').innerHTML =
      '<div class="empty">Nothing needs attention. Files that can\'t be added to the library will appear here.</div>';
    return;
  }

  el('queue-table').innerHTML = data.queueItems
    .map((item) => {
      const actionable = ['pending', 'review', 'error', 'processing'].includes(item.status);
      const actions = actionable
        ? `<div class="queue-actions">
             <button type="button" class="btn-tiny" data-queue-action="rename" data-queue-id="${item.id}">Rename</button>
             <button type="button" class="btn-tiny" data-queue-action="retry" data-queue-id="${item.id}">Retry</button>
             <button type="button" class="btn-tiny btn-tiny-muted" data-queue-action="dismiss" data-queue-id="${item.id}">Dismiss</button>
           </div>`
        : '';
      return `
      <div class="row queue-row">
        <div>
          <strong>${escapeHtml(item.title_guess || 'Unknown title')}</strong>
          <div class="meta">${escapeHtml(item.source_path)}</div>
          ${item.error_message ? `<div class="meta">${escapeHtml(item.error_message)}</div>` : ''}
          ${actions}
        </div>
        ${badge(item.status, queueBadgeKind(item.status))}
      </div>`;
    })
    .join('');

  el('queue-table').querySelectorAll('[data-queue-action]').forEach((button) => {
    button.addEventListener('click', () => {
      const id = Number(button.dataset.queueId);
      if (button.dataset.queueAction === 'rename') {
        const item = data.queueItems.find((q) => q.id === id);
        const current = String(item?.source_path || '').split(/[\\/]/).pop() || '';
        const name = window.prompt(
          'Correct the file name (include the year if you can, e.g. "Raw Deal (1986).mkv"). PicSee renames the file and tries again.',
          current,
        );
        if (!name || name.trim() === current) return;
        void runQueueAction('rename', id, button, { name: name.trim() });
        return;
      }
      void runQueueAction(button.dataset.queueAction, id, button);
    });
  });
}

async function runQueueAction(action, id, button, body = {}) {
  if (!action || !Number.isFinite(id)) return;
  const original = button.textContent;
  button.disabled = true;
  button.textContent = '…';
  try {
    const response = await fetch(`/api/queue/${id}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) {
      throw new Error(payload.message || payload.error || `Queue ${action} failed`);
    }
    await refresh();
  } catch (error) {
    alert(error instanceof Error ? error.message : String(error));
    button.disabled = false;
    button.textContent = original;
    if (action === 'rename') await refresh();
  }
}

let libraryScanPollTimer = null;
let libraryScanWasRunning = false;

function formatScanClock(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return String(iso).replace('T', ' ').slice(11, 19);
  }
}

function libraryScanPhaseLabel(scan) {
  if (scan.running && scan.phase === 'discovering') return 'Discovering folders';
  if (scan.running && scan.phase === 'importing') return 'Importing videos';
  if (scan.running) return 'Scanning';
  if (scan.phase === 'done' || scan.finishedAt) return 'Finished';
  return 'Idle';
}

function renderLibraryScanRecent(recent) {
  const rows = Array.isArray(recent) ? recent.slice(0, 20) : [];
  if (!rows.length) {
    return '<div class="empty library-scan-log-empty">Scan activity will appear here…</div>';
  }
  return `
    <div class="library-scan-log" aria-live="polite">
      ${rows
        .map((row) => {
          const tone = row.ok ? 'ok' : 'danger';
          const label = row.ok ? 'OK' : 'Fail';
          return `
            <div class="library-scan-log-row">
              <span class="library-scan-log-time">${escapeHtml(formatScanClock(row.at))}</span>
              ${badge(label, tone)}
              <div class="library-scan-log-copy">
                <strong>${escapeHtml(row.name || '')}</strong>
                <div class="meta">${escapeHtml(row.detail || '')}</div>
              </div>
            </div>`;
        })
        .join('')}
    </div>`;
}

function renderLibraryScanProgress(scan) {
  const mount = el('scan-library-progress');
  const btn = el('scan-library-btn');
  const stopBtn = el('scan-library-stop-btn');
  const status = el('scan-library-status');
  if (!mount || !scan) return;

  if (btn) btn.disabled = Boolean(scan.running);
  if (stopBtn) stopBtn.hidden = !scan.running;

  const total = Number(scan.total) || 0;
  const processed = Number(scan.processed) || 0;
  const imported = Number(scan.imported) || 0;
  const failed = Number(scan.failed) || 0;
  const skipped = Number(scan.skipped) || 0;
  const pct =
    scan.running && scan.phase === 'discovering'
      ? 0
      : total > 0
        ? Math.min(100, Math.round((processed / total) * 100))
        : scan.finishedAt
          ? 100
          : 0;
  const phase = libraryScanPhaseLabel(scan);

  if (scan.running) {
    const discovering = scan.phase === 'discovering';
    if (status) {
      status.textContent = discovering
        ? `Discovering… checked ${processed} · ${skipped} already catalogued`
        : `Scanning ${processed} / ${total} · imported ${imported} · failed ${failed}`;
    }
    mount.innerHTML = `
      <div class="library-scan-card is-running">
        <div class="library-scan-head">
          <strong>${escapeHtml(phase)}</strong>
          <span class="muted">${escapeHtml(scan.message || scan.currentFile || 'Working…')}</span>
        </div>
        <div class="download-progress" style="margin-top: 8px;">
          <div class="download-progress-track">
            <div class="download-progress-fill${discovering ? ' is-mixed library-scan-indeterminate' : ''}" style="width:${discovering ? 35 : pct}%"></div>
          </div>
          <span class="download-progress-label">${discovering ? 'scan' : `${pct}%`}</span>
        </div>
        <div class="library-scan-stats">
          <span>${discovering ? 'Checked' : 'Processed'} <strong>${processed}</strong>${!discovering && total ? ` / ${total}` : ''}</span>
          <span>Imported <strong>${imported}</strong></span>
          <span>Failed <strong>${failed}</strong></span>
          <span>Skipped <strong>${skipped}</strong></span>
        </div>
        ${scan.currentFile ? `<div class="meta" style="margin-top: 8px;">${escapeHtml(scan.currentFile)}</div>` : ''}
        ${scan.currentFolder ? `<div class="meta library-scan-folder" title="${escapeHtml(scan.currentFolder)}">Folder: ${escapeHtml(scan.currentFolder)}</div>` : ''}
        ${renderLibraryScanRecent(scan.recent)}
      </div>`;
    return;
  }

  if (scan.finishedAt) {
    if (status) {
      status.textContent =
        total > 0
          ? `Last scan: imported ${imported} of ${total} (${failed} failed, ${skipped} skipped)`
          : 'Last scan: all videos already catalogued.';
    }
    mount.innerHTML = `
      <div class="library-scan-card">
        <div class="library-scan-head">
          <strong>${escapeHtml(phase)}</strong>
          <span class="muted">${escapeHtml(scan.message || status?.textContent || '')}</span>
        </div>
        <div class="library-scan-stats">
          <span>Imported <strong>${imported}</strong></span>
          <span>Failed <strong>${failed}</strong></span>
          <span>Skipped <strong>${skipped}</strong></span>
          <span>Finished <strong>${escapeHtml(formatScanClock(scan.finishedAt))}</strong></span>
        </div>
        ${renderLibraryScanRecent(scan.recent)}
      </div>`;
    return;
  }

  mount.innerHTML = '';
}

function stopLibraryScanPolling() {
  if (libraryScanPollTimer) {
    clearInterval(libraryScanPollTimer);
    libraryScanPollTimer = null;
  }
}

function ensureLibraryScanPolling() {
  if (libraryScanPollTimer) return;
  libraryScanPollTimer = setInterval(() => {
    void pollLibraryScan();
  }, 900);
}

async function pollLibraryScan() {
  try {
    const res = await fetch('/api/library/scan/status');
    if (!res.ok) return;
    const scan = await res.json();
    renderLibraryScanProgress(scan);
    if (scan.running) {
      libraryScanWasRunning = true;
      ensureLibraryScanPolling();
      return;
    }
    stopLibraryScanPolling();
    if (libraryScanWasRunning) {
      libraryScanWasRunning = false;
      await refresh();
    }
  } catch {
    /* ignore transient polling errors */
  }
}

async function scanLibraryFolders() {
  const status = el('scan-library-status');
  const button = el('scan-library-btn');
  if (button) button.disabled = true;
  if (status) status.textContent = 'Starting full library scan…';
  libraryScanWasRunning = true;
  try {
    const response = await fetch('/api/library/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Library scan failed');
    renderLibraryScanProgress(payload);
    if (payload.running) {
      ensureLibraryScanPolling();
      return;
    }
    libraryScanWasRunning = false;
    if (Number(payload.total) === 0) {
      if (status) status.textContent = 'All videos in movies/tv are already catalogued.';
    }
    await refresh();
  } catch (error) {
    libraryScanWasRunning = false;
    if (status) status.textContent = error instanceof Error ? error.message : String(error);
    if (button) button.disabled = false;
  }
}

const expandedDownloadIds = new Set();

function downloadStatusLabel(status) {
  if (status === 'stopped') return 'STALLED';
  if (status === 'finalizing') return 'Finalizing';
  if (status === 'mixed') return 'Mixed';
  return 'Downloading';
}

function downloadStatusTone(status, growing) {
  if (status === 'stopped') return 'danger';
  if (status === 'mixed') return 'warn';
  if (status === 'finalizing') return 'ok';
  return growing ? 'warn' : 'ok';
}

function renderDownloadPartRow(part) {
  const percent = Math.max(0, Math.min(100, Math.round(Number(part.progressPercent) || 0)));
  const statusText = downloadStatusLabel(part.status);
  const tone = downloadStatusTone(part.status, part.growing);
  const fillClass =
    part.status === 'stopped'
      ? 'download-progress-fill is-stalled'
      : part.status === 'finalizing'
        ? 'download-progress-fill is-done'
        : 'download-progress-fill';
  return `
    <div class="download-part">
      <div class="download-part-head">
        <strong>${escapeHtml(part.label || 'Episode')}</strong>
        ${badge(statusText, tone)}
        <span class="download-progress-label">${percent}%</span>
      </div>
      <div class="meta download-part-path" title="${escapeHtml(part.filePath || '')}">${escapeHtml(part.filePath || '')}</div>
      <div class="meta">${escapeHtml(part.sizeLabel || '')}</div>
      <div class="download-progress download-progress--compact" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}">
        <div class="download-progress-track">
          <div class="${fillClass}" style="width:${percent}%"></div>
        </div>
      </div>
    </div>`;
}

function renderActiveDownloads(items = [], options = {}) {
  const mount = el('active-downloads');
  if (!mount) return;

  if (!items.length) {
    mount.innerHTML =
      options.emptyHtml ||
      '<div class="empty">No videos downloading right now. New files in incoming/completed will show here with a progress bar.</div>';
    return;
  }

  mount.innerHTML = items
    .map((item) => {
      const percent = Math.max(0, Math.min(100, Math.round(Number(item.progressPercent) || 0)));
      const title = displayTitle(item.title) || 'Downloading';
      const parts = Array.isArray(item.parts) ? item.parts : [];
      const hasParts = parts.length > 1;
      const expanded = hasParts && (expandedDownloadIds.has(item.id) || item.status === 'mixed');
      if (expanded) expandedDownloadIds.add(item.id);
      const statusText = downloadStatusLabel(item.status);
      const statusTone = downloadStatusTone(item.status, item.growing);
      const poster = item.posterUrl
        ? `<img class="download-thumb" src="${escapeHtml(item.posterUrl)}" alt="" loading="lazy" />`
        : `<div class="download-thumb download-thumb-fallback">${escapeHtml(title.slice(0, 1))}</div>`;
      const deleteBtn =
        item.status === 'stopped'
          ? `<button type="button" class="btn-tiny btn-tiny-danger delete-stopped-dl-btn" data-dl-id="${escapeHtml(item.id)}" data-dl-title="${escapeHtml(title)}" data-dl-path="${escapeHtml(item.filePath || '')}">Delete</button>`
          : '';
      const expandBtn = hasParts
        ? `<button type="button" class="btn-tiny download-expand-btn" data-dl-expand="${escapeHtml(item.id)}" aria-expanded="${expanded ? 'true' : 'false'}">${expanded ? 'Hide episodes' : `Show ${parts.length} episodes`}</button>`
        : '';
      const pathMeta = hasParts
        ? ''
        : `<div class="meta">${escapeHtml(item.filePath || '')}</div>`;
      const partsHtml = hasParts
        ? `<div class="download-parts"${expanded ? '' : ' hidden'}>${parts.map(renderDownloadPartRow).join('')}</div>`
        : '';
      return `
        <div class="row download-row${hasParts ? ' download-row--grouped' : ''}" data-dl-group="${escapeHtml(item.id)}">
          ${poster}
          <div class="download-copy">
            <strong>${escapeHtml(title)}</strong>
            <div class="meta">${escapeHtml(item.subtitle || '')}</div>
            ${pathMeta}
            <div class="download-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}">
              <div class="download-progress-track">
                <div class="download-progress-fill${item.status === 'stopped' ? ' is-stalled' : ''}${item.status === 'mixed' ? ' is-mixed' : ''}" style="width:${percent}%"></div>
              </div>
              <span class="download-progress-label">${percent}%</span>
            </div>
            ${partsHtml}
          </div>
          <div class="queue-actions" style="margin-top:0; align-items:center;">
            ${badge(statusText, statusTone)}
            ${expandBtn}
            ${deleteBtn}
          </div>
        </div>`;
    })
    .join('');

  mount.querySelectorAll('.download-expand-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.dlExpand;
      if (!id) return;
      const row = mount.querySelector(`[data-dl-group="${CSS.escape(id)}"]`);
      const partsEl = row?.querySelector('.download-parts');
      if (!partsEl) return;
      const open = partsEl.hasAttribute('hidden');
      if (open) {
        partsEl.removeAttribute('hidden');
        expandedDownloadIds.add(id);
        btn.textContent = 'Hide episodes';
        btn.setAttribute('aria-expanded', 'true');
      } else {
        partsEl.setAttribute('hidden', '');
        expandedDownloadIds.delete(id);
        const count = row?.querySelectorAll('.download-part').length || 0;
        btn.textContent = `Show ${count} episodes`;
        btn.setAttribute('aria-expanded', 'false');
      }
    });
  });

  mount.querySelectorAll('.delete-stopped-dl-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.dlId;
      const title = btn.dataset.dlTitle || 'this stopped download';
      const filePath = btn.dataset.dlPath || '';
      if (
        !window.confirm(
          `Permanently delete stopped download "${title}" and remove its data from disk?\n\n${filePath}`,
        )
      ) {
        return;
      }
      btn.disabled = true;
      btn.textContent = 'Deleting…';
      try {
        const res = await fetch(`/api/downloads/${encodeURIComponent(id)}`, { method: 'DELETE' });
        const payload = await res.json();
        if (!res.ok) throw new Error(payload.error || 'Could not delete stopped download');
        await refresh();
      } catch (error) {
        window.alert(error instanceof Error ? error.message : String(error));
        btn.disabled = false;
        btn.textContent = 'Delete';
      }
    });
  });
}

function renderDownloads(data) {
  // PicSee torrents are listed above — only show other/on-disk arrivals here.
  const diskOnly = (data.activeDownloads || []).filter((item) => item.source !== 'torlnk');
  renderActiveDownloads(diskOnly, {
    emptyHtml:
      '<div class="empty">No extra files on disk. Active torrents from this page are listed above.</div>',
  });
}

function renderOpenSubtitles(data) {
  const mount = el('opensubtitles-status');
  if (!mount) return;
  const status = data.openSubtitles || {
    configured: false,
    message: 'OpenSubtitles status unavailable',
  };
  mount.innerHTML = `
    <div class="row">
      <div>
        <strong>OpenSubtitles</strong>
        <div class="meta">${escapeHtml(status.message)}</div>
        <div class="meta">Get a free API consumer key at opensubtitles.com/en/consumers and put it in <code>.env</code> as OPENSUBTITLES_API_KEY, then restart the server.</div>
      </div>
      ${badge(status.configured ? 'Configured' : 'Not configured', status.configured ? 'ok' : 'warn')}
    </div>`;
}

let pathsFormLoaded = false;
let pathsFormDirty = false;
let detectedProjectRoot = '';
let fireTvUrlLoaded = false;
let fireTvUrlDirty = false;

function formatBytes(bytes) {
  if (bytes == null || !Number.isFinite(Number(bytes))) return 'n/a';
  const n = Number(bytes);
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function renderSettings(data) {
  renderOpenSubtitles(data);

  if (data.pathsConfig?.projectRoot) {
    detectedProjectRoot = data.pathsConfig.projectRoot;
  }

  if (data.pathsConfig && (!pathsFormLoaded || !pathsFormDirty)) {
    const mediaRootInput = el('path-media-root');
    const incomingInput = el('path-incoming');
    const completedInput = el('path-completed');
    const moviesInput = el('path-movies');
    const extraMoviesInput = el('path-extra-movies');
    const tvInput = el('path-tv');
    const artworkInput = el('path-artwork');
    const subtitlesInput = el('path-subtitles');
    const tempInput = el('path-temp');
    const databaseInput = el('path-database');
    const envSelect = el('path-environment');
    if (mediaRootInput) mediaRootInput.value = data.pathsConfig.mediaRoot || '';
    if (incomingInput) incomingInput.value = data.pathsConfig.incomingFolder || '';
    if (completedInput) completedInput.value = data.pathsConfig.completedFolder || '';
    if (moviesInput) moviesInput.value = data.pathsConfig.movies || '';
    if (extraMoviesInput) {
      extraMoviesInput.value = Array.isArray(data.pathsConfig.extraMovieFolders)
        ? data.pathsConfig.extraMovieFolders.join('\n')
        : '';
    }
    if (tvInput) tvInput.value = data.pathsConfig.tv || '';
    if (artworkInput) artworkInput.value = data.pathsConfig.artworkCache || '';
    if (subtitlesInput) subtitlesInput.value = data.pathsConfig.subtitlesCache || '';
    if (tempInput) tempInput.value = data.pathsConfig.temp || '';
    if (databaseInput) databaseInput.value = data.pathsConfig.database || '';
    if (envSelect) envSelect.value = data.pathsConfig.environment === 'production' ? 'production' : 'development';
    pathsFormLoaded = true;
  }

}

function renderFireTv(firetv) {
  if (!firetv) return;
  const urlInput = el('firetv-server-url');
  if (urlInput && (!fireTvUrlLoaded || !fireTvUrlDirty)) {
    urlInput.value = firetv.serverUrl || '';
    fireTvUrlLoaded = true;
  }

  const hints = el('firetv-lan-hints');
  if (hints) {
    const candidates = firetv.lan?.candidates || [];
    if (candidates.length) {
      hints.innerHTML =
        'Detected on this PC: ' +
        candidates
          .map(
            (c) =>
              `<button type="button" class="lan-chip" data-url="${escapeHtml(c.url)}">${escapeHtml(c.name)}: ${escapeHtml(c.url)}</button>`,
          )
          .join('');
      hints.querySelectorAll('.lan-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (urlInput) {
            urlInput.value = btn.dataset.url || '';
            fireTvUrlDirty = true;
          }
        });
      });
    } else {
      hints.textContent = 'Enter this PC’s LAN IP and port (e.g. http://192.168.1.50:8787).';
    }
  }

  const statusList = el('firetv-status-list');
  if (statusList) {
    const adb = firetv.adb || { available: false };
    const apk = firetv.apk || { available: false };
    statusList.innerHTML = `
      <div class="row">
        <div>
          <strong>ADB tool</strong>
          <div class="meta">${escapeHtml(adb.available ? `${adb.version} (${adb.path})` : 'ADB not found. Place platform-tools in tools/platform-tools/ or install Android SDK.')}</div>
        </div>
        ${badge(adb.available ? 'Ready' : 'Missing', adb.available ? 'ok' : 'danger')}
      </div>
      <div class="row">
        <div>
          <strong>Pre-built PicSee TV APK</strong>
          <div class="meta">${escapeHtml(apk.available ? `${apk.path} (${formatBytes(apk.sizeBytes)})` : 'PicSee TV APK not built yet — run Gradle or configure a pre-built APK')}</div>
        </div>
        ${badge(apk.available ? 'Ready' : 'Missing', apk.available ? 'ok' : 'danger')}
      </div>
      <div class="row">
        <div>
          <strong>Direct APK URL (Fire TV Downloader app)</strong>
          <div class="meta"><code>${escapeHtml(firetv.downloadUrl || '')}</code></div>
        </div>
        ${badge(apk.available ? 'Online' : 'Unavailable', apk.available ? 'ok' : 'warn')}
      </div>
    `;
  }

  const devicesMount = el('firetv-devices');
  if (!devicesMount) return;
  const devices = firetv.devices || [];
  if (!devices.length) {
    devicesMount.innerHTML =
      '<div class="empty">No Fire Sticks saved yet. Add your Fire Stick IP above to push PicSee in one click.</div>';
    return;
  }

  devicesMount.innerHTML = devices
    .map((d) => {
      const statusKind =
        d.lastStatus === 'connected' ? 'ok' : d.lastStatus === 'unauthorized' ? 'warn' : d.lastStatus === 'offline' ? 'danger' : '';
      const statusLabel =
        d.lastStatus === 'connected'
          ? `Connected${d.lastModel ? ` · ${d.lastModel}` : ''}`
          : d.lastStatus === 'unauthorized'
            ? 'Approve on TV'
            : d.lastStatus === 'offline'
              ? 'Offline'
              : 'Not tested';
      const installedMeta = d.lastInstalledAt
        ? ` · Last installed ${new Date(d.lastInstalledAt).toLocaleString()}`
        : '';
      return `
        <div class="row">
          <div>
            <strong>${escapeHtml(d.name)}</strong>
            <div class="meta">${escapeHtml(d.host)}:${escapeHtml(d.port)}${escapeHtml(installedMeta)}</div>
            ${d.lastMessage ? `<div class="meta">${escapeHtml(d.lastMessage)}</div>` : ''}
          </div>
          <div class="device-actions">
            ${badge(statusLabel, statusKind)}
            <button type="button" class="btn-secondary firetv-act-btn" data-action="test" data-id="${escapeHtml(d.id)}">Test</button>
            <button type="button" class="btn-primary glass-btn glass-btn--primary firetv-act-btn" data-action="install" data-id="${escapeHtml(d.id)}">Install &amp; Configure</button>
            <button type="button" class="btn-secondary firetv-act-btn" data-action="launch" data-id="${escapeHtml(d.id)}">Launch</button>
            <button type="button" class="btn-danger firetv-act-btn" data-action="delete" data-id="${escapeHtml(d.id)}">Remove</button>
          </div>
        </div>`;
    })
    .join('');

  devicesMount.querySelectorAll('.firetv-act-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      void handleFireTvDeviceAction(btn.dataset.action, btn.dataset.id, btn);
    });
  });
}

async function handleFireTvDeviceAction(action, id, button) {
  const status = el('firetv-add-status');
  const encodedId = encodeURIComponent(id);
  const serverUrl = el('firetv-server-url')?.value?.trim() || '';

  if (action === 'delete') {
    if (!confirm('Remove this Fire Stick from the list?')) return;
  }

  button.disabled = true;
  if (status) {
    status.textContent =
      action === 'install'
        ? 'Connecting via ADB, installing APK, and configuring server URL (may take 15–30s)…'
        : action === 'test'
          ? 'Testing ADB connection…'
          : action === 'launch'
            ? 'Launching PicSee on Fire Stick…'
            : 'Removing…';
  }

  try {
    let response;
    if (action === 'delete') {
      response = await fetch(`/api/firetv/devices/${encodedId}`, { method: 'DELETE' });
    } else {
      response = await fetch(`/api/firetv/devices/${encodedId}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverUrl }),
      });
    }
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `${action} failed`);
    if (status) status.textContent = payload.message || 'Done.';
    await refresh();
  } catch (error) {
    if (status) status.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    button.disabled = false;
  }
}

function lifecycleLevelKind(level) {
  if (level === 'error') return 'danger';
  if (level === 'warn') return 'warn';
  return 'ok';
}

function formatLifecycleDetails(entry) {
  const skip = new Set(['ts', 'level', 'event', 'pid', 'uptimeSec']);
  const bits = [];
  for (const [key, value] of Object.entries(entry || {})) {
    if (skip.has(key) || value == null || value === '') continue;
    if (typeof value === 'object') {
      try {
        bits.push(`${key}=${JSON.stringify(value)}`);
      } catch {
        bits.push(`${key}=[object]`);
      }
    } else {
      bits.push(`${key}=${value}`);
    }
  }
  return bits.join(' · ');
}

function renderLifecycleLog(data) {
  const list = el('lifecycle-log-list');
  const pathEl = el('lifecycle-log-path');
  const status = el('lifecycle-log-status');
  if (!list) return;

  if (pathEl) {
    pathEl.textContent = data?.path
      ? `Log file: ${data.path}${data.exists ? ` · ${data.rawLineCount || 0} events` : ' · not created yet'}`
      : '';
  }

  const entries = Array.isArray(data?.entries) ? data.entries : [];
  if (!entries.length) {
    list.innerHTML =
      '<div class="empty">No lifecycle events yet. Restart PicSee once to begin logging starts/stops.</div>';
    if (status) status.textContent = data?.exists === false ? 'Waiting for first boot entry' : 'Empty';
    return;
  }

  list.innerHTML = entries
    .map((entry) => {
      const when = entry.ts ? new Date(entry.ts).toLocaleString() : 'Unknown time';
      const details = formatLifecycleDetails(entry);
      return `
        <div class="row lifecycle-log-row">
          <div>
            <strong>${escapeHtml(entry.event || 'event')}</strong>
            <div class="meta">${escapeHtml(when)}${entry.pid ? ` · pid ${escapeHtml(entry.pid)}` : ''}${
              entry.uptimeSec != null ? ` · up ${escapeHtml(entry.uptimeSec)}s` : ''
            }</div>
            ${details ? `<div class="meta">${escapeHtml(details)}</div>` : ''}
          </div>
          ${badge(String(entry.level || 'info'), lifecycleLevelKind(entry.level))}
        </div>`;
    })
    .join('');

  if (status) status.textContent = `Showing ${entries.length} newest`;
}

async function loadLifecycleLog() {
  const status = el('lifecycle-log-status');
  if (status) status.textContent = 'Loading…';
  try {
    const response = await fetch('/api/system/lifecycle-log?limit=120');
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 404) {
        throw new Error('Lifecycle log API missing — restart PicSee to load the new server code.');
      }
      throw new Error(data.error || data.message || 'Failed to load lifecycle log');
    }
    renderLifecycleLog(data);
  } catch (error) {
    const list = el('lifecycle-log-list');
    if (list) {
      list.innerHTML = `<div class="empty">${escapeHtml(
        error instanceof Error ? error.message : String(error),
      )}</div>`;
    }
    if (status) status.textContent = 'Failed to load';
  }
}

function renderStatus(data) {
  void loadLifecycleLog();
  el('system-tools').innerHTML = `
    <div class="row">
      <div><strong>FFmpeg</strong><div class="meta">${escapeHtml(data.tools.ffmpeg.version || 'Not found')}</div></div>
      ${badge(data.tools.ffmpeg.available ? 'Available' : 'Missing', data.tools.ffmpeg.available ? 'ok' : 'danger')}
    </div>
    <div class="row">
      <div><strong>FFprobe</strong><div class="meta">${escapeHtml(data.tools.ffprobe.version || 'Not found')}</div></div>
      ${badge(data.tools.ffprobe.available ? 'Available' : 'Missing', data.tools.ffprobe.available ? 'ok' : 'danger')}
    </div>
    <div class="row">
      <div><strong>Database size</strong><div class="meta">${escapeHtml(data.database.path)}</div></div>
      ${badge(data.database.sizeBytes != null ? `${data.database.sizeBytes} bytes` : 'n/a')}
    </div>
    <div class="row">
      <div><strong>Environment</strong><div class="meta">Change folders in config/paths.json for production</div></div>
      ${badge(data.environment)}
    </div>
  `;

  el('folder-health').innerHTML = data.folders
    .map(
      (folder) => `
      <div class="row">
        <div>
          <strong>${escapeHtml(folder.key)}</strong>
          <div class="meta">${escapeHtml(folder.path)}</div>
        </div>
        ${badge(folder.exists ? 'OK' : 'Missing', folder.exists ? 'ok' : 'danger')}
      </div>`,
    )
    .join('');

  renderMediaHealth(data.healthReport ?? latestHealthReport);
}

function healthCodeLabel(code) {
  if (code === 'incomplete') return 'Incomplete';
  if (code === 'missing') return 'Missing';
  if (code === 'empty') return 'Empty';
  return 'Corrupt';
}

function renderFaultyRowsHtml(items) {
  return items
    .map(
      (item) => `
      <div class="row">
        <div style="min-width: 0;">
          <strong>${escapeHtml(item.title)}</strong>
          <span class="muted" style="margin-left: 6px; font-size: 0.82rem;">${escapeHtml(item.subtitle || '')}</span>
          <div class="meta" style="color: #fca5a5;">${escapeHtml(item.reason)}</div>
          <div class="meta">${escapeHtml(item.filePath || '')}</div>
        </div>
        <div style="display: flex; align-items: center; gap: 8px; flex-shrink: 0;">
          ${badge(healthCodeLabel(item.code), 'danger')}
          <button
            type="button"
            class="btn-danger health-delete-btn"
            data-kind="${escapeHtml(item.mediaType)}"
            data-id="${item.id}"
            data-title="${escapeHtml(item.title)}"
          >Delete</button>
        </div>
      </div>`,
    )
    .join('');
}

function bindHealthDeleteButtons(container) {
  if (!container) return;
  container.querySelectorAll('.health-delete-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      openDeleteModal(
        btn.dataset.kind,
        Number(btn.dataset.id),
        btn.dataset.title || 'item',
        { defaultDeleteFiles: true },
      );
    });
  });
}

let healthPollTimer = null;

function renderHealthProgress(progress) {
  const progEl = el('health-scan-progress');
  const statusEl = el('health-scan-status');
  const stopBtn = el('stop-health-btn');
  const buttons = [el('scan-health-btn'), el('movie-health-btn'), el('series-health-btn')].filter(Boolean);
  if (!progress) return;

  healthScanBusy = Boolean(progress.running);
  buttons.forEach((b) => {
    b.disabled = healthScanBusy;
  });
  if (stopBtn) stopBtn.hidden = !healthScanBusy;

  if (progress.running) {
    const pct =
      progress.totalInRun > 0
        ? Math.min(100, Math.round((progress.processed / progress.totalInRun) * 100))
        : 0;
    const batchLabel =
      progress.totalBatches > 0 ? `Batch ${progress.batchIndex}/${progress.totalBatches} · ` : '';
    const remLabel =
      progress.remainingUnchecked > 0
        ? ` · ${progress.remainingUnchecked.toLocaleString()} remaining in library`
        : '';
    if (statusEl) {
      statusEl.textContent = `${batchLabel}${progress.processed.toLocaleString()} / ${progress.totalInRun.toLocaleString()} (${pct}%) · ${progress.faultyInRun} faulty${remLabel}`;
    }
    if (progEl) {
      progEl.innerHTML = `
        <div style="background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);border-radius:10px;padding:10px 12px;">
          <div style="display:flex;justify-content:space-between;font-size:0.8rem;margin-bottom:6px;gap:12px;">
            <span>Checking: <strong>${escapeHtml(progress.currentTitle || 'Preparing batch…')}</strong></span>
            <span>${pct}%</span>
          </div>
          <div style="height:6px;border-radius:999px;background:rgba(255,255,255,0.1);overflow:hidden;">
            <div style="height:100%;width:${pct}%;background:#e50914;transition:width 0.25s ease;"></div>
          </div>
        </div>`;
    }
  } else {
    if (progEl) progEl.innerHTML = '';
    if (statusEl && progress.totalCatalog > 0) {
      const parts = [
        `${progress.verifiedTotal.toLocaleString()} / ${progress.totalCatalog.toLocaleString()} verified healthy`,
      ];
      if (progress.remainingUnchecked > 0) {
        parts.push(`${progress.remainingUnchecked.toLocaleString()} unchecked`);
      }
      if (progress.cancelled) parts.push('stopped');
      statusEl.textContent = parts.join(' · ');
    }
  }
}

function renderMediaHealth(report, progress = null) {
  latestHealthReport = report || null;
  const listEl = el('media-health-list');
  const overviewCard = el('overview-health-card');
  const overviewList = el('overview-health-list');

  if (progress) renderHealthProgress(progress);

  if (listEl) {
    if (!report) {
      listEl.innerHTML =
        '<div class="empty">No scan run yet. Choose a batch size and click <strong>Scan Media Health</strong> — files are checked in gentle background batches of 20.</div>';
    } else if (report.faultyCount === 0) {
      const secs = ((report.durationMs || 0) / 1000).toFixed(1);
      const remNote =
        report.uncheckedCount > 0
          ? ` · ${report.uncheckedCount.toLocaleString()} still unchecked (click Scan again for next batch)`
          : '';
      listEl.innerHTML = `
        <div class="row">
          <div>
            <strong>${report.uncheckedCount > 0 ? 'No issues in checked files' : 'All catalogued media is playable'}</strong>
            <div class="meta">${report.healthyCount.toLocaleString()} verified healthy${secs > 0 ? ` · last batch ${secs}s` : ''}${remNote}</div>
          </div>
          ${badge(report.uncheckedCount > 0 ? 'Batch clean' : 'All healthy', 'ok')}
        </div>`;
    } else {
      listEl.innerHTML = renderFaultyRowsHtml(report.items);
      bindHealthDeleteButtons(listEl);
    }
  }

  if (overviewCard && overviewList) {
    if (report && report.faultyCount > 0) {
      overviewCard.hidden = false;
      overviewList.innerHTML = renderFaultyRowsHtml(report.items);
      bindHealthDeleteButtons(overviewList);
    } else {
      overviewCard.hidden = true;
      overviewList.innerHTML = '';
    }
  }
}

async function pollMediaHealth() {
  try {
    const res = await fetch('/api/library/health');
    if (!res.ok) return;
    const payload = await res.json();
    renderMediaHealth(payload.report, payload.progress);
    if (latest && payload.report) {
      latest.healthReport = payload.report;
    }
    if (payload.progress?.running) {
      if (!healthPollTimer) {
        healthPollTimer = setInterval(pollMediaHealth, 1200);
      }
    } else if (healthPollTimer) {
      clearInterval(healthPollTimer);
      healthPollTimer = null;
      if (latest) {
        renderLibrary(latest);
        renderTvLibrary(latest);
      }
    }
  } catch {
    /* ignore transient polling errors */
  }
}

async function runMediaHealthScan({ switchToStatus = false } = {}) {
  if (healthScanBusy) return;
  if (switchToStatus) setActivePanel('status');

  const selectEl = el('health-batch-limit');
  const rawChoice = selectEl ? selectEl.value : '100';
  const forceRecheck = rawChoice === 'force';
  const limit = forceRecheck ? 0 : Number(rawChoice);

  const statusEl = el('health-scan-status');
  if (statusEl) statusEl.textContent = 'Starting batched background health scan…';

  try {
    const response = await fetch('/api/library/health/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ limit: Number.isFinite(limit) ? limit : 100, forceRecheck }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Media health scan failed');
    renderMediaHealth(payload.report, payload.progress);
    if (payload.progress?.running && !healthPollTimer) {
      healthPollTimer = setInterval(pollMediaHealth, 1200);
    }
  } catch (error) {
    if (statusEl) statusEl.textContent = error instanceof Error ? error.message : String(error);
  }
}

function stopAdminPreviewVideo() {
  const video = el('admin-preview-video');
  if (!video) return;
  try {
    video.pause();
  } catch {
    /* ignore */
  }
  video.removeAttribute('src');
  video.load();
}

function closeAdminModal() {
  stopAdminPreviewVideo();
  const modal = el('admin-modal');
  const card = modal?.querySelector('.modal-card');
  card?.classList.remove('modal-card-wide');
  if (modal) modal.hidden = true;
}

function openAdminModal(title, bodyHtml, { wide = false } = {}) {
  const modal = el('admin-modal');
  if (!modal) return;
  const card = modal.querySelector('.modal-card');
  card?.classList.toggle('modal-card-wide', Boolean(wide));
  el('modal-title').textContent = title;
  el('modal-body').innerHTML = bodyHtml;
  modal.hidden = false;
}

function formatPreviewBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return null;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`;
  return `${Math.round(n / 1024)} KB`;
}

function renderMoviePreviewInfo(movie = {}, mediaInfo = null) {
  const status = statusLabel(movie);
  const facts = [
    movie.year || null,
    movie.genres || null,
    movie.runtime_minutes ? `${movie.runtime_minutes} min` : null,
    movie.rating != null ? `★ ${Number(movie.rating).toFixed(1)}` : null,
    formatPreviewBytes(movie.file_size) || null,
    movie.storageDrive || null,
    movie.isArchiveLocation ? 'Archive / other folder' : null,
  ].filter(Boolean);
  const techBits = mediaInfo
    ? [
        mediaInfo.resolution || null,
        mediaInfo.videoCodec || null,
        mediaInfo.hdr ? 'HDR' : null,
        mediaInfo.primaryAudio || null,
        mediaInfo.subtitleTrackCount > 0
          ? `${mediaInfo.subtitleTrackCount} subtitle${mediaInfo.subtitleTrackCount === 1 ? '' : 's'}`
          : null,
        formatPreviewBytes(mediaInfo.sizeBytes || mediaInfo.fileSize),
      ].filter(Boolean)
    : [];
  const poster = movie.posterUrl
    ? `<img class="admin-preview-poster" src="${escapeHtml(movie.posterUrl)}" alt="" />`
    : `<div class="admin-preview-poster admin-preview-poster-fallback">${escapeHtml(displayTitle(movie.title || '?')[0] || '?')}</div>`;
  const overview = movie.overview
    ? `<p class="admin-preview-overview">${escapeHtml(movie.overview)}</p>`
    : `<p class="admin-preview-overview muted">No overview saved yet.</p>`;
  const location = movie.locationPath || movie.file_path
    ? `<p class="muted admin-preview-path"><strong>File:</strong> <code>${escapeHtml(movie.locationPath || movie.file_path)}</code></p>`
    : '';

  return `
    <div class="admin-preview-meta">
      ${poster}
      <div class="admin-preview-meta-body">
        <div class="admin-preview-facts">
          ${facts.map((part) => `<span>${escapeHtml(String(part))}</span>`).join('')}
          ${badge(status.text, status.kind)}
        </div>
        ${overview}
        ${techBits.length ? `<p class="muted"><strong>Media:</strong> ${escapeHtml(techBits.join(' · '))}</p>` : `<p id="admin-preview-media-line" class="muted"><strong>Media:</strong> Checking file…</p>`}
        ${location}
      </div>
    </div>
  `;
}

function openMoviePreviewModal(id, title, { locationPath = '', movie = null } = {}) {
  const baseMovie = {
    id,
    title,
    locationPath,
    ...(movie || {}),
  };
  openAdminModal(
    `Preview — ${displayTitle(title)}`,
    `
      <p class="muted">Quick check whether this catalogue entry looks right. Use Delete if it belongs somewhere else or should be removed.</p>
      <div id="admin-preview-info">${renderMoviePreviewInfo(baseMovie)}</div>
      <div class="admin-preview-frame">
        <video id="admin-preview-video" controls playsinline autoplay preload="auto" src="/media/movie/${id}"></video>
      </div>
      <p id="admin-preview-status" class="muted" style="margin-top: 10px;"></p>
      <div class="queue-toolbar" style="margin-bottom: 0;">
        <button id="modal-preview-delete" type="button" class="btn-danger">Delete movie…</button>
        <button id="modal-preview-close" type="button" class="btn-secondary">Close</button>
      </div>
    `,
    { wide: true },
  );

  const video = el('admin-preview-video');
  const status = el('admin-preview-status');
  const tryAutoplay = () => {
    if (!video) return;
    const attempt = video.play();
    if (attempt && typeof attempt.catch === 'function') {
      attempt.catch(() => {
        // Some browsers block audible autoplay; retry muted so preview still starts.
        video.muted = true;
        void video.play().catch(() => {
          /* ignore — user can still press play */
        });
      });
    }
  };
  video?.addEventListener('error', () => {
    if (status) {
      status.textContent =
        'Could not play this file in the browser (codec/container). Try opening it on Fire TV, or delete it if the match/path is wrong.';
    }
  });
  video?.addEventListener('loadeddata', () => {
    if (status) status.textContent = '';
    tryAutoplay();
  });
  tryAutoplay();

  el('modal-preview-close')?.addEventListener('click', closeAdminModal);
  el('modal-preview-delete')?.addEventListener('click', () => {
    stopAdminPreviewVideo();
    openDeleteModal('movie', id, title, {
      locationPath: locationPath || baseMovie.locationPath || '',
    });
  });

  // Enrich with stream/tech details when available (non-blocking).
  void fetch(`/api/tv/movies/${id}`)
    .then(async (response) => {
      if (!response.ok) return null;
      return response.json();
    })
    .then((detail) => {
      const info = el('admin-preview-info');
      if (!info || !detail) {
        const mediaLine = el('admin-preview-media-line');
        if (mediaLine) mediaLine.textContent = 'Media: details unavailable';
        return;
      }
      info.innerHTML = renderMoviePreviewInfo(
        {
          ...baseMovie,
          ...detail,
          locationPath: detail.filePath || detail.locationPath || baseMovie.locationPath,
          posterUrl: detail.posterUrl || baseMovie.posterUrl,
        },
        detail.mediaInfo || null,
      );
    })
    .catch(() => {
      const mediaLine = el('admin-preview-media-line');
      if (mediaLine) mediaLine.textContent = 'Media: details unavailable';
    });
}

function openDeleteModal(kind, id, title, { defaultDeleteFiles = false, locationPath = '' } = {}) {
  const label = kind === 'series' ? 'TV series' : kind === 'episode' ? 'TV episode' : 'movie';
  const locationNote = locationPath
    ? `<p class="muted">Files live at:<br><code>${escapeHtml(locationPath)}</code></p>`
    : '';
  openAdminModal(
    `Delete ${label}`,
    `
      <p>Remove <strong>${escapeHtml(title)}</strong> from the PicSee catalogue?</p>
      ${locationNote}
      <p class="muted">Catalogue removal is remembered so auto-scan will not re-import leftover files. Tick the box below if you also want the files erased from disk.</p>
      <label class="checkbox-row">
        <input id="modal-delete-files" type="checkbox"${defaultDeleteFiles ? ' checked' : ''} />
        <span>Also permanently delete the video file(s) from disk${kind === 'series' ? ' (show folder + episodes)' : ''}</span>
      </label>
      <div class="queue-toolbar" style="margin-bottom: 0;">
        <button id="modal-confirm-delete" type="button" class="btn-danger">Delete ${label}</button>
        <button id="modal-cancel-delete" type="button" class="btn-secondary">Cancel</button>
        <span id="modal-status" class="muted"></span>
      </div>
    `,
  );
  el('modal-cancel-delete')?.addEventListener('click', closeAdminModal);
  el('modal-confirm-delete')?.addEventListener('click', async () => {
    const deleteFiles = Boolean(el('modal-delete-files')?.checked);
    const btn = el('modal-confirm-delete');
    const status = el('modal-status');
    btn.disabled = true;
    status.textContent = 'Deleting…';
    try {
      const endpoint =
        kind === 'series'
          ? `/api/series/${id}`
          : kind === 'episode'
            ? `/api/episodes/${id}`
            : `/api/movies/${id}`;
      const response = await fetch(`${endpoint}?deleteFiles=${deleteFiles ? 'true' : 'false'}`, {
        method: 'DELETE',
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'Delete failed');
      closeAdminModal();
      await refresh();
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : String(error);
      btn.disabled = false;
    }
  });
}

function openRematchModal(kind, id, currentTitle, currentYear) {
  const label = kind === 'series' ? 'TV series' : 'movie';
  openAdminModal(
    `Fix TMDB match — ${currentTitle}`,
    `
      <form id="modal-tmdb-form" class="inline-form" style="grid-template-columns: 1fr 110px auto;">
        <div class="form-field">
          <label for="modal-tmdb-q">Search TMDB ${label}</label>
          <input id="modal-tmdb-q" type="text" value="${escapeHtml(currentTitle)}" required />
        </div>
        <div class="form-field">
          <label for="modal-tmdb-year">Year</label>
          <input id="modal-tmdb-year" type="number" value="${escapeHtml(currentYear)}" placeholder="Any" />
        </div>
        <div class="form-field form-field-btn">
          <button type="submit">Search</button>
        </div>
      </form>
      <div id="modal-tmdb-status" class="muted form-hint" style="margin-top: 8px;"></div>
      <div id="modal-tmdb-results" class="list" style="margin-top: 8px;"></div>
    `,
  );

  const runSearch = async () => {
    const q = el('modal-tmdb-q')?.value?.trim() || '';
    const year = el('modal-tmdb-year')?.value?.trim() || '';
    const status = el('modal-tmdb-status');
    const resultsMount = el('modal-tmdb-results');
    if (!q) return;
    status.textContent = 'Searching TMDB…';
    resultsMount.innerHTML = '';
    try {
      const params = new URLSearchParams({ kind, q });
      if (year) params.set('year', year);
      const response = await fetch(`/api/tmdb/search?${params.toString()}`);
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'TMDB search failed');
      const items = payload.items || [];
      status.textContent = items.length ? `Found ${items.length} result(s)` : 'No TMDB matches found. Try adjusting the title or clearing the year.';
      resultsMount.innerHTML = items
        .map(
          (item) => `
          <div class="tmdb-result">
            ${
              item.posterUrl
                ? `<img src="${escapeHtml(item.posterUrl)}" alt="" loading="lazy" />`
                : `<div class="download-thumb download-thumb-fallback">?</div>`
            }
            <div>
              <strong>${escapeHtml(item.title)}${item.year ? ` (${escapeHtml(item.year)})` : ''}</strong>
              <div class="meta">TMDB #${escapeHtml(item.tmdbId)}</div>
              ${item.overview ? `<div class="meta">${escapeHtml(item.overview.slice(0, 140))}${item.overview.length > 140 ? '…' : ''}</div>` : ''}
            </div>
            <button type="button" class="btn-primary glass-btn glass-btn--primary apply-tmdb-btn" data-tmdb="${item.tmdbId}">Use Match</button>
          </div>`,
        )
        .join('');

      resultsMount.querySelectorAll('.apply-tmdb-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const tmdbId = Number(btn.dataset.tmdb);
          btn.disabled = true;
          status.textContent = 'Downloading artwork and updating metadata…';
          try {
            const endpoint = kind === 'series' ? `/api/series/${id}/rematch` : `/api/movies/${id}/rematch`;
            const res = await fetch(endpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ tmdbId }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Rematch failed');
            closeAdminModal();
            await refresh();
          } catch (error) {
            status.textContent = error instanceof Error ? error.message : String(error);
            btn.disabled = false;
          }
        });
      });
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : String(error);
    }
  };

  el('modal-tmdb-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    void runSearch();
  });
  void runSearch();
}

let envFormLoaded = false;
let envFormDirty = false;

function renderEnvSettings(envData) {
  const keys = envData?.keys;
  if (!keys) return;
  if (el('env-tmdb-status')) {
    el('env-tmdb-status').textContent = keys.TMDB_API_KEY?.configured
      ? `(set: ${keys.TMDB_API_KEY.preview})`
      : '(not set)';
  }
  if (el('env-os-key-status')) {
    el('env-os-key-status').textContent = keys.OPENSUBTITLES_API_KEY?.configured
      ? `(set: ${keys.OPENSUBTITLES_API_KEY.preview})`
      : '(not set)';
  }
  if (el('env-os-pass-status')) {
    el('env-os-pass-status').textContent = keys.OPENSUBTITLES_PASSWORD?.configured ? '(set)' : '';
  }
  if (el('env-github-token-status')) {
    el('env-github-token-status').textContent = keys.GITHUB_TOKEN?.configured
      ? `(set: ${keys.GITHUB_TOKEN.preview})`
      : '(not set)';
  }
  const userInput = el('env-os-user');
  if (userInput && (!envFormLoaded || !envFormDirty)) {
    userInput.value = keys.OPENSUBTITLES_USERNAME?.value || '';
    envFormLoaded = true;
  }
}

const WEATHER_HOME_CITY_KEY = 'picsee.weatherHomeCity';
/** @type {{ name: string, lat: number, lon: number, country?: string, admin1?: string } | null} */
let weatherHomeCityDraft = null;
let weatherHomeSearchTimer = 0;
let weatherRegionsLoaded = false;
let weatherRegionsDirty = false;
let weatherRegionsSaving = false;
let weatherRegionsSaveVersion = 0;

function readWeatherHomeCityLocal() {
  try {
    const raw = localStorage.getItem(WEATHER_HOME_CITY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const name = String(parsed?.name || '').trim();
    const lat = Number(parsed?.lat);
    const lon = Number(parsed?.lon);
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    return {
      name,
      lat,
      lon,
      country: parsed.country ? String(parsed.country) : undefined,
      admin1: parsed.admin1 ? String(parsed.admin1) : undefined,
    };
  } catch {
    return null;
  }
}

function writeWeatherHomeCityLocal(city) {
  try {
    if (!city) localStorage.removeItem(WEATHER_HOME_CITY_KEY);
    else localStorage.setItem(WEATHER_HOME_CITY_KEY, JSON.stringify(city));
  } catch {
    /* ignore quota / private mode */
  }
}

function formatWeatherHomeCityLabel(city) {
  if (!city?.name) return '';
  const bits = [city.name, city.admin1, city.country].filter(Boolean);
  return bits.join(', ');
}

function renderWeatherHomeCityCurrent() {
  const current = el('weather-home-city-current');
  if (!current) return;
  if (weatherHomeCityDraft?.name) {
    current.textContent = `Using: ${formatWeatherHomeCityLabel(weatherHomeCityDraft)} (${weatherHomeCityDraft.lat.toFixed(2)}, ${weatherHomeCityDraft.lon.toFixed(2)})`;
  } else {
    current.textContent =
      'No Home City set — Local Area will use browser location or IP lookup on the TV.';
  }
}

function renderWeatherHomeCityResults(results) {
  const host = el('weather-home-city-results');
  if (!host) return;
  if (!results?.length) {
    host.innerHTML = '';
    return;
  }
  host.innerHTML = results
    .map((row, index) => {
      const label = [row.name, row.admin1, row.country].filter(Boolean).join(', ');
      return `<button type="button" class="btn-secondary weather-home-result" data-home-index="${index}" style="margin: 0 0 6px; width: 100%; text-align: left;">${escapeHtml(label)}</button>`;
    })
    .join('');
  host.querySelectorAll('.weather-home-result').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-home-index'));
      const row = results[idx];
      if (!row) return;
      weatherHomeCityDraft = {
        name: String(row.name || '').trim(),
        lat: Number(row.latitude),
        lon: Number(row.longitude),
        country: row.country_code
          ? String(row.country_code).toUpperCase()
          : row.country
            ? String(row.country)
            : undefined,
        admin1: row.admin1 ? String(row.admin1) : undefined,
      };
      weatherRegionsDirty = true;
      writeWeatherHomeCityLocal(weatherHomeCityDraft);
      const input = el('weather-home-city-input');
      if (input) input.value = formatWeatherHomeCityLabel(weatherHomeCityDraft);
      host.innerHTML = '';
      renderWeatherHomeCityCurrent();
    });
  });
}

async function searchWeatherHomeCities(query) {
  const q = String(query || '').trim();
  if (q.length < 2) {
    renderWeatherHomeCityResults([]);
    return;
  }
  try {
    const response = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=5&language=en&format=json`,
    );
    if (!response.ok) throw new Error(`Geocode failed (${response.status})`);
    const data = await response.json();
    renderWeatherHomeCityResults(Array.isArray(data.results) ? data.results : []);
  } catch {
    const host = el('weather-home-city-results');
    if (host) host.innerHTML = '<p class="muted">City search unavailable right now.</p>';
  }
}

function bindWeatherHomeCityControls() {
  const input = el('weather-home-city-input');
  const clearBtn = el('weather-home-city-clear');
  if (input && !input.dataset.bound) {
    input.dataset.bound = '1';
    input.addEventListener('input', () => {
      window.clearTimeout(weatherHomeSearchTimer);
      weatherHomeSearchTimer = window.setTimeout(() => {
        void searchWeatherHomeCities(input.value);
      }, 280);
    });
  }
  if (clearBtn && !clearBtn.dataset.bound) {
    clearBtn.dataset.bound = '1';
    clearBtn.addEventListener('click', () => {
      weatherHomeCityDraft = null;
      weatherRegionsDirty = true;
      writeWeatherHomeCityLocal(null);
      if (input) input.value = '';
      renderWeatherHomeCityResults([]);
      renderWeatherHomeCityCurrent();
    });
  }
}

function renderWeatherRegionsSettings(weatherRegions, { force = false } = {}) {
  const host = el('weather-regions-list');
  if (!host || !weatherRegions) return;
  bindWeatherHomeCityControls();
  if (!host.dataset.bound) {
    host.dataset.bound = '1';
    host.addEventListener('change', (event) => {
      if (event.target?.classList?.contains('weather-region-cb')) {
        weatherRegionsDirty = true;
      }
    });
  }
  if (!force && weatherRegionsLoaded && (weatherRegionsDirty || weatherRegionsSaving)) {
    return;
  }
  const available = Array.isArray(weatherRegions.available) ? weatherRegions.available : [];
  const enabled = new Set(
    Array.isArray(weatherRegions.enabledIds) ? weatherRegions.enabledIds.map(String) : [],
  );
  const serverHome = weatherRegions.homeCity;
  const localHome = readWeatherHomeCityLocal();
  weatherHomeCityDraft =
    serverHome && Number.isFinite(Number(serverHome.lat)) && Number.isFinite(Number(serverHome.lon))
      ? {
          name: String(serverHome.name || '').trim(),
          lat: Number(serverHome.lat),
          lon: Number(serverHome.lon),
          country: serverHome.country ? String(serverHome.country) : undefined,
          admin1: serverHome.admin1 ? String(serverHome.admin1) : undefined,
        }
      : localHome;
  if (weatherHomeCityDraft) writeWeatherHomeCityLocal(weatherHomeCityDraft);
  const input = el('weather-home-city-input');
  if (input && document.activeElement !== input) {
    input.value = weatherHomeCityDraft ? formatWeatherHomeCityLabel(weatherHomeCityDraft) : '';
  }
  renderWeatherHomeCityCurrent();
  if (!available.length) {
    host.innerHTML = '<p class="muted">No weather regions available.</p>';
    return;
  }
  host.innerHTML = available
    .map(
      (region) => `
      <label class="checkbox-row">
        <input type="checkbox" class="weather-region-cb" value="${escapeHtml(region.id)}" ${
          enabled.has(region.id) ? 'checked' : ''
        } />
        <span>${escapeHtml(region.label)}${region.dynamic ? ' <span class="muted">(dynamic)</span>' : ''}</span>
      </label>`,
    )
    .join('');
  weatherRegionsLoaded = true;
}

let selectedProfileColor = '#2563eb';
let lastUpdateCheck = null;
let latestProfilesMeta = { items: [], palette: [], presetAvatars: [] };

function profileAvatarInner(profile) {
  const initial = String(profile.name || '?').trim().charAt(0).toUpperCase() || '?';
  if (profile.avatarUrl) {
    return `<img src="${escapeHtml(profile.avatarUrl)}" alt="${escapeHtml(profile.name)}" class="${profile.isPhotoAvatar ? 'is-photo' : ''}" />`;
  }
  return escapeHtml(initial);
}

/** Resize & center-crop any uploaded photo to a crisp 320x320 square JPEG data URL. */
function resizeImageFileToSquareDataUrl(file, size = 320) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read selected file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Selected file is not a valid image.'));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        resolve(canvas.toDataURL('image/jpeg', 0.88));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function openProfileAvatarModal(profile) {
  const palette = latestProfilesMeta.palette.length
    ? latestProfilesMeta.palette
    : ['#e50914', '#2563eb', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#06b6d4', '#f97316'];
  const presets = latestProfilesMeta.presetAvatars || [];
  let chosenColor = profile.color || palette[0];
  let chosenAvatar = profile.avatar || '';
  const initial = String(profile.name || '?').trim().charAt(0).toUpperCase() || '?';

  const presetTiles = [
    `
      <button type="button" class="avatar-option ${!chosenAvatar ? 'is-selected' : ''}" data-avatar-val="">
        <span class="avatar-option-box" style="background:${escapeHtml(chosenColor)}">${escapeHtml(initial)}</span>
        <span>Initial</span>
      </button>
    `,
    ...presets.map(
      (a) => `
      <button type="button" class="avatar-option ${chosenAvatar === a.id ? 'is-selected' : ''}" data-avatar-val="${escapeHtml(a.id)}">
        <span class="avatar-option-box" style="background:${escapeHtml(chosenColor)}">
          <img src="${escapeHtml(a.url)}" alt="${escapeHtml(a.label)}" />
        </span>
        <span>${escapeHtml(a.label)}</span>
      </button>
    `,
    ),
  ].join('');

  openAdminModal(
    `Avatar & Photo — ${profile.name}`,
    `
      <div class="avatar-upload-box">
        <div id="modal-avatar-preview" class="avatar-preview-lg" style="background:${escapeHtml(chosenColor)}">
          ${profileAvatarInner(profile)}
        </div>
        <div style="flex:1; min-width: 180px;">
          <strong>Upload custom photo</strong>
          <div class="meta" style="margin-bottom:8px;">JPG, PNG, or WebP — automatically cropped to a crisp square for Fire TV.</div>
          <input id="modal-photo-file" type="file" accept="image/*" />
        </div>
      </div>

      <div class="form-row" style="margin-bottom: 10px;">
        <label>Tile background color</label>
        <div id="modal-color-swatches" class="swatch-row">
          ${palette
            .map(
              (hex) =>
                `<button type="button" class="color-swatch ${hex.toLowerCase() === chosenColor.toLowerCase() ? 'is-selected' : ''}" data-color="${escapeHtml(hex)}" style="background:${escapeHtml(hex)}"></button>`,
            )
            .join('')}
        </div>
      </div>

      <label>Or choose a built-in avatar</label>
      <div id="modal-avatar-grid" class="avatar-picker-grid">${presetTiles}</div>

      <div class="queue-toolbar" style="margin-bottom: 0;">
        <button id="modal-avatar-save" type="button" class="btn-primary glass-btn glass-btn--primary">Save Avatar</button>
        <button id="modal-avatar-cancel" type="button" class="btn-secondary">Cancel</button>
        <span id="modal-avatar-status" class="muted"></span>
      </div>
    `,
  );

  const preview = el('modal-avatar-preview');
  const status = el('modal-avatar-status');

  const refreshPreview = () => {
    if (!preview) return;
    preview.style.background = chosenColor;
    el('modal-avatar-grid')?.querySelectorAll('.avatar-option-box').forEach((box) => {
      box.style.background = chosenColor;
    });
    if (!chosenAvatar) {
      preview.innerHTML = escapeHtml(initial);
    } else if (chosenAvatar.startsWith('preset:')) {
      const found = presets.find((p) => p.id === chosenAvatar);
      preview.innerHTML = found
        ? `<img src="${escapeHtml(found.url)}" alt="${escapeHtml(found.label)}" />`
        : escapeHtml(initial);
    }
  };

  el('modal-color-swatches')?.querySelectorAll('.color-swatch').forEach((btn) => {
    btn.addEventListener('click', () => {
      chosenColor = btn.dataset.color || palette[0];
      el('modal-color-swatches')?.querySelectorAll('.color-swatch').forEach((b) => {
        b.classList.toggle('is-selected', b === btn);
      });
      refreshPreview();
    });
  });

  el('modal-avatar-grid')?.querySelectorAll('.avatar-option').forEach((btn) => {
    btn.addEventListener('click', () => {
      chosenAvatar = btn.dataset.avatarVal || '';
      el('modal-avatar-grid')?.querySelectorAll('.avatar-option').forEach((b) => {
        b.classList.toggle('is-selected', b === btn);
      });
      refreshPreview();
    });
  });

  el('modal-photo-file')?.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (status) status.textContent = 'Processing & uploading photo…';
    try {
      const dataUrl = await resizeImageFileToSquareDataUrl(file, 320);
      const res = await fetch(`/api/profiles/${profile.id}/avatar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataUrl }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Photo upload failed');
      closeAdminModal();
      if (el('profile-status')) el('profile-status').textContent = `Uploaded photo for "${profile.name}".`;
      await refresh();
    } catch (error) {
      if (status) status.textContent = error instanceof Error ? error.message : String(error);
    }
  });

  el('modal-avatar-cancel')?.addEventListener('click', closeAdminModal);

  el('modal-avatar-save')?.addEventListener('click', async () => {
    const saveBtn = el('modal-avatar-save');
    if (saveBtn) saveBtn.disabled = true;
    if (status) status.textContent = 'Saving…';
    try {
      const payload = { color: chosenColor };
      if (!chosenAvatar.startsWith('file:')) {
        payload.avatar = chosenAvatar || null;
      }
      const res = await fetch(`/api/profiles/${profile.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update avatar');
      closeAdminModal();
      if (el('profile-status')) el('profile-status').textContent = `Updated avatar for "${profile.name}".`;
      await refresh();
    } catch (error) {
      if (status) status.textContent = error instanceof Error ? error.message : String(error);
      if (saveBtn) saveBtn.disabled = false;
    }
  });
}

function renderProfilesAdmin(profilesData) {
  if (!profilesData) return;
  const listMount = el('profiles-list');
  const swatchMount = el('profile-color-swatches');
  if (!listMount) return;

  const items = profilesData?.items || [];
  const palette = profilesData?.palette || [
    '#e50914',
    '#2563eb',
    '#10b981',
    '#f59e0b',
    '#8b5cf6',
    '#ec4899',
    '#06b6d4',
    '#f97316',
  ];
  latestProfilesMeta = {
    items,
    palette,
    presetAvatars: profilesData?.presetAvatars || [],
  };

  if (swatchMount && !swatchMount.dataset.ready) {
    swatchMount.dataset.ready = '1';
    selectedProfileColor = palette[items.length % palette.length] || palette[0];
    swatchMount.innerHTML = palette
      .map(
        (hex) =>
          `<button type="button" class="color-swatch ${hex === selectedProfileColor ? 'is-selected' : ''}" data-color="${escapeHtml(hex)}" style="background:${escapeHtml(hex)}" title="${escapeHtml(hex)}"></button>`,
      )
      .join('');
    swatchMount.querySelectorAll('.color-swatch').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedProfileColor = btn.dataset.color || palette[0];
        swatchMount.querySelectorAll('.color-swatch').forEach((b) => {
          b.classList.toggle('is-selected', b === btn);
        });
      });
    });
  }

  if (!items.length) {
    listMount.innerHTML = '<div class="empty">No profiles yet.</div>';
    return;
  }

  listMount.innerHTML = items
    .map((p) => {
      const stats = [
        `${p.watchedCount ?? 0} watched`,
        `${p.inProgressCount ?? 0} in progress`,
      ].join(' · ');
      return `
        <div class="row profile-admin-row">
          <div class="profile-chip" style="background:${escapeHtml(p.color || '#e50914')}">${profileAvatarInner(p)}</div>
          <div>
            <strong>${escapeHtml(p.name)}</strong>
            <div class="meta">${escapeHtml(stats)}</div>
          </div>
          <div class="queue-actions" style="margin-top:0;">
            <button type="button" class="btn-tiny profile-avatar-btn" data-id="${p.id}">Avatar / Photo</button>
            <button type="button" class="btn-tiny profile-rename-btn" data-id="${p.id}" data-name="${escapeHtml(p.name)}">Rename</button>
            ${
              items.length > 1
                ? `<button type="button" class="btn-tiny btn-tiny-danger profile-delete-btn" data-id="${p.id}" data-name="${escapeHtml(p.name)}">Delete</button>`
                : ''
            }
          </div>
        </div>
      `;
    })
    .join('');

  listMount.querySelectorAll('.profile-avatar-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.id);
      const found = items.find((p) => p.id === id);
      if (found) openProfileAvatarModal(found);
    });
  });

  listMount.querySelectorAll('.profile-rename-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.id);
      const currentName = btn.dataset.name || '';
      const nextName = window.prompt('Rename profile:', currentName);
      if (!nextName || nextName.trim() === currentName) return;
      const status = el('profile-status');
      try {
        const res = await fetch(`/api/profiles/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: nextName.trim() }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not rename profile');
        if (status) status.textContent = `Renamed to "${data.profile.name}".`;
        await refresh();
      } catch (error) {
        if (status) status.textContent = error instanceof Error ? error.message : String(error);
      }
    });
  });

  listMount.querySelectorAll('.profile-delete-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.id);
      const name = btn.dataset.name || 'this profile';
      if (!window.confirm(`Delete profile "${name}" and its watch history? (Media files are NOT touched.)`)) {
        return;
      }
      const status = el('profile-status');
      try {
        const res = await fetch(`/api/profiles/${id}`, { method: 'DELETE' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not delete profile');
        if (status) status.textContent = `Deleted profile "${name}".`;
        await refresh();
      } catch (error) {
        if (status) status.textContent = error instanceof Error ? error.message : String(error);
      }
    });
  });
}

function renderUpdateInfo(info) {
  const mount = el('update-info');
  const pill = el('sidebar-update-pill');
  const applyBtn = el('apply-update-btn');
  if (!mount) return;
  if (!info) {
    mount.innerHTML = '<div class="empty">Click "Check for Updates" to compare with GitHub.</div>';
    return;
  }

  lastUpdateCheck = info;
  if (pill) {
    pill.hidden = !info.updateAvailable;
    if (info.updateAvailable && info.latestShortSha) {
      pill.textContent = `Update available (${info.latestShortSha})`;
    }
  }
  if (applyBtn) {
    applyBtn.textContent = info.updateAvailable
      ? `Update Now → ${info.latestShortSha || 'latest'}`
      : 'Re-pull Latest from GitHub';
  }

  const modeText = info.hasGit ? 'Git repository (git pull)' : 'Standalone PROD install (GitHub ZIP)';
  const rows = [
    `
      <div class="row">
        <div>
          <strong>Installed version</strong>
          <div class="meta">${escapeHtml(info.currentMessage || modeText)}</div>
        </div>
        ${badge(info.currentShortSha || 'unknown')}
      </div>
    `,
    info.error
      ? `
      <div class="row">
        <div>
          <strong>GitHub status</strong>
          <div class="meta">${escapeHtml(info.error)}</div>
        </div>
        ${badge('Offline / Error', 'warn')}
      </div>
    `
      : `
      <div class="row">
        <div>
          <strong>Latest on GitHub (${escapeHtml(info.repo)} · ${escapeHtml(info.branch)})</strong>
          <div class="meta">${escapeHtml(info.latestMessage || 'Ready')}</div>
        </div>
        ${badge(
          info.updateAvailable
            ? `New: ${info.latestShortSha}`
            : info.localAhead
              ? `Local ahead (${info.currentShortSha})`
              : `Up to date (${info.latestShortSha})`,
          info.updateAvailable ? 'warn' : 'ok',
        )}
      </div>
    `,
  ];
  mount.innerHTML = rows.join('');
}

async function checkForUpdates(silent = false) {
  const status = el('update-status');
  const btn = el('check-update-btn');
  if (btn && !silent) btn.disabled = true;
  if (status && !silent) status.textContent = 'Checking GitHub…';
  try {
    const res = await fetch('/api/system/update/check');
    const data = await res.json();
    renderUpdateInfo(data);
    if (status && !silent) {
      if (data.error) status.textContent = data.error;
      else if (data.updateAvailable) status.textContent = `Update available: ${data.latestShortSha} — ${data.latestMessage || ''}`;
      else if (data.localAhead) status.textContent = 'Local is ahead of GitHub — push when ready. No update needed.';
      else status.textContent = 'Already up to date!';
    }
  } catch (error) {
    if (status && !silent) status.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    if (btn && !silent) btn.disabled = false;
  }
}

async function applyGitHubUpdateNow() {
  const status = el('update-status');
  const checkBtn = el('check-update-btn');
  const applyBtn = el('apply-update-btn');
  if (!window.confirm('Download the latest PicSee update from GitHub and restart the server now?')) {
    return;
  }
  if (checkBtn) checkBtn.disabled = true;
  if (applyBtn) applyBtn.disabled = true;
  if (status) status.textContent = 'Downloading update from GitHub…';

  try {
    const res = await fetch('/api/system/update/apply', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Update failed');

    if (status) {
      const ver = data.version ? `v${String(data.version).replace(/^v/i, '')}` : data.shortSha;
      status.textContent = `Updated to ${ver} (${data.shortSha}, ${data.method})! Restarting PicSee…`;
    }

    // Wait briefly for shutdown then poll /api/health until the restarted server comes back.
    await new Promise((r) => setTimeout(r, 1800));
    const started = Date.now();
    while (Date.now() - started < 45_000) {
      try {
        const health = await fetch('/api/health', { cache: 'no-store' });
        if (health.ok) {
          if (status) {
            const ver = data.version ? `v${String(data.version).replace(/^v/i, '')}` : data.shortSha;
            status.textContent = `PicSee restarted on ${ver}! Reloading…`;
          }
          window.location.reload();
          return;
        }
      } catch {
        /* still restarting */
      }
      await new Promise((r) => setTimeout(r, 1200));
    }
    if (status) {
      status.textContent = 'Update applied, but automatic reload timed out. Please refresh or restart PicSee.';
    }
  } catch (error) {
    if (status) status.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    if (checkBtn) checkBtn.disabled = false;
    if (applyBtn) applyBtn.disabled = false;
  }
}

function renderAll(data) {
  latest = data;
  const versionEl = el('app-version');
  if (versionEl) {
    const ver = String(data.version || '').trim();
    versionEl.textContent = ver ? `v${ver.replace(/^v/i, '')}` : 'v?—';
  }
  el('env-label').textContent = `${data.environment} · ${data.appName}`;
  renderOverview(data);
  renderLibrary(data);
  renderTvLibrary(data);
  renderQueue(data);
  renderLibraryScanProgress(data.libraryScan);
  if (data.libraryScan?.running) {
    libraryScanWasRunning = true;
    ensureLibraryScanPolling();
  }
  renderDownloads(data);
  renderFireTv(data.firetv);
  renderProfilesAdmin(data.profiles);
  renderSettings(data);
  renderEnvSettings(data.envSettings);
  renderWeatherRegionsSettings(data.weatherRegions);
  renderScreensaverSettings(data.screensaver);
  renderSportsTickerSettings(data.sportsTicker);
  renderStatus(data);
}

function renderScreensaverSettings(screensaver) {
  const host = el('screensaver-mode-list');
  if (!host || !screensaver) return;
  const available = Array.isArray(screensaver.available) ? screensaver.available : [];
  const mode = String(screensaver.mode || 'auto');
  if (!available.length) {
    host.innerHTML = '<p class="muted">Screensaver modes unavailable.</p>';
    return;
  }
  const shortLabel = {
    auto: 'Auto',
    cinema: 'Cinema Drift',
    marquee: 'Lobby Marquee',
    lobbycard: 'Vintage Lobby Card',
    ambient: 'Ambient Black',
    off: 'Off',
  };
  host.innerHTML = available
    .map((option) => {
      const label = shortLabel[option.id] || option.label;
      return `
      <label class="screensaver-mode-option" title="${escapeHtml(option.label)}">
        <input type="radio" class="screensaver-mode-radio" name="screensaver-mode" value="${escapeHtml(option.id)}" ${
          option.id === mode ? 'checked' : ''
        } />
        <span>${escapeHtml(label)}</span>
      </label>`;
    })
    .join('');
}

function sportsTickerFeedHint(sport, available = []) {
  const option = available.find((row) => row.id === sport);
  if (option?.hint) return option.hint;
  switch (String(sport || 'f1')) {
    case 'f1':
      return 'Formula 1 includes a built-in session calendar (NextRaceF1) for FP / quali / sprint / race times. Prefer your own schedule? Choose Custom iCal and paste a public .ics URL.';
    case 'ical':
      return 'Paste any public .ics calendar URL below — team schedules, race calendars, or your own export. PicSee will show upcoming events from that feed.';
    case 'espn-custom':
      return 'Any league ESPN covers. Enter its path, e.g. basketball/wnba or soccer/ita.1.';
    case 'none':
      return 'Sports pill stays hidden on Home.';
    default:
      return 'Live fixtures, scores, team badges and standings. Prefer your own schedule? Choose Custom iCal.';
  }
}

function syncSportsTickerFeedVisibility() {
  const sport = el('sports-ticker-sport')?.value || 'f1';
  const icalRow = el('sports-ticker-ical-row');
  const espnRow = el('sports-ticker-espn-row');
  const hint = el('sports-ticker-feed-hint');
  const favorite = el('sports-ticker-favorite');
  const available = Array.isArray(settingsCache.sportsTicker?.available)
    ? settingsCache.sportsTicker.available
    : [];
  if (hint) hint.textContent = sportsTickerFeedHint(sport, available);
  if (favorite) {
    const option = available.find((row) => row.id === sport);
    if (option?.favoriteHint) favorite.placeholder = option.favoriteHint;
  }
  if (icalRow) {
    const show = sport === 'ical';
    icalRow.hidden = !show;
    if (show) icalRow.removeAttribute('hidden');
    else icalRow.setAttribute('hidden', '');
  }
  if (espnRow) {
    const show = sport === 'espn-custom';
    espnRow.hidden = !show;
    if (show) espnRow.removeAttribute('hidden');
    else espnRow.setAttribute('hidden', '');
  }
}

function syncSportsTickerFavoriteForSport(sport) {
  const favorite = el('sports-ticker-favorite');
  if (!favorite) return;
  const favorites = settingsCache.sportsTicker?.settings?.favorites || {};
  favorite.value = favorites?.[sport] || '';
}

function renderSportsTickerSettings(sportsTicker) {
  if (!sportsTicker?.settings) return;
  const settings = sportsTicker.settings;
  const enabled = el('sports-ticker-enabled');
  const sport = el('sports-ticker-sport');
  const favorite = el('sports-ticker-favorite');
  const spoilers = el('sports-ticker-spoilers');
  const icalUrl = el('sports-ticker-ical-url');
  const customLeague = el('sports-ticker-custom-league');
  const customLabel = el('sports-ticker-custom-label');
  if (enabled) enabled.checked = settings.enabled !== false;
  if (sport) {
    const available = Array.isArray(sportsTicker.available) ? sportsTicker.available : [];
    if (available.length) {
      sport.innerHTML =
        available
          .map(
            (option) =>
              `<option value="${escapeHtml(option.id)}">${escapeHtml(option.label)}</option>`,
          )
          .join('') + '<option value="none">None</option>';
    }
    sport.value = settings.sport || 'f1';
  }
  if (favorite) favorite.value = settings.favorite || '';
  if (spoilers) spoilers.checked = Boolean(settings.spoilerProtection);
  if (icalUrl) icalUrl.value = settings.icalUrl || '';
  if (customLeague) customLeague.value = settings.customLeague || '';
  if (customLabel) customLabel.value = settings.customLabel || '';
  syncSportsTickerFeedVisibility();
}

let refreshInFlight = null;
let settingsCache = {
  pathsConfig: null,
  firetv: null,
  envSettings: null,
  profiles: null,
  weatherRegions: null,
  screensaver: null,
  sportsTicker: null,
};

/**
 * full=true (startup / manual Refresh): load settings + live data.
 * full=false (background poll): only overview + downloads — keeps Admin snappy.
 */
async function refresh(options = {}) {
  const full = options.full !== false;
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    const weatherVerAtStart = weatherRegionsSaveVersion;
    const requests = [
      fetch('/api/overview'),
      fetch('/api/tv/downloads'),
    ];
    if (full) {
      requests.push(
        fetch('/api/paths'),
        fetch('/api/firetv'),
        fetch('/api/settings/env'),
        fetch('/api/profiles'),
        fetch('/api/library/health'),
        fetch('/api/settings/weather-regions', { cache: 'no-store' }),
        fetch('/api/settings/screensaver', { cache: 'no-store' }),
        fetch('/api/settings/sports-ticker', { cache: 'no-store' }),
      );
    } else if (healthPollTimer || latestHealthReport) {
      // Cheap progress peek only while a health scan is relevant.
      requests.push(fetch('/api/library/health'));
    }

    const responses = await Promise.all(requests);
    const overviewResponse = responses[0];
    const downloadsResponse = responses[1];
    if (!overviewResponse.ok) {
      throw new Error(`Overview request failed (${overviewResponse.status})`);
    }
    const data = await overviewResponse.json();
    let activeDownloads = [];
    if (downloadsResponse.ok) {
      const downloads = await downloadsResponse.json();
      activeDownloads = downloads.items || [];
    }

    if (full) {
      const [
        ,
        ,
        pathsResponse,
        firetvResponse,
        envResponse,
        profilesResponse,
        healthResponse,
        weatherRegionsResponse,
        screensaverResponse,
        sportsTickerResponse,
      ] = responses;
      if (pathsResponse?.ok) settingsCache.pathsConfig = await pathsResponse.json();
      if (firetvResponse?.ok) settingsCache.firetv = await firetvResponse.json();
      if (envResponse?.ok) settingsCache.envSettings = await envResponse.json();
      if (profilesResponse?.ok) settingsCache.profiles = await profilesResponse.json();
      if (weatherRegionsResponse?.ok && weatherRegionsSaveVersion === weatherVerAtStart) {
        settingsCache.weatherRegions = await weatherRegionsResponse.json();
      }
      if (screensaverResponse?.ok) settingsCache.screensaver = await screensaverResponse.json();
      if (sportsTickerResponse?.ok) settingsCache.sportsTicker = await sportsTickerResponse.json();
      const healthPayload = healthResponse?.ok ? await healthResponse.json() : null;
      const healthReport = healthPayload?.report ?? latestHealthReport;
      const healthProgress = healthPayload?.progress ?? null;
      if (healthReport) latestHealthReport = healthReport;
      renderAll({
        ...data,
        activeDownloads,
        pathsConfig: settingsCache.pathsConfig,
        firetv: settingsCache.firetv,
        envSettings: settingsCache.envSettings,
        profiles: settingsCache.profiles,
        weatherRegions: settingsCache.weatherRegions,
        screensaver: settingsCache.screensaver,
        sportsTicker: settingsCache.sportsTicker,
        healthReport,
      });
      if (healthProgress) {
        renderHealthProgress(healthProgress);
        if (healthProgress.running && !healthPollTimer) {
          healthPollTimer = setInterval(pollMediaHealth, 1200);
        }
      }
    } else {
      let healthProgress = null;
      if (responses[2]?.ok) {
        const healthPayload = await responses[2].json();
        if (healthPayload?.report) latestHealthReport = healthPayload.report;
        healthProgress = healthPayload?.progress ?? null;
        if (healthProgress) renderHealthProgress(healthProgress);
      }
      // Do not re-push cached settings on light polls — re-rendering would
      // reset in-progress Settings form controls (radios, dirty weather picks).
      renderAll({
        ...data,
        activeDownloads,
        pathsConfig: null,
        firetv: null,
        envSettings: null,
        profiles: null,
        weatherRegions: null,
        screensaver: null,
        sportsTicker: null,
        healthReport: latestHealthReport,
      });
      if (healthProgress?.running && !healthPollTimer) {
        healthPollTimer = setInterval(pollMediaHealth, 1200);
      }
    }
  })();

  try {
    await refreshInFlight;
  } finally {
    refreshInFlight = null;
  }
}

document.querySelectorAll('.nav-item').forEach((button) => {
  button.addEventListener('click', () => setActivePanel(button.dataset.panel));
});

el('refresh-lifecycle-log-btn')?.addEventListener('click', () => {
  void loadLifecycleLog();
});

el('refresh-btn').addEventListener('click', () => {
  void fetch('/api/downloads/refresh', { method: 'POST' }).catch(() => {});
  refresh({ full: true }).catch((error) => {
    alert(error.message);
  });
});

el('scan-library-btn')?.addEventListener('click', () => {
  void scanLibraryFolders();
});

el('scan-library-stop-btn')?.addEventListener('click', async () => {
  const stopBtn = el('scan-library-stop-btn');
  if (stopBtn) stopBtn.disabled = true;
  try {
    const res = await fetch('/api/library/scan/stop', { method: 'POST' });
    if (res.ok) renderLibraryScanProgress(await res.json());
  } finally {
    if (stopBtn) stopBtn.disabled = false;
  }
});

el('scan-health-btn')?.addEventListener('click', () => {
  void runMediaHealthScan();
});

el('stop-health-btn')?.addEventListener('click', async () => {
  const stopBtn = el('stop-health-btn');
  if (stopBtn) stopBtn.disabled = true;
  try {
    await fetch('/api/library/health/stop', { method: 'POST' });
    await pollMediaHealth();
  } finally {
    if (stopBtn) stopBtn.disabled = false;
  }
});

el('movie-health-btn')?.addEventListener('click', () => {
  void runMediaHealthScan({ switchToStatus: true });
});

el('series-health-btn')?.addEventListener('click', () => {
  void runMediaHealthScan({ switchToStatus: true });
});

let syncDatesPollTimer = null;

function renderSyncDatesStatus(s) {
  const btn = el('sync-dates-btn');
  const status = el('sync-dates-status');
  if (!s) return;
  if (s.running) {
    if (btn) btn.disabled = true;
    const pct = s.total > 0 ? Math.round((s.processed / s.total) * 100) : 0;
    if (status) {
      status.textContent = `Batch ${s.batchIndex}/${s.totalBatches} · ${s.processed.toLocaleString()}/${s.total.toLocaleString()} (${pct}%)…`;
    }
  } else {
    if (btn) btn.disabled = false;
    if (status && s.lastError) {
      status.textContent = s.lastError;
    } else if (status && s.lastResult) {
      const r = s.lastResult;
      const secs = ((r.durationMs || 0) / 1000).toFixed(1);
      status.textContent = `Synced ${r.updatedMovies} movie(s) and ${r.updatedEpisodes} episode(s) in ${secs}s — ${r.freshWithinWindow} added within last ${r.windowDays} days.`;
    }
  }
}

async function pollSyncDatesStatus() {
  try {
    const res = await fetch('/api/library/sync-dates/status');
    if (!res.ok) return;
    const s = await res.json();
    renderSyncDatesStatus(s);
    if (s.running) {
      if (!syncDatesPollTimer) {
        syncDatesPollTimer = setInterval(pollSyncDatesStatus, 900);
      }
    } else if (syncDatesPollTimer) {
      clearInterval(syncDatesPollTimer);
      syncDatesPollTimer = null;
      await refresh();
    }
  } catch {
    /* ignore transient polling errors */
  }
}

el('sync-dates-btn')?.addEventListener('click', async () => {
  const btn = el('sync-dates-btn');
  const status = el('sync-dates-status');
  if (btn) btn.disabled = true;
  if (status) status.textContent = 'Starting batched file timestamp sync…';
  try {
    const response = await fetch('/api/library/sync-dates', { method: 'POST' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Timestamp sync failed');
    renderSyncDatesStatus(payload.status);
    if (payload.status?.running && !syncDatesPollTimer) {
      syncDatesPollTimer = setInterval(pollSyncDatesStatus, 900);
    } else {
      await pollSyncDatesStatus();
    }
  } catch (error) {
    if (status) status.textContent = error instanceof Error ? error.message : String(error);
    if (btn) btn.disabled = false;
  }
});

void pollSyncDatesStatus();

let collectionsPollTimer = null;

function renderCollectionsStatus(s) {
  const btn = el('sync-collections-btn');
  const status = el('sync-collections-status');
  if (!s) return;
  if (s.running) {
    if (btn) btn.disabled = true;
    const pct = s.total > 0 ? Math.round((s.processed / s.total) * 100) : 0;
    if (status) {
      status.textContent = `Syncing collections… ${s.processed}/${s.total} (${pct}%) · ${s.matchedCollections} grouped`;
    }
  } else {
    if (btn) btn.disabled = false;
    if (status) {
      const parts = [
        `${s.collectionsInLibrary || 0} collections (${s.moviesInCollections || 0} movies)`,
      ];
      if (s.uncheckedMovies > 0) parts.push(`${s.uncheckedMovies} not yet checked`);
      status.textContent = parts.join(' · ');
    }
  }
}

async function pollCollectionsStatus() {
  try {
    const res = await fetch('/api/library/backfill-collections/status');
    if (!res.ok) return;
    const s = await res.json();
    renderCollectionsStatus(s);
    if (s.running) {
      if (!collectionsPollTimer) {
        collectionsPollTimer = setInterval(pollCollectionsStatus, 1200);
      }
    } else if (collectionsPollTimer) {
      clearInterval(collectionsPollTimer);
      collectionsPollTimer = null;
    }
  } catch {
    /* ignore transient errors */
  }
}

el('sync-collections-btn')?.addEventListener('click', async () => {
  const btn = el('sync-collections-btn');
  const status = el('sync-collections-status');
  if (btn) btn.disabled = true;
  if (status) status.textContent = 'Starting TMDB collection sync…';
  try {
    const res = await fetch('/api/library/backfill-collections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ forceAll: false }),
    });
    const payload = await res.json();
    renderCollectionsStatus(payload.status);
    if (payload.status?.running && !collectionsPollTimer) {
      collectionsPollTimer = setInterval(pollCollectionsStatus, 1200);
    }
  } catch (error) {
    if (status) status.textContent = error instanceof Error ? error.message : String(error);
    if (btn) btn.disabled = false;
  }
});

void pollCollectionsStatus();

el('movie-search')?.addEventListener('input', () => {
  if (latest) renderLibrary(latest);
});

el('movie-location-filter')?.addEventListener('change', () => {
  if (latest) renderLibrary(latest);
});

el('movie-sort')?.addEventListener('change', () => {
  if (latest) renderLibrary(latest);
});

el('series-search')?.addEventListener('input', () => {
  if (latest) renderTvLibrary(latest);
});

el('series-location-filter')?.addEventListener('change', () => {
  if (latest) renderTvLibrary(latest);
});

el('fetch-subs-btn')?.addEventListener('click', () => {
  void fetchEnglishSubtitles();
});

el('check-update-btn')?.addEventListener('click', () => {
  void checkForUpdates(false);
});

el('apply-update-btn')?.addEventListener('click', () => {
  void applyGitHubUpdateNow();
});

el('save-github-token-btn')?.addEventListener('click', async () => {
  const input = el('env-github-token');
  const status = el('update-status');
  const btn = el('save-github-token-btn');
  const token = input?.value?.trim() || '';
  if (!token) {
    if (status) status.textContent = 'Enter a GitHub token first.';
    return;
  }
  if (btn) btn.disabled = true;
  if (status) status.textContent = 'Saving GitHub token…';
  try {
    const res = await fetch('/api/settings/env', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ GITHUB_TOKEN: token }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not save GitHub token');
    if (input) input.value = '';
    if (status) status.textContent = 'Saved GitHub token to .env! Checking GitHub…';
    await refresh();
    await checkForUpdates(false);
  } catch (error) {
    if (status) status.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    if (btn) btn.disabled = false;
  }
});

el('sidebar-update-pill')?.addEventListener('click', () => {
  setActivePanel('settings');
});

el('profile-add-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const nameInput = el('profile-new-name');
  const status = el('profile-status');
  const btn = el('profile-add-btn');
  const name = nameInput?.value?.trim() || '';
  if (!name) return;
  if (btn) btn.disabled = true;
  if (status) status.textContent = 'Adding profile…';
  try {
    const res = await fetch('/api/profiles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, color: selectedProfileColor }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to add profile');
    if (nameInput) nameInput.value = '';
    if (status) status.textContent = `Added profile "${data.profile.name}".`;
    await refresh();
  } catch (error) {
    if (status) status.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    if (btn) btn.disabled = false;
  }
});

el('modal-close-btn')?.addEventListener('click', closeAdminModal);
el('admin-modal')?.addEventListener('click', (event) => {
  if (event.target === el('admin-modal')) closeAdminModal();
});

el('env-os-user')?.addEventListener('input', () => {
  envFormDirty = true;
});

el('env-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const status = el('save-env-status');
  const btn = el('save-env-btn');
  const payload = {};
  const tmdb = el('env-tmdb')?.value?.trim();
  const osKey = el('env-os-key')?.value?.trim();
  const osUser = el('env-os-user')?.value?.trim();
  const osPass = el('env-os-pass')?.value?.trim();
  if (tmdb) payload.TMDB_API_KEY = tmdb;
  if (osKey) payload.OPENSUBTITLES_API_KEY = osKey;
  if (osUser !== undefined) payload.OPENSUBTITLES_USERNAME = osUser;
  if (osPass) payload.OPENSUBTITLES_PASSWORD = osPass;

  if (btn) btn.disabled = true;
  if (status) status.textContent = 'Saving API keys…';
  try {
    const response = await fetch('/api/settings/env', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Failed to save API keys');
    if (el('env-tmdb')) el('env-tmdb').value = '';
    if (el('env-os-key')) el('env-os-key').value = '';
    if (el('env-os-pass')) el('env-os-pass').value = '';
    envFormDirty = false;
    if (status) status.textContent = 'Saved to .env and applied live!';
    await refresh();
  } catch (error) {
    if (status) status.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    if (btn) btn.disabled = false;
  }
});

el('save-weather-regions-btn')?.addEventListener('click', async () => {
  const status = el('save-weather-regions-status');
  const btn = el('save-weather-regions-btn');
  const enabledIds = [...document.querySelectorAll('.weather-region-cb:checked')].map(
    (input) => input.value,
  );
  if (!enabledIds.length) {
    if (status) status.textContent = 'Select at least one weather map to save.';
    return;
  }
  weatherRegionsSaving = true;
  weatherRegionsSaveVersion += 1;
  if (btn) btn.disabled = true;
  if (status) status.textContent = 'Saving weather maps…';
  try {
    writeWeatherHomeCityLocal(weatherHomeCityDraft);
    const response = await fetch('/api/settings/weather-regions', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabledIds,
        homeCity: weatherHomeCityDraft,
        clearHomeCity: !weatherHomeCityDraft,
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Failed to save weather maps');
    weatherRegionsSaveVersion += 1;
    weatherRegionsDirty = false;
    renderWeatherRegionsSettings(data, { force: true });
    if (status) {
      const labels = (data.enabledIds || [])
        .map((id) => (data.available || []).find((r) => r.id === id)?.label || id)
        .join(', ');
      const homeBit = data.homeCity?.name ? ` Home City: ${data.homeCity.name}.` : '';
      status.textContent = labels
        ? `Saved. TV shows: ${labels}.${homeBit}`
        : `Saved.${homeBit}`;
    }
  } catch (error) {
    if (status) status.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    weatherRegionsSaving = false;
    if (btn) btn.disabled = false;
  }
});

el('save-screensaver-btn')?.addEventListener('click', async () => {
  const status = el('save-screensaver-status');
  const btn = el('save-screensaver-btn');
  const selected = document.querySelector('.screensaver-mode-radio:checked');
  const mode = selected?.value || 'auto';
  if (btn) btn.disabled = true;
  if (status) status.textContent = 'Saving screensaver…';
  try {
    const response = await fetch('/api/settings/screensaver', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Failed to save screensaver');
    renderScreensaverSettings(data);
    const label = (data.available || []).find((row) => row.id === data.mode)?.label || data.mode;
    if (status) status.textContent = `Saved. TV screensaver: ${label}.`;
  } catch (error) {
    if (status) status.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    if (btn) btn.disabled = false;
  }
});

el('sports-ticker-sport')?.addEventListener('change', () => {
  const sport = el('sports-ticker-sport')?.value || 'f1';
  syncSportsTickerFavoriteForSport(sport);
  syncSportsTickerFeedVisibility();
});

el('save-sports-ticker-btn')?.addEventListener('click', async () => {
  const status = el('save-sports-ticker-status');
  const btn = el('save-sports-ticker-btn');
  if (btn) btn.disabled = true;
  if (status) status.textContent = 'Saving sports ticker…';
  try {
    const response = await fetch('/api/settings/sports-ticker', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: Boolean(el('sports-ticker-enabled')?.checked),
        sport: el('sports-ticker-sport')?.value || 'f1',
        favorite: el('sports-ticker-favorite')?.value || '',
        spoilerProtection: Boolean(el('sports-ticker-spoilers')?.checked),
        icalUrl: el('sports-ticker-ical-url')?.value || '',
        customLeague: el('sports-ticker-custom-league')?.value || '',
        customLabel: el('sports-ticker-custom-label')?.value || '',
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Failed to save sports ticker');
    settingsCache.sportsTicker = data;
    renderSportsTickerSettings(data);
    const label =
      (data.available || []).find((row) => row.id === data.settings?.sport)?.label ||
      data.settings?.sport ||
      'Sports';
    if (status) {
      status.textContent = data.settings?.enabled
        ? `Saved. Home pill: ${label}.`
        : 'Saved. Sports pill disabled.';
    }
  } catch (error) {
    if (status) status.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    if (btn) btn.disabled = false;
  }
});

[
  'path-media-root',
  'path-incoming',
  'path-completed',
  'path-movies',
  'path-extra-movies',
  'path-tv',
  'path-artwork',
  'path-subtitles',
  'path-temp',
  'path-database',
  'path-environment',
].forEach((id) => {
  el(id)?.addEventListener('input', () => {
    pathsFormDirty = true;
  });
  el(id)?.addEventListener('change', () => {
    pathsFormDirty = true;
  });
});

function joinWinPath(base, ...parts) {
  const cleanBase = String(base || '').trim().replace(/[\\/]+$/, '');
  const sep = cleanBase.includes('/') && !cleanBase.includes('\\') ? '/' : '\\';
  return [cleanBase, ...parts.map((p) => String(p).replace(/^[\\/]+|[\\/]+$/g, ''))].join(sep);
}

el('fill-from-root-btn')?.addEventListener('click', () => {
  const root = el('path-media-root')?.value?.trim() || '';
  const status = el('save-paths-status');
  if (!root) {
    if (status) status.textContent = 'Enter or browse a Media root folder first.';
    return;
  }
  if (el('path-incoming')) el('path-incoming').value = joinWinPath(root, 'downloads', 'incoming');
  if (el('path-completed')) el('path-completed').value = joinWinPath(root, 'downloads', 'completed');
  if (el('path-movies')) el('path-movies').value = joinWinPath(root, 'movies');
  if (el('path-tv')) el('path-tv').value = joinWinPath(root, 'tv');
  pathsFormDirty = true;
  if (status) {
    status.textContent = `Filled Incoming, Completed, Movies, and TV under ${root} — review and click Save & Apply All Folders.`;
  }
});

el('fill-app-data-btn')?.addEventListener('click', () => {
  const status = el('save-paths-status');
  if (!detectedProjectRoot) {
    if (status) status.textContent = 'Could not detect the PicSee app folder. Reload Admin or choose the folders manually.';
    return;
  }
  const dataDir = joinWinPath(detectedProjectRoot, 'data');
  if (el('path-artwork')) el('path-artwork').value = joinWinPath(dataDir, 'library-artwork');
  if (el('path-subtitles')) el('path-subtitles').value = joinWinPath(dataDir, 'subtitles');
  if (el('path-temp')) el('path-temp').value = joinWinPath(dataDir, 'temp');
  if (el('path-database')) el('path-database').value = joinWinPath(dataDir, 'library.sqlite');
  pathsFormDirty = true;
  if (status) {
    status.textContent = `Set Artwork, Subtitles, Temp, and Database under ${dataDir} — click Save & Apply All Folders to activate.`;
  }
});

document.querySelectorAll('.browse-folder-btn').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const targetId = btn.dataset.target;
    const isSqliteMode = btn.dataset.fileMode === 'sqlite';
    const input = targetId ? el(targetId) : null;
    const status = el('save-paths-status');
    btn.disabled = true;
    if (status) status.textContent = 'Opening folder picker on this PC…';
    let initialDir = input?.value?.trim() || '';
    let dbFileName = 'library.sqlite';
    if (isSqliteMode && initialDir) {
      const match = initialDir.match(/^(.*)[\\/]([^\\/]+\.(?:sqlite|sqlite3|db))$/i);
      if (match) {
        initialDir = match[1];
        dbFileName = match[2];
      }
    }
    try {
      const response = await fetch('/api/system/browse-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ initialDir }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'Folder picker failed');
      if (payload.path && input) {
        const nextVal = isSqliteMode ? joinWinPath(payload.path, dbFileName) : payload.path;
        input.value = nextVal;
        pathsFormDirty = true;
        if (status) status.textContent = `Selected: ${nextVal} (click Save & Apply All Folders to activate)`;
      } else if (status) {
        status.textContent = 'Folder selection cancelled.';
      }
    } catch (error) {
      if (status) status.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      btn.disabled = false;
    }
  });
});

el('add-extra-movie-folder-btn')?.addEventListener('click', async () => {
  const btn = el('add-extra-movie-folder-btn');
  const textarea = el('path-extra-movies');
  const status = el('save-paths-status');
  if (!textarea) return;
  if (btn) btn.disabled = true;
  if (status) status.textContent = 'Opening folder picker on this PC…';
  try {
    const existing = textarea.value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const initialDir = existing[existing.length - 1] || el('path-movies')?.value?.trim() || '';
    const response = await fetch('/api/system/browse-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initialDir }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Folder picker failed');
    if (payload.path) {
      const normalizedNew = payload.path.trim();
      const existsAlready = existing.some((p) => p.toLowerCase() === normalizedNew.toLowerCase());
      if (!existsAlready) {
        existing.push(normalizedNew);
        textarea.value = existing.join('\n');
        pathsFormDirty = true;
      }
      if (status) status.textContent = `Added movie folder: ${normalizedNew} (click Save & Apply All Folders to activate)`;
    } else if (status) {
      status.textContent = 'Folder selection cancelled.';
    }
  } catch (error) {
    if (status) status.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    if (btn) btn.disabled = false;
  }
});

el('paths-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const status = el('save-paths-status');
  const btn = el('save-paths-btn');
  if (btn) btn.disabled = true;
  if (status) status.textContent = 'Saving all folders and applying live…';
  try {
    const extraMovieFolders = (el('path-extra-movies')?.value || '')
      .split(/\r?\n|;/)
      .map((line) => line.trim())
      .filter(Boolean);
    const response = await fetch('/api/paths', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mediaRoot: el('path-media-root')?.value?.trim(),
        incomingFolder: el('path-incoming')?.value?.trim(),
        completedFolder: el('path-completed')?.value?.trim(),
        movies: el('path-movies')?.value?.trim(),
        extraMovieFolders,
        tv: el('path-tv')?.value?.trim(),
        artworkCache: el('path-artwork')?.value?.trim(),
        subtitlesCache: el('path-subtitles')?.value?.trim(),
        temp: el('path-temp')?.value?.trim(),
        database: el('path-database')?.value?.trim(),
        environment: el('path-environment')?.value || 'development',
      }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Failed to save paths');
    pathsFormDirty = false;
    if (status) {
      const warnText =
        Array.isArray(payload.warnings) && payload.warnings.length
          ? ` Warning: could not auto-create ${payload.warnings.map((w) => `${w.folder} (${w.error})`).join('; ')}.`
          : '';
      status.textContent = payload.databaseSwitched
        ? `Saved to ${payload.savedTo}, switched SQLite database, and applied live! Click "Scan all library folders" in Overview to index existing media.${warnText}`
        : `Saved to ${payload.savedTo} and applied live!${warnText}`;
    }
    await refresh();
  } catch (error) {
    if (status) status.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    if (btn) btn.disabled = false;
  }
});

el('firetv-server-url')?.addEventListener('input', () => {
  fireTvUrlDirty = true;
});

el('firetv-save-url-btn')?.addEventListener('click', async () => {
  const status = el('firetv-add-status');
  const btn = el('firetv-save-url-btn');
  const serverUrl = el('firetv-server-url')?.value?.trim() || '';
  if (btn) btn.disabled = true;
  try {
    const response = await fetch('/api/firetv/server-url', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverUrl }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Could not save server URL');
    fireTvUrlDirty = false;
    if (status) status.textContent = `Saved Fire TV server URL: ${payload.serverUrl}`;
    await refresh();
  } catch (error) {
    if (status) status.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    if (btn) btn.disabled = false;
  }
});

el('firetv-add-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const status = el('firetv-add-status');
  const name = el('firetv-name')?.value?.trim() || '';
  const host = el('firetv-host')?.value?.trim() || '';
  const port = Number(el('firetv-port')?.value) || 5555;
  if (status) status.textContent = 'Adding Fire Stick…';
  try {
    const response = await fetch('/api/firetv/devices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, host, port }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Failed to add Fire Stick');
    if (el('firetv-name')) el('firetv-name').value = '';
    if (el('firetv-host')) el('firetv-host').value = '';
    if (status) status.textContent = `Added ${payload.device.name} (${payload.device.host}:${payload.device.port}). Click Test or Install & Configure.`;
    await refresh();
  } catch (error) {
    if (status) status.textContent = error instanceof Error ? error.message : String(error);
  }
});

async function fetchEnglishSubtitles() {
  const status = el('fetch-subs-status');
  const button = el('fetch-subs-btn');
  button.disabled = true;
  status.textContent = 'Fetching…';
  try {
    const response = await fetch('/api/subtitles/backfill', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Subtitle fetch failed');
    const os = payload.openSubtitles;
    status.textContent = `Movies with subs: ${payload.movies}, episodes: ${payload.episodes}. ${os?.message || ''}`;
    await refresh();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    button.disabled = false;
  }
}

refresh({ full: true }).catch((error) => {
  el('stat-grid').innerHTML = `<div class="empty">Could not load dashboard: ${escapeHtml(error.message)}</div>`;
});

void checkForUpdates(true);

// Light poll only — settings/env/weather/screensaver stay cached until manual Refresh.
setInterval(() => {
  if (document.hidden) return;
  refresh({ full: false }).catch(() => {
    /* keep last good view if refresh fails briefly */
  });
}, 15_000);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  refresh({ full: false }).catch(() => {});
});

// ── torlnk Headless Search & Never-Seed Download Panel ─────────────────────
const torlnkState = {
  results: [],
  selectedKeys: new Set(),
  queuedKeys: new Set(),
  queueTimer: null,
};

function torlnkRowKey(item, idx) {
  return item.infoHash || item.magnet || item.link || `row-${idx}`;
}

function formatTorlnkBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = n;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u += 1;
  }
  return `${val >= 10 || u < 2 ? val.toFixed(0) : val.toFixed(1)} ${units[u]}`;
}

function formatTorlnkSpeed(bps) {
  const n = Number(bps) || 0;
  if (n <= 0) return '';
  return `${formatTorlnkBytes(n)}/s`;
}

function syncTorlnkBulkBar() {
  const bar = el('torlnk-bulk-bar');
  const count = el('torlnk-selected-count');
  const n = torlnkState.selectedKeys.size;
  if (bar) bar.hidden = n === 0;
  if (count) count.textContent = `${n} selected`;
}

async function refreshTorlnkStatus() {
  const line = el('torlnk-status-line');
  const startBtn = el('torlnk-start-btn');
  const sub = el('torlnk-queue-sub');
  try {
    const res = await fetch('/api/torlnk/status');
    if (!res.ok) return;
    const st = await res.json();
    if (!st.installed) {
      if (line) line.textContent = 'torlnk is not installed yet (run npm install torlnk).';
      if (startBtn) startBtn.hidden = true;
      return;
    }
    const ver = st.version ? `v${st.version}` : '';
    if (st.serving) {
      if (line) line.textContent = `torlnk ${ver} · serve online (${st.apiUrl}) · Never seed enforced`;
      if (startBtn) startBtn.hidden = true;
    } else {
      if (line) line.textContent = `torlnk ${ver} · serve idle (auto-starts on first download) · Never seed enforced`;
      if (startBtn) startBtn.hidden = false;
    }
    if (sub && st.downloadDir) {
      sub.textContent = st.stagingDir && st.stagingDir !== st.downloadDir
        ? 'Downloads to this PC first · at 100% each video is checked, copied into your Movies / TV folder and added to the library · never-seed enforced.'
        : `Saves to ${st.downloadDir} · stops seeding & releases files automatically at 100%.`;
    }
  } catch {
    /* ignore transient errors */
  }
}

function detectTorlnkPremiere(name) {
  const s = String(name || '');
  // Match S01E01 / S01E01E02 / 1x01 (series premiere)
  if (/(?:^|[\s._\-\[(])(?:s0?1[ ._-]?e0?1|1x0?1)(?=$|[\s._\-\])e])/i.test(s)) {
    return { kind: 'series', label: 'SERIES PREMIERE · S01E01' };
  }
  // Match S02E01, S03E01, etc. (season premiere)
  const seasonMatch = s.match(/(?:^|[\s._\-\[(])s(0?[2-9]|[1-9]\d)[ ._-]?e0?1(?=$|[\s._\-\])e])/i);
  if (seasonMatch) {
    const sn = String(Number(seasonMatch[1])).padStart(2, '0');
    return { kind: 'season', label: `S${sn} PREMIERE` };
  }
  return null;
}

function renderTorlnkResults() {
  const wrap = el('torlnk-results');
  if (!wrap) return;
  const allRows = torlnkState.results;
  const premiereWrap = el('torlnk-premiere-filter-wrap');
  const premiereCb = el('torlnk-only-s01e01');
  const premiereLabel = el('torlnk-only-s01e01-label');

  const s01e01Count = allRows.filter((item) => detectTorlnkPremiere(item.name)?.kind === 'series').length;
  const isTvMode = (el('torlnk-category')?.value || '') === 'tv' || s01e01Count > 0;
  if (premiereWrap) {
    premiereWrap.hidden = !allRows.length || !isTvMode;
  }
  if (premiereLabel) {
    premiereLabel.textContent =
      s01e01Count > 0
        ? `S01E01 Series Premieres only (${s01e01Count})`
        : 'S01E01 Series Premieres only';
  }

  const onlyS01E01 = Boolean(premiereCb?.checked && !premiereWrap?.hidden);
  const indexedRows = allRows
    .map((item, idx) => ({ item, idx, premiere: detectTorlnkPremiere(item.name) }))
    .filter(({ premiere }) => (!onlyS01E01 ? true : premiere?.kind === 'series'));

  if (!indexedRows.length) {
    wrap.innerHTML = onlyS01E01
      ? '<div class="empty">No S01E01 series premieres in these results. Uncheck the filter above to see all episodes.</div>'
      : '<div class="empty">No results found. Try a broader title or switch category to All.</div>';
    syncTorlnkBulkBar();
    return;
  }

  wrap.innerHTML = `
    <table class="torlnk-table">
      <thead>
        <tr>
          <th style="width:32px;"></th>
          <th>Title</th>
          <th>Source</th>
          <th>Size</th>
          <th>Seeders</th>
          <th style="width:120px;"></th>
        </tr>
      </thead>
      <tbody>
        ${indexedRows
          .map(({ item, idx, premiere }) => {
            const key = torlnkRowKey(item, idx);
            const checked = torlnkState.selectedKeys.has(key);
            const queued = torlnkState.queuedKeys.has(key);
            const seedClass =
              item.seeders >= 10
                ? 'torlnk-seeders-high'
                : item.seeders === 0
                  ? 'torlnk-seeders-zero'
                  : '';
            const rowClass = premiere?.kind === 'series' ? ' class="torlnk-row-premiere"' : '';
            const premiereBadge =
              premiere?.kind === 'series'
                ? `<span class="torlnk-premiere-badge is-series" title="Brand-new series episode 1">${escapeHtml(premiere.label)}</span>`
                : premiere?.kind === 'season'
                  ? `<span class="torlnk-premiere-badge is-season" title="Season premiere episode 1">${escapeHtml(premiere.label)}</span>`
                  : '';
            return `
              <tr${rowClass}>
                <td>
                  <input type="checkbox" class="torlnk-select-cb" data-row-idx="${idx}" ${checked ? 'checked' : ''} ${queued ? 'disabled' : ''} aria-label="Select ${escapeHtml(item.name)}" />
                </td>
                <td class="torlnk-title-cell">
                  ${premiereBadge}
                  <span class="torlnk-name">${escapeHtml(item.name)}</span>
                  ${
                    item.libraryStatus === 'episode_owned' || item.inLibrary
                      ? `<span class="torlnk-owned-note" title="Already have ${escapeHtml(item.libraryMatch || 'this title')}">Owned</span>`
                      : item.libraryStatus === 'show_only'
                        ? `<span class="torlnk-show-note" title="${escapeHtml(item.libraryMatch || 'Show is in library, this episode is not')}">Missing</span>`
                        : ''
                  }
                </td>
                <td class="torlnk-source">${escapeHtml(item.source)}</td>
                <td class="torlnk-num">${escapeHtml(formatTorlnkBytes(item.sizeBytes))}</td>
                <td class="torlnk-num ${seedClass}">${Number(item.seeders || 0).toLocaleString()}</td>
                <td>
                  <button
                    type="button"
                    class="btn-secondary torlnk-dl-btn${queued ? ' is-queued' : ''}"
                    data-torlnk-dl="${idx}"
                    ${queued ? 'disabled' : ''}
                  >${queued ? 'Started ✓' : 'Download'}</button>
                </td>
              </tr>`;
          })
          .join('')}
      </tbody>
    </table>`;

  wrap.querySelectorAll('.torlnk-select-cb').forEach((cb) => {
    cb.addEventListener('change', () => {
      const idx = Number(cb.dataset.rowIdx);
      const item = torlnkState.results[idx];
      if (!item) return;
      const key = torlnkRowKey(item, idx);
      if (cb.checked) torlnkState.selectedKeys.add(key);
      else torlnkState.selectedKeys.delete(key);
      syncTorlnkBulkBar();
    });
  });

  wrap.querySelectorAll('[data-torlnk-dl]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.torlnkDl);
      const item = torlnkState.results[idx];
      if (!item) return;
      await queueTorlnkItem(item, idx, btn);
    });
  });

  syncTorlnkBulkBar();
}

async function queueTorlnkItem(item, idx, btn = null) {
  const feedback = el('torlnk-feedback');
  const key = torlnkRowKey(item, idx);
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Queueing…';
  }
  try {
    const res = await fetch('/api/torlnk/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        magnet: item.magnet,
        link: item.link,
        name: item.name,
      }),
    });
    const payload = await res.json();
    if (!res.ok) throw new Error(payload.error || 'Could not queue download');
    torlnkState.queuedKeys.add(key);
    torlnkState.selectedKeys.delete(key);
    if (btn) {
      btn.textContent = 'Started ✓';
      btn.classList.add('is-queued');
    }
    if (feedback) {
      feedback.textContent = `Started "${item.name}" → ${payload.downloadDir} (never-seed enforced).`;
    }
    syncTorlnkBulkBar();
    await refreshTorlnkStatus();
    await refreshTorlnkQueue();
  } catch (error) {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Download';
    }
    if (feedback) {
      feedback.textContent = error instanceof Error ? error.message : String(error);
    }
  }
}

async function refreshTorlnkQueue() {
  const list = el('torlnk-queue-list');
  if (!list) return;
  try {
    const res = await fetch('/api/torlnk/downloads');
    if (!res.ok) return;
    const data = await res.json();
    const items = Array.isArray(data.items) ? data.items : [];
    if (!torlnkState.queueTimer) {
      torlnkState.queueTimer = setInterval(() => {
        void refreshTorlnkQueue();
      }, 2000);
    }
    if (!items.length) {
      list.innerHTML =
        '<div class="empty">No active downloads. Search above and click Download to start one.</div>';
      return;
    }

    list.innerHTML = items
      .map((dl) => {
        const id = dl.id || dl.infoHash || '';
        const pct = Math.max(0, Math.min(100, Math.round(Number(dl.progress ?? 0))));
        const rawState = String(dl.status || 'downloading').toLowerCase();
        const isPaused = rawState.includes('pause');
        const isQueued = rawState === 'queued';
        const isMoving = Boolean(dl.moving) || rawState === 'moving';
        const isStalled = Boolean(dl.stalled) && !isPaused && !isMoving;
        const peerCount = Number(dl.peers) || 0;
        const speed = formatTorlnkSpeed(dl.speed);
        const isConnecting = !isMoving && !isStalled && rawState === 'downloading' && pct === 0 && peerCount === 0 && !speed;
        const stateLabel = isMoving
          ? 'Finished — checking and copying into your library…'
          : isPaused
            ? 'Paused'
            : isQueued
              ? 'Queued (waiting for active slot)'
              : isStalled
                ? `Stalled (0 peers for ${Math.max(1, Math.round((dl.stalledSec || 90) / 60))}m)`
                : isConnecting
                  ? 'Connecting to peers / fetching metadata…'
                  : 'Downloading';
        const peers = peerCount > 0 ? `${peerCount} peers` : null;
        const meta = [
          stateLabel,
          isConnecting || isMoving ? null : `${pct}%`,
          isMoving ? null : speed || null,
          isMoving ? null : peers,
          dl.trackerError || null,
        ]
          .filter(Boolean)
          .join(' · ');
        const barColor = isMoving ? '#22c55e' : isStalled ? '#f59e0b' : '#e50914';
        const barHtml = isConnecting || isMoving
          ? '<div class="torlnk-bar-connecting"></div>'
          : `<div style="height:100%;width:${pct}%;background:${barColor};transition:width 0.3s ease;"></div>`;
        const actionsHtml = isMoving
          ? '<span class="pill" style="opacity:0.85;">Finalizing…</span>'
          : `
              ${isStalled ? `<button type="button" class="btn-secondary torlnk-dl-btn" data-torlnk-ctrl="${escapeHtml(id)}" data-torlnk-act="retry">Retry</button>` : ''}
              <button type="button" class="btn-secondary torlnk-dl-btn" data-torlnk-ctrl="${escapeHtml(id)}" data-torlnk-act="${isPaused ? 'resume' : 'pause'}">${isPaused ? 'Resume' : 'Pause'}</button>
              <button type="button" class="btn-secondary torlnk-dl-btn" data-torlnk-ctrl="${escapeHtml(id)}" data-torlnk-act="remove">Stop &amp; Remove</button>
            `;
        return `
          <div class="row" style="align-items:center;">
            <div style="flex:1;min-width:0;">
              <strong>${escapeHtml(dl.name || id)}</strong>
              <div class="meta">${escapeHtml(meta)}</div>
              <div style="margin-top:6px;height:5px;border-radius:999px;background:rgba(255,255,255,0.1);overflow:hidden;max-width:460px;position:relative;">
                ${barHtml}
              </div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              ${actionsHtml}
            </div>
          </div>`;
      })
      .join('');

    list.querySelectorAll('[data-torlnk-ctrl]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const act = btn.dataset.torlnkAct;
        if (act === 'remove') {
          const name =
            btn.closest('.row')?.querySelector('strong')?.textContent?.trim() || 'this download';
          if (
            !window.confirm(
              `Stop & Remove "${name}"?\n\nThis also deletes leftover download files from disk.`,
            )
          ) {
            return;
          }
        }
        btn.disabled = true;
        try {
          await fetch('/api/torlnk/control', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: btn.dataset.torlnkCtrl,
              action: act,
            }),
          });
          await refreshTorlnkQueue();
        } finally {
          btn.disabled = false;
        }
      });
    });

    if (!torlnkState.queueTimer) {
      torlnkState.queueTimer = setInterval(() => {
        void refreshTorlnkQueue();
      }, 2000);
    }
  } catch {
    /* ignore transient errors */
  }
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('Could not read torrent file'));
    reader.readAsDataURL(file);
  });
}

function isTorrentFile(file) {
  if (!file) return false;
  const name = String(file.name || '').toLowerCase();
  const type = String(file.type || '').toLowerCase();
  return name.endsWith('.torrent') || type.includes('bittorrent');
}

async function addTorrentFiles(fileList) {
  const files = [...(fileList || [])].filter(Boolean);
  const dropzone = el('torlnk-dropzone');
  const feedback = el('torlnk-feedback');
  if (!files.length) return;

  const invalid = files.filter((f) => !isTorrentFile(f));
  const torrents = files.filter(isTorrentFile);
  if (!torrents.length) {
    dropzone?.classList.add('is-error');
    if (feedback) feedback.textContent = 'Only .torrent files are supported.';
    return;
  }

  dropzone?.classList.remove('is-error');
  dropzone?.classList.add('is-busy');
  let started = 0;
  let duplicates = 0;
  const errors = [];

  try {
    for (const file of torrents) {
      if (file.size > 5 * 1024 * 1024) {
        errors.push(`${file.name}: too large (max 5 MB)`);
        continue;
      }
      try {
        if (feedback) feedback.textContent = `Starting ${file.name}…`;
        const torrentBase64 = await fileToBase64(file);
        const res = await fetch('/api/torlnk/add-torrent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            torrentBase64,
            name: file.name.replace(/\.torrent$/i, ''),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Could not add ${file.name}`);
        started += 1;
        if (data.duplicate) duplicates += 1;
      } catch (error) {
        errors.push(`${file.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    await refreshTorlnkQueue();

    const bits = [];
    if (started) bits.push(`Started ${started} download${started === 1 ? '' : 's'}`);
    if (duplicates) bits.push(`${duplicates} already queued (resumed)`);
    if (invalid.length) bits.push(`skipped ${invalid.length} non-torrent file${invalid.length === 1 ? '' : 's'}`);
    if (errors.length) bits.push(errors.slice(0, 2).join(' · '));
    if (feedback) {
      feedback.textContent = bits.join(' · ') || 'No torrents started.';
    }
    if (errors.length) dropzone?.classList.add('is-error');
  } finally {
    dropzone?.classList.remove('is-busy');
  }
}

(() => {
  const dropzone = el('torlnk-dropzone');
  const fileInput = el('torlnk-file-input');
  const browseBtn = el('torlnk-browse-btn');
  if (!dropzone || !fileInput) return;

  const openPicker = () => fileInput.click();
  browseBtn?.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    openPicker();
  });
  dropzone.addEventListener('click', () => openPicker());
  dropzone.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openPicker();
    }
  });
  fileInput.addEventListener('change', () => {
    void addTorrentFiles(fileInput.files);
    fileInput.value = '';
  });

  ['dragenter', 'dragover'].forEach((name) => {
    dropzone.addEventListener(name, (event) => {
      event.preventDefault();
      event.stopPropagation();
      dropzone.classList.add('is-dragover');
    });
  });
  ['dragleave', 'dragend'].forEach((name) => {
    dropzone.addEventListener(name, (event) => {
      event.preventDefault();
      event.stopPropagation();
      dropzone.classList.remove('is-dragover');
    });
  });
  dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    event.stopPropagation();
    dropzone.classList.remove('is-dragover');
    void addTorrentFiles(event.dataTransfer?.files);
  });
})();

el('torlnk-search-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const query = (el('torlnk-query')?.value || '').trim();
  const category = el('torlnk-category')?.value || 'movies';
  const btn = el('torlnk-search-btn');
  const feedback = el('torlnk-feedback');
  const notes = el('torlnk-sources-note');
  if (!query) return;

  el('torlnk-top-movies-btn')?.classList.remove('is-active');
  el('torlnk-top-tv-btn')?.classList.remove('is-active');
  if (btn) btn.disabled = true;
  if (feedback) feedback.textContent = `Searching ${category === 'all' ? 'all categories' : category} for "${query}" (15s timeout)…`;
  if (notes) notes.textContent = '';

  try {
    const res = await fetch('/api/torlnk/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, category, timeoutSec: 15 }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Search failed');

    torlnkState.results = data.results || [];
    torlnkState.selectedKeys.clear();
    renderTorlnkResults();

    const secs = ((data.durationMs || 0) / 1000).toFixed(1);
    if (feedback) {
      feedback.textContent = `${data.count.toLocaleString()} result${data.count === 1 ? '' : 's'} for "${data.query}" in ${secs}s.`;
    }
    if (notes && Array.isArray(data.failedSources) && data.failedSources.length) {
      notes.textContent = `Unavailable sources: ${data.failedSources.map((s) => `${s.name} (${s.error})`).join(' · ')}`;
    }
  } catch (error) {
    if (feedback) feedback.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    if (btn) btn.disabled = false;
  }
});

async function loadTorlnkTopChart(category) {
  const moviesBtn = el('torlnk-top-movies-btn');
  const tvBtn = el('torlnk-top-tv-btn');
  const feedback = el('torlnk-feedback');
  const notes = el('torlnk-sources-note');
  const label = category === 'tv' ? 'Top TV Shows' : 'Top Movies';

  if (moviesBtn) {
    moviesBtn.disabled = true;
    moviesBtn.classList.toggle('is-active', category === 'movies');
  }
  if (tvBtn) {
    tvBtn.disabled = true;
    tvBtn.classList.toggle('is-active', category === 'tv');
  }
  if (el('torlnk-category')) el('torlnk-category').value = category;
  if (feedback) feedback.textContent = `Loading ${label} (TPB Top 100 + ${category === 'tv' ? 'EZTV' : 'YTS'})…`;
  if (notes) notes.textContent = '';

  try {
    const res = await fetch(`/api/torlnk/top?category=${encodeURIComponent(category)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Could not load ${label}`);

    torlnkState.results = data.results || [];
    torlnkState.selectedKeys.clear();
    renderTorlnkResults();

    const secs = ((data.durationMs || 0) / 1000).toFixed(1);
    const speedNote = data.durationMs ? ` in ${secs}s` : ' (cached)';
    if (feedback) {
      feedback.textContent = `${data.count.toLocaleString()} ${label} sorted by seeders${speedNote}.`;
    }
    if (notes && Array.isArray(data.failedSources) && data.failedSources.length) {
      notes.textContent = `Unavailable sources: ${data.failedSources.map((s) => `${s.name} (${s.error})`).join(' · ')}`;
    }
  } catch (error) {
    if (feedback) feedback.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    if (moviesBtn) moviesBtn.disabled = false;
    if (tvBtn) tvBtn.disabled = false;
  }
}

el('torlnk-top-movies-btn')?.addEventListener('click', () => {
  if (el('torlnk-only-s01e01')) el('torlnk-only-s01e01').checked = false;
  void loadTorlnkTopChart('movies');
});

el('torlnk-top-tv-btn')?.addEventListener('click', () => {
  void loadTorlnkTopChart('tv');
});

el('torlnk-only-s01e01')?.addEventListener('change', () => {
  renderTorlnkResults();
});

el('torlnk-download-selected-btn')?.addEventListener('click', async () => {
  const btn = el('torlnk-download-selected-btn');
  if (btn) btn.disabled = true;
  try {
    for (let idx = 0; idx < torlnkState.results.length; idx += 1) {
      const item = torlnkState.results[idx];
      const key = torlnkRowKey(item, idx);
      if (!torlnkState.selectedKeys.has(key) || torlnkState.queuedKeys.has(key)) continue;
      await queueTorlnkItem(item, idx);
    }
    renderTorlnkResults();
  } finally {
    if (btn) btn.disabled = false;
  }
});

el('torlnk-clear-selected-btn')?.addEventListener('click', () => {
  torlnkState.selectedKeys.clear();
  renderTorlnkResults();
});

el('torlnk-start-btn')?.addEventListener('click', async () => {
  const btn = el('torlnk-start-btn');
  const feedback = el('torlnk-feedback');
  if (btn) btn.disabled = true;
  if (feedback) feedback.textContent = 'Starting local torlnk serve…';
  try {
    const res = await fetch('/api/torlnk/start', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not start torlnk serve');
    if (feedback) feedback.textContent = `torlnk serve online → ${data.downloadDir}`;
    await refreshTorlnkStatus();
    await refreshTorlnkQueue();
  } catch (error) {
    if (feedback) feedback.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    if (btn) btn.disabled = false;
  }
});

el('torlnk-refresh-queue-btn')?.addEventListener('click', () => {
  void refreshTorlnkStatus();
  void refreshTorlnkQueue();
});

document.querySelector('[data-panel="torlnk"]')?.addEventListener('click', () => {
  void refreshTorlnkStatus();
  void refreshTorlnkQueue();
  void refreshTorlnkAlerts();
  void refreshDownloadWishlist();
  void fetch('/api/downloads/refresh', { method: 'POST' })
    .then(() => refresh())
    .catch(() => {});
});

// ── Trailer download wishlist (waiting / ready) ─────────────────────────────
let downloadWishlistItems = [];

function formatWishlistBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(0)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function renderDownloadWishlist() {
  const list = el('torlnk-wishlist-list');
  const sub = el('torlnk-wishlist-sub');
  if (!list) return;

  const items = Array.isArray(downloadWishlistItems) ? downloadWishlistItems : [];
  const readyCount = items.filter((item) => item.status === 'ready').length;
  const findingCount = items.filter((item) => item.status === 'watching').length;
  if (sub) {
    if (!items.length) {
      sub.textContent =
        'Titles added from TV trailers · PicSee watches for a proper WEB-DL / WEBRip / BluRay release';
    } else {
      const parts = [];
      if (readyCount) parts.push(`${readyCount} ready`);
      if (findingCount) parts.push(`${findingCount} still finding`);
      const queued = items.length - readyCount - findingCount;
      if (queued > 0) parts.push(`${queued} queued`);
      sub.textContent = parts.join(' · ') || `${items.length} waiting`;
    }
  }

  if (!items.length) {
    list.innerHTML =
      '<div class="empty">No titles waiting yet. Add one from a TV trailer with <strong>Add to Downloads</strong>.</div>';
    return;
  }

  list.innerHTML = items
    .map((item) => {
      const title = escapeHtml(item.title || 'Untitled');
      const year = item.year ? ` · ${escapeHtml(String(item.year))}` : '';
      const kind = item.mediaType === 'series' ? 'TV' : 'Movie';
      const poster = item.posterUrl
        ? `<img class="torlnk-wishlist-poster" src="${escapeHtml(item.posterUrl)}" alt="" loading="lazy" />`
        : `<div class="torlnk-wishlist-poster is-empty" aria-hidden="true">?</div>`;
      const inLibrary = Boolean(item.inLibrary);
      const isReady = !inLibrary && item.status === 'ready';
      const isQueued = !inLibrary && item.status === 'queued';
      const statusClass = inLibrary
        ? 'is-library'
        : isReady
          ? 'is-ready'
          : isQueued
            ? 'is-queued'
            : 'is-finding';
      const statusLabel = inLibrary
        ? 'Already in catalog'
        : isReady
          ? 'Ready to download'
          : isQueued
            ? 'Queued'
            : 'Still finding';
      const matchBits = [
        item.matchName ? escapeHtml(item.matchName) : null,
        item.matchSeeders != null ? `${Number(item.matchSeeders)} seeders` : null,
        formatWishlistBytes(item.matchSizeBytes),
      ].filter(Boolean);
      const matchLine = inLibrary
        ? `<div class="torlnk-wishlist-meta">Matched to your PicSee library — safe to remove from this list</div>`
        : isReady && matchBits.length
          ? `<div class="torlnk-wishlist-meta">${matchBits.join(' · ')}</div>`
          : !isReady && !isQueued
            ? `<div class="torlnk-wishlist-meta">Watching for WEB-DL / WEBRip / BluRay${year ? ` (${escapeHtml(String(item.year))})` : ''}</div>`
            : '';
      const actions = `
        <div class="torlnk-wishlist-actions">
          ${
            isReady
              ? `<button type="button" class="glass-btn glass-btn--primary" data-wishlist-download="${item.id}">Download</button>`
              : ''
          }
          <button type="button" class="btn-secondary" data-wishlist-remove="${item.id}">Remove</button>
        </div>`;
      return `
        <div class="row torlnk-wishlist-row" data-wishlist-id="${item.id}">
          ${poster}
          <div class="torlnk-wishlist-copy">
            <strong>${title}</strong>
            <div class="torlnk-wishlist-meta">${escapeHtml(kind)}${year}</div>
            <span class="torlnk-wishlist-status ${statusClass}">${statusLabel}</span>
            ${matchLine}
          </div>
          ${actions}
        </div>`;
    })
    .join('');

  list.querySelectorAll('[data-wishlist-download]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void startWishlistDownloadFromAdmin(Number(btn.getAttribute('data-wishlist-download')), btn);
    });
  });
  list.querySelectorAll('[data-wishlist-remove]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void removeWishlistFromAdmin(Number(btn.getAttribute('data-wishlist-remove')), btn);
    });
  });
}

async function refreshDownloadWishlist() {
  try {
    const res = await fetch('/api/tv/download-wishlist');
    if (!res.ok) throw new Error(`Wishlist failed (${res.status})`);
    const data = await res.json();
    downloadWishlistItems = Array.isArray(data.items) ? data.items : [];
    renderDownloadWishlist();
  } catch {
    const list = el('torlnk-wishlist-list');
    if (list && !downloadWishlistItems.length) {
      list.innerHTML = '<div class="empty">Could not load waiting titles.</div>';
    }
  }
}

async function startWishlistDownloadFromAdmin(id, button) {
  if (!Number.isFinite(id) || id <= 0) return;
  const original = button?.textContent;
  if (button) {
    button.disabled = true;
    button.textContent = 'Starting…';
  }
  try {
    const res = await fetch(`/api/tv/download-wishlist/${id}/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Download failed (${res.status})`);
    await refreshDownloadWishlist();
    void refreshTorlnkQueue();
    void fetch('/api/downloads/refresh', { method: 'POST' }).then(() => refresh()).catch(() => {});
  } catch (error) {
    if (button) {
      button.textContent = error instanceof Error ? error.message.slice(0, 28) : 'Failed';
      window.setTimeout(() => {
        button.disabled = false;
        button.textContent = original || 'Download';
      }, 2200);
    }
  }
}

async function removeWishlistFromAdmin(id, button) {
  if (!Number.isFinite(id) || id <= 0) return;
  if (button) button.disabled = true;
  try {
    const res = await fetch(`/api/tv/download-wishlist/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `Remove failed (${res.status})`);
    }
    downloadWishlistItems = downloadWishlistItems.filter((item) => item.id !== id);
    renderDownloadWishlist();
  } catch {
    if (button) button.disabled = false;
  }
}

el('torlnk-wishlist-refresh-btn')?.addEventListener('click', () => {
  void refreshDownloadWishlist();
});

el('torlnk-wishlist-check-btn')?.addEventListener('click', async () => {
  const btn = el('torlnk-wishlist-check-btn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Checking…';
  }
  try {
    await fetch('/api/tv/download-wishlist/check', { method: 'POST' });
    await refreshDownloadWishlist();
  } catch {
    /* ignore */
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Check Now';
    }
  }
});

let torlnkAlertsState = {
  alerts: [],
  series: [],
  newCount: 0,
  missingCount: 0,
  scan: null,
  pollTimer: null,
};

function updateTorlnkAlertBadge(newCount) {
  const badge = el('nav-torlnk-badge');
  if (!badge) return;
  if (newCount > 0) {
    badge.textContent = String(newCount);
    badge.hidden = false;
    badge.title = `${newCount} new episode${newCount === 1 ? '' : 's'} available for manual download`;
  } else {
    badge.hidden = true;
  }
}

function renderTorlnkAlerts() {
  const list = el('torlnk-alerts-list');
  const sub = el('torlnk-alerts-sub');
  const checkBtn = el('torlnk-check-alerts-btn');
  const watchedWrap = el('torlnk-watched-series');
  const showMissing = Boolean(el('torlnk-alerts-show-missing')?.checked);
  if (!list) return;

  const { scan, alerts, series, newCount, missingCount } = torlnkAlertsState;
  updateTorlnkAlertBadge(newCount);

  if (checkBtn) {
    checkBtn.disabled = Boolean(scan?.running);
    checkBtn.textContent = scan?.running
      ? `Checking ${scan.checked}/${scan.total}…`
      : 'Check Now';
  }

  if (sub) {
    if (scan?.running) {
      sub.textContent = `Scanning ${scan.currentTitle || 'TV shows'} (${scan.checked}/${scan.total}) via torlnk…`;
    } else if (scan?.lastScanAt) {
      const when = new Date(scan.lastScanAt.endsWith('Z') ? scan.lastScanAt : `${scan.lastScanAt}Z`).toLocaleTimeString([], {
        hour: 'numeric',
        minute: '2-digit',
      });
      sub.textContent = `Last checked ${when} · ${newCount} new${missingCount ? `, ${missingCount} earlier missing` : ''} · Manual download only`;
    } else {
      sub.textContent = 'Checks your TV shows via torlnk every 4 hours · Advisory only (you choose what to download).';
    }
  }

  const visible = alerts.filter((a) => (showMissing ? true : a.kind === 'new'));

  if (!visible.length) {
    if (missingCount > 0 && !showMissing) {
      list.innerHTML = `<div class="empty">No brand-new episodes yet. (${missingCount} earlier missing episode${missingCount === 1 ? '' : 's'} available — check <strong>Include missing earlier episodes</strong> above to view.)</div>`;
    } else {
      list.innerHTML = `<div class="empty">${
        scan?.lastScanAt
          ? 'You are all caught up! No new episodes found yet.'
          : 'Click <strong>Check Now</strong> to scan your TV shows for new episodes available on torlnk.'
      }</div>`;
    }
  } else {
    list.innerHTML = visible
      .map((a) => {
        const kindBadge =
          a.kind === 'new'
            ? '<span class="torlnk-alert-pill is-new">NEW</span>'
            : '<span class="torlnk-alert-pill is-missing">MISSING</span>';
        const poster = a.posterUrl
          ? `<img class="torlnk-alert-poster" src="${escapeHtml(a.posterUrl)}" alt="" loading="lazy" />`
          : '<div class="torlnk-alert-poster torlnk-alert-poster--empty">TV</div>';
        return `
          <div class="list-item torlnk-alert-row">
            ${poster}
            <div class="torlnk-alert-body">
              <div class="torlnk-alert-title">
                ${kindBadge}
                <strong>${escapeHtml(a.seriesTitle)}</strong>
                <span class="torlnk-alert-code">${escapeHtml(a.episodeCode)}</span>
              </div>
              <div class="torlnk-alert-meta muted">
                ${escapeHtml(a.releaseName)} · ${escapeHtml(a.source || 'torlnk')} · ${escapeHtml(formatTorlnkBytes(a.sizeBytes))} · ${Number(a.seeders || 0).toLocaleString()} seeders
              </div>
            </div>
            <div class="torlnk-alert-btns">
              <button
                type="button"
                class="btn-secondary torlnk-dl-btn${a.downloading ? ' is-queued' : ''}"
                data-alert-dl="${a.id}"
                ${a.downloading ? 'disabled' : ''}
              >${a.downloading ? 'Downloading…' : 'Download'}</button>
              <button
                type="button"
                class="btn-secondary"
                data-alert-dismiss="${a.id}"
                title="Hide this episode alert"
              >Dismiss</button>
            </div>
          </div>`;
      })
      .join('');

    list.querySelectorAll('[data-alert-dl]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.alertDl);
        const alert = torlnkAlertsState.alerts.find((x) => x.id === id);
        if (!alert) return;
        btn.disabled = true;
        btn.textContent = 'Starting…';
        try {
          const res = await fetch('/api/torlnk/add', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              magnet: alert.magnet,
              link: alert.link,
              name: alert.releaseName,
            }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Could not queue download');
          alert.downloading = true;
          btn.textContent = 'Started ✓';
          btn.classList.add('is-queued');
          await refreshTorlnkQueue();
        } catch (err) {
          btn.disabled = false;
          btn.textContent = 'Download';
          const feedback = el('torlnk-feedback');
          if (feedback) feedback.textContent = err instanceof Error ? err.message : String(err);
        }
      });
    });

    list.querySelectorAll('[data-alert-dismiss]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.alertDismiss);
        btn.disabled = true;
        try {
          await fetch(`/api/torlnk/alerts/${id}/dismiss`, { method: 'POST' });
          await refreshTorlnkAlerts();
        } catch {
          btn.disabled = false;
        }
      });
    });
  }

  if (watchedWrap) {
    if (!series.length) {
      watchedWrap.hidden = true;
    } else {
      watchedWrap.hidden = false;
      watchedWrap.innerHTML = `
        <span class="muted">Watched TV shows (click to mute/unmute):</span>
        ${series
          .map(
            (s) => `
              <button
                type="button"
                class="torlnk-watch-chip${s.muted ? ' is-muted' : ''}"
                data-watch-series="${s.id}"
                data-watch-muted="${s.muted ? '1' : '0'}"
                title="${s.muted ? 'Alerts muted — click to watch' : 'Watching for new episodes — click to mute'}"
              >${escapeHtml(s.title)}${s.latestCode ? ` (${escapeHtml(s.latestCode)})` : ''}${s.muted ? ' · muted' : ''}</button>`,
          )
          .join('')}`;

      watchedWrap.querySelectorAll('[data-watch-series]').forEach((chip) => {
        chip.addEventListener('click', async () => {
          const seriesId = Number(chip.dataset.watchSeries);
          const nextMuted = chip.dataset.watchMuted !== '1';
          chip.disabled = true;
          try {
            await fetch(`/api/torlnk/alerts/series/${seriesId}/mute`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ muted: nextMuted }),
            });
            await refreshTorlnkAlerts();
          } finally {
            chip.disabled = false;
          }
        });
      });
    }
  }
}

async function refreshTorlnkAlerts() {
  try {
    const res = await fetch('/api/torlnk/alerts');
    if (!res.ok) return;
    const data = await res.json();
    torlnkAlertsState.alerts = data.alerts || [];
    torlnkAlertsState.series = data.series || [];
    torlnkAlertsState.newCount = Number(data.newCount) || 0;
    torlnkAlertsState.missingCount = Number(data.missingCount) || 0;
    torlnkAlertsState.scan = data.scan || null;
    renderTorlnkAlerts();

    if (torlnkAlertsState.scan?.running) {
      if (!torlnkAlertsState.pollTimer) {
        torlnkAlertsState.pollTimer = setInterval(() => {
          void refreshTorlnkAlerts();
        }, 2000);
      }
    } else if (torlnkAlertsState.pollTimer) {
      clearInterval(torlnkAlertsState.pollTimer);
      torlnkAlertsState.pollTimer = null;
    }
  } catch {
    /* ignore transient alert fetch error */
  }
}

el('torlnk-check-alerts-btn')?.addEventListener('click', async () => {
  const btn = el('torlnk-check-alerts-btn');
  if (btn) btn.disabled = true;
  try {
    await fetch('/api/torlnk/alerts/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    await refreshTorlnkAlerts();
  } catch {
    if (btn) btn.disabled = false;
  }
});

el('torlnk-alerts-show-missing')?.addEventListener('change', () => {
  renderTorlnkAlerts();
});

// Check alert badge on initial Admin load and every 60s
void refreshTorlnkAlerts();
setInterval(() => {
  void refreshTorlnkAlerts();
}, 60000);

async function loadMovieDuplicates(showWhenEmpty = false) {
  const card = el('movie-duplicates-card');
  const list = el('movie-duplicates-list');
  const sub = el('movie-duplicates-sub');
  const cleanAllBtn = el('movie-duplicates-clean-all-btn');
  const triggerBtn = el('movie-duplicates-btn');
  if (!card || !list) return;

  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const res = await fetch('/api/library/movies/duplicates');
    if (!res.ok) return;
    const data = await res.json();
    const groups = data.groups || [];

    if (triggerBtn) {
      triggerBtn.textContent =
        groups.length > 0 ? `Duplicates (${groups.length})` : 'Find Duplicates';
    }

    if (!groups.length) {
      if (showWhenEmpty) {
        card.hidden = false;
        if (cleanAllBtn) cleanAllBtn.hidden = true;
        if (sub) sub.textContent = 'No duplicate movie entries found in the catalogue.';
        list.innerHTML = '<div class="empty">All movies in your catalogue are unique — no duplicates found.</div>';
      } else {
        card.hidden = true;
      }
      return;
    }

    card.hidden = false;
    if (cleanAllBtn) cleanAllBtn.hidden = false;
    const b = data.breakdown || {};
    const parts = [];
    if (b.realSecondCopies) parts.push(`${b.realSecondCopies} 2nd cop${b.realSecondCopies === 1 ? 'y' : 'ies'} on disk`);
    if (b.browserRemuxes) parts.push(`${b.browserRemuxes} browser remux${b.browserRemuxes === 1 ? '' : 'es'}`);
    if (b.samples) parts.push(`${b.samples} sample/extra`);
    if (b.missingFiles) parts.push(`${b.missingFiles} missing file${b.missingFiles === 1 ? '' : 's'}`);
    if (b.sameFileDupes) parts.push(`${b.sameFileDupes} same-file duplicate${b.sameFileDupes === 1 ? '' : 's'}`);

    if (sub) {
      sub.textContent = `${groups.length} movie${groups.length === 1 ? '' : 's'} with ${data.extraRows} extra DB entr${data.extraRows === 1 ? 'y' : 'ies'}${parts.length ? ` (${parts.join(' · ')})` : ''}. Cleaning removes duplicate database rows only — files on disk are never deleted.`;
    }

    list.innerHTML = groups
      .map((g) => {
        const allIds = g.copies.map((c) => c.id);
        return `
          <div class="dup-group">
            <div class="dup-group-head">
              ${
                g.posterUrl
                  ? `<img class="torlnk-alert-poster" src="${escapeHtml(g.posterUrl)}" alt="" loading="lazy" />`
                  : '<div class="torlnk-alert-poster torlnk-alert-poster--empty">MOV</div>'
              }
              <div>
                <strong>${escapeHtml(g.title)}${g.year ? ` (${g.year})` : ''}</strong>
                <div class="muted" style="font-size:0.8rem;">${g.copies.length} entries in catalogue</div>
              </div>
            </div>
            <div class="dup-copies">
              ${g.copies
                .map((c) => {
                  const removeIds = allIds.filter((id) => id !== c.id).join(',');
                  const badgeClass =
                    c.recommended
                      ? 'is-best'
                      : c.reason === 'missing'
                        ? 'is-missing'
                        : c.reason === 'second_copy'
                          ? 'is-second'
                          : 'is-junk';
                  return `
                    <div class="dup-copy-row${c.recommended ? ' is-recommended' : ''}">
                      <div class="dup-copy-info">
                        <div class="dup-copy-top">
                          <span class="dup-reason-pill ${badgeClass}">${escapeHtml(c.recommended ? 'Recommended · Best Copy' : c.reasonLabel)}</span>
                          <span class="muted">${escapeHtml(formatTorlnkBytes(c.fileSize))}${c.existsOnDisk ? '' : ' · not found on disk'}</span>
                        </div>
                        <code class="dup-copy-path">${escapeHtml(c.filePath)}</code>
                      </div>
                      <button
                        type="button"
                        class="btn-secondary"
                        data-dup-keep="${c.id}"
                        data-dup-remove="${removeIds}"
                      >Keep This Copy</button>
                    </div>`;
                })
                .join('')}
            </div>
          </div>`;
      })
      .join('');

    list.querySelectorAll('[data-dup-keep]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const keepId = Number(btn.dataset.dupKeep);
        const removeIds = String(btn.dataset.dupRemove || '')
          .split(',')
          .map(Number)
          .filter(Number.isFinite);
        btn.disabled = true;
        btn.textContent = 'Cleaning…';
        try {
          const res2 = await fetch('/api/library/movies/duplicates/resolve', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ keepId, removeIds }),
          });
          if (!res2.ok) throw new Error('Failed to clean duplicate');
          await loadMovieDuplicates(true);
          if (typeof refreshAll === 'function') await refreshAll();
        } catch {
          btn.disabled = false;
          btn.textContent = 'Keep This Copy';
        }
      });
    });
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

el('movie-duplicates-btn')?.addEventListener('click', () => {
  void loadMovieDuplicates(true);
});

el('movie-duplicates-hide-btn')?.addEventListener('click', () => {
  const card = el('movie-duplicates-card');
  if (card) card.hidden = true;
});

el('movie-duplicates-clean-all-btn')?.addEventListener('click', async () => {
  const btn = el('movie-duplicates-clean-all-btn');
  if (!confirm('Keep the recommended best copy for every duplicate movie and remove extra database entries?\n\nNo media files will be deleted from disk.')) {
    return;
  }
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Cleaning…';
  }
  try {
    const res = await fetch('/api/library/movies/duplicates/resolve-all', { method: 'POST' });
    if (res.ok) {
      await loadMovieDuplicates(true);
      if (typeof refreshAll === 'function') await refreshAll();
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Auto-Clean All (Keep Best, DB Only)';
    }
  }
});

document.querySelector('[data-panel="library"]')?.addEventListener('click', () => {
  void loadMovieDuplicates(false);
});
