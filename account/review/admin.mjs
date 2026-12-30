import { processMap } from './process-map.mjs?v=1';
import { releaseAlerts, reviewBadge } from '../release-alerts.mjs?v=3';
import { showContributions } from '../contributions.mjs?v=1';
import { batchEmail } from './batch-email.mjs?v=1';
import { inspector } from './inspector.mjs?v=2';

const get = (id) => document.getElementById(id);
const viewLabel = entry => entry.reviewView === 'three' ? 'Three photos · ' + entry.column :
  entry.reviewView === 'single' ? 'Single photo' : '';
const node = (tag, text, style) => {
  const result = document.createElement(tag);
  if (text) result.textContent = text;
  if (style) result.className = style;
  return result;
};
const button = (text, action, style = 'pill') => {
  const control = node('button', text, style);
  control.type = 'button';
  control.onclick = action;
  return control;
};
const roles = ['Resolved', 'Tier 1', 'Tier 2', 'Tier 3', 'Admin'];
const members = { medical: 'Medical student', resident: 'Resident', attending: 'Attending', admin: 'Admin' };
const reviewer = (row) =>
  [roles[row.tier], row.role !== 'admin' && members[row.role]].filter(Boolean).join(' · ');
function describeTiers(extra = []) {
  const first = ['medical students'];
  const second = ['residents'];
  if (extra.includes('resident/1')) first.push('residents');
  if (extra.includes('attending/1')) first.push('attendings');
  if (extra.includes('attending/2')) second.push('attendings');
  const list = new Intl.ListFormat('en');
  return 'Tier 1 · ' + list.format(first) + '\nTier 2 · ' + list.format(second) + '\nTier 3 · attendings';
}
const date = (at) => new Date(at).toLocaleString();
const count = (value) => (value || 0).toLocaleString();
const describe = (r) =>
  !r.active
    ? (r.invalidatedBy ? 'Invalidated' : 'Undone')
    : r.outcome === 'credit-only'
      ? 'Credit only'
      : r.outcome === 'overturned'
        ? [r.sameTier && 'Same-tier overturn', r.higherTier && 'Higher-tier overturn']
            .filter(Boolean)
            .join(' · ')
        : r.outcome[0].toUpperCase() + r.outcome.slice(1);
const state = (value) =>
  value.final || [roles[value.tier], value.route, value.step].filter(Boolean).join(' · ');

export function management(call, memberLink) {
  const disposeMap = processMap(call);
  const gallery = inspector(call);
  const email = batchEmail(call);
  const message = get('adminMessage');
  const list = get('batch');
  const viewed = get('viewBatch');
  const filters = get('filters');
  const results = get('results');
  const confirm = get('confirmRelease');
  const release = get('release');
  const history = get('history');
  const choices = Array.from(document.querySelectorAll('#tierPanel input'));
  const selectedTiers = () => choices.filter((c) => c.checked).map((c) => c.value);
  const changedTiers = () => choices.some((c) => c.checked !== data.extraTiers.includes(c.value));
  const saveTiers = get('saveTiers');
  let data,
    selection,
    busy = false,
    query,
    cursor;
  async function run(work) {
    if (busy) return;
    busy = true;
    get('admin').inert = true;
    message.textContent = '';
    try {
      await work();
    } catch (error) {
      if (!message.isConnected) return;
      history.close();
      message.textContent = error.message || 'Unable to load review activity. Refresh to try again.';
      message.scrollIntoView({ block: 'nearest' });
    } finally {
      busy = false;
      if (message.isConnected) get('admin').inert = false;
    }
  }
  function selectBatch() {
    selection = data.batches.find((b) => b.id === list.value);
    const reason = changedTiers()
      ? 'Save your changes to the review tiers before releasing photos.'
      : !selection
        ? 'All batches have been released.'
        : data.staging && selection.id !== data.staging
          ? 'Finish preparing the current release first.'
          : !data.parallelReleases && data.batches.some(b => ['open', 'paused'].includes(b.status))
            ? 'The review service is updating. Refresh in a few minutes to release more photos.'
            : '';
    release.disabled = !!reason;
    reviewBadge(release, 0, !reason && (data.staging || (data.canRelease && data.live?.alerts?.length)));
    get('releaseHint').textContent = reason;
    get('releaseHint').hidden = !reason;
    release.textContent = selection?.status === 'staging' ? 'Continue release' : 'Release batch';
  }
  const resolveUrl = new URL(location.href);
  resolveUrl.hash = '';
  resolveUrl.searchParams.set('mode', 'adjudicate');
  get('resolveCases').href = resolveUrl.href;
  get('browseAll').onclick = () => gallery.open();

  async function activity(action = 'dashboard', fields = {}) {
    const snapshot = await call(action, { ...fields, allReleased: true });
    // The static site can arrive before the service. Never relabel the old
    // single-batch totals as project-wide during a rolling deployment.
    if (!snapshot.released) Object.assign(snapshot, await call('progress', { allReleased: true }));
    if (!snapshot.released || !snapshot.all || !snapshot.queues) throw Error('Updating review activity. Please refresh.');
    return snapshot;
  }

  function showProgress(snapshot) {
    const { released, all, queues, live, canRelease, allTimeReviews } = snapshot;
    // During rollout an older API may omit the total. Only show a confirmed zero.
    const hasTotal = Number.isSafeInteger(allTimeReviews) && allTimeReviews >= 0;
    get('allTimeReviews').hidden = !hasTotal;
    get('reviewCount').textContent = hasTotal ? count(allTimeReviews) : '';
    showContributions(get('adminContributions'), snapshot.personal);
    const countLabel = count(released.count) + (released.count === 1 ? ' batch released' : ' batches released');
    get('batchTitle').textContent = released.size
      ? count(queues[0]) + ' of ' + count(released.size) + ' resolved'
      : 'No batch released';
    get('inventory').textContent = [
      released.size ? count(released.size - queues[0]) + ' left' : '',
      countLabel,
      count(all.size) + ' total photos',
    ].filter(Boolean).join(' · ');
    const progress = get('resolvedProgress');
    progress.hidden = !released.size;
    progress.max = released.size || 1;
    progress.value = queues[0];
    get('viewProcess').hidden = !snapshot.processMap;
    get('browseAll').hidden = !released.size || !snapshot.browseEnabled;
    const cases = snapshot.openAdmin ?? (live?.size && queues[4]);
    get('resolveCases').hidden = !cases;
    reviewBadge(get('resolveCases'), cases);
    const host = get('queues');
    if (!released.size) host.replaceChildren();
    else {
      if (!host.childElementCount) {
        ['resolved', 'tier1', 'tier2', 'tier3', 'admin'].forEach((status, i) => {
          const control = button('', () => gallery.open(status), 'queue-status');
          control.append(node('strong'), roles[i]);
          host.append(control);
        });
      }
      queues.forEach((number, i) => {
        const control = host.children[i];
        control.firstChild.textContent = count(number);
        control.disabled = !snapshot.browseEnabled;
      });
    }
    releaseAlerts(get('releaseAlerts'), snapshot.staging ? null : live, canRelease);
  }

  // The selected batch is the default for an announcement or Pause / Resume.
  // It never changes the activity counters, gallery, or contribution list.
  function batchControls() {
    const batch = data.batches.find(b => b.id === viewed.value);
    email.configure(data, batch?.id);
    const toggle = get('toggleBatch');
    toggle.hidden = !batch || batch.status === 'complete' || !!data.staging;
    toggle.disabled = changedTiers();
    get('activeTiers').textContent = batch ? describeTiers(batch.extraTiers) : '';
    if (toggle.hidden) return;
    const pause = batch.status === 'open';
    toggle.textContent = pause ? 'Pause batch' : 'Resume batch';
    toggle.onclick = () => run(async () => {
      display(await activity(pause ? 'pause' : 'resume', { batch: batch.id }), batch.id);
    });
  }

  function display(snapshot, selectedId = viewed.value) {
    data = { extraTiers: [], ...snapshot };
    get('admin').hidden = false;
    get('status').textContent = 'Derm1M Review · v' + data.activeVersion;
    showProgress(data);
    const released = data.batches.filter(b => ['open', 'paused', 'complete'].includes(b.status));
    viewed.replaceChildren(...released.map(b => new Option('Batch ' + b.id.toUpperCase() + ' · ' + b.status, b.id)));
    get('coverage').hidden = !released.length;
    if (released.length) {
      viewed.value = released.some(b => b.id === selectedId) ? selectedId : data.current || released.at(-1).id;
    }
    const staging = data.batches.find(b => b.id === data.staging);
    get('stagingStatus').hidden = !staging;
    get('stagingStatus').textContent = staging
      ? 'Preparing batch ' + staging.id.toUpperCase() + ' · ' + count(staging.staged) + ' of ' + count(staging.size) + ' staged'
      : '';
    const selected = list.value;
    const previous = get('filterBatch').value;
    list.replaceChildren();
    get('filterBatch').replaceChildren(new Option('All batches', ''));
    for (const b of data.batches) {
      if (data.staging ? b.id === data.staging : b.status === 'unreleased')
        list.add(new Option(b.id.toUpperCase() + ' · ' + count(b.size) + ' photos', b.id));
      if (['open', 'paused', 'complete'].includes(b.status))
        get('filterBatch').add(new Option(b.id.toUpperCase(), b.id));
    }
    if (Array.from(list.options).some(o => o.value === selected)) list.value = selected;
    list.disabled = list.options.length < 2;
    get('filterBatch').value = previous;
    for (const choice of choices) {
      choice.checked = data.extraTiers.includes(choice.value);
      choice.disabled = !!data.staging;
    }
    saveTiers.disabled = true;
    get('tierStatus').textContent = data.staging ? 'Tier settings are locked during staging.' : '';
    selectBatch();
    batchControls();
    gallery.configure(data);
  }
  get('copyReview').onclick = async () => {
    const fallback = get('linkFallback');
    fallback.hidden = true;
    try {
      await navigator.clipboard.writeText(memberLink);
      message.textContent = 'Review link copied. Each approved member will open their own queue.';
    } catch {
      if (!message.isConnected) return;
      fallback.hidden = false;
      get('memberLink').value = memberLink;
      get('memberLink').select();
      message.textContent = 'Copy this link to share the review task.';
    }
  };
  for (const choice of choices)
    choice.onchange = () => {
      const dirty = changedTiers();
      saveTiers.disabled = !dirty;
      get('toggleBatch').disabled = dirty;
      get('tierStatus').textContent = dirty ? 'Save your changes before releasing a batch.' : '';
      selectBatch();
    };
  saveTiers.onclick = () =>
    run(async () => {
      display(await activity('configure', { extraTiers: selectedTiers(), previousTiers: data.extraTiers }));
      get('tierStatus').textContent = 'Saved for future batches.';
    });
  viewed.onchange = batchControls;
  list.onchange = selectBatch;
  release.onclick = () => {
    if (release.disabled) return;
    get('releaseTitle').textContent = 'Release batch ' + selection.id.toUpperCase() + '?';
    get('releaseDetails').textContent =
      count(selection.size) +
      ' photos will become available to approved reviewers.' +
      (data.batches.some(b => b.status === 'open') ? ' Unfinished photos in open batches will stay in review.' : '') +
      '\n\n' +
      describeTiers(data.extraTiers);
    get('confirmId').value = '';
    get('confirm').disabled = true;
    confirm.showModal();
    get('confirmId').focus();
  };
  get('cancel').onclick = () => confirm.close();
  get('confirmId').oninput = () => {
    get('confirm').disabled = get('confirmId').value.toLowerCase() !== selection.id;
  };
  get('confirm').onclick = () => {
    const typed = get('confirmId').value.toLowerCase();
    if (!confirm.open || typed !== selection.id || release.disabled) return;
    confirm.close();
    run(async () => {
      message.textContent = 'Checking the inventory and preparing assignments…';
      display(
        await activity('release', {
          batch: selection.id,
          confirm: typed,
          ...(data.current && data.parallelReleases ? { alongside: data.current } : {}),
          extraTiers: data.extraTiers,
        }),
        typed,
      );
      message.textContent = 'Batch ' + typed.toUpperCase() + ' released.';
    });
  };

  async function inspect(row, after) {
    const log = get('timeline');
    const details = await call('history', { vote: row.id, cursor: after });
    const linked = new Set(row.overturns.flatMap((r) => r.actionIds));
    if (!after) {
      log.replaceChildren(
        node(
          'p',
          details.verified ? 'Replay matches the recorded outcome.' : 'Replay mismatch. Check this record.',
        ),
      );
      log.append(
        node('small', 'Batch ' + row.batch + ' · Task v' + details.version + ' · Photo ' + row.photo),
      );
      log.append(node('small', 'Contribution ' + row.id));
      if (row.closedBy)
        log.append(node('p', 'Credit only. The tier closed with action ' + row.closedBy + '.'));
      for (const r of row.overturns) {
        log.append(node('p', r.kind + ' overturn · ' + r.decision + ' by ' + roles[r.tier]));
        log.append(node('small', 'Deciding action ' + r.by));
      }
    }
    for (const action of details.actions) {
      const entry = node('article');
      const active = action.id === row.id;
      const invalidated = ['invalidate','invalidateCredit'].includes(action.kind);
      const headline = '#' + action.sequence + ' · ' + (invalidated ? 'Admin · Invalidated vote' :
        reviewer(action) + ' · ' + (action.answer || 'Undo'));
      entry.append(node('strong', headline, active ? 'selected' : linked.has(action.id) ? 'linked' : ''));
      entry.append(node('small', [date(action.at), viewLabel(action), action.uid].filter(Boolean).join(' · ')));
      entry.append(node('p', state(action.before) + ' → ' + state(action.after)));
      if (action.after.reason) entry.append(node('small', 'Reason · ' + action.after.reason));
      if (action.sampling)
        entry.append(
          node(
            'small',
            'Confirmation draw ' +
              action.sampling.draw.toFixed(3) +
              '% · threshold ' +
              action.sampling.percent +
              '%',
          ),
        );
      if (action.reverses) entry.append(node('code', (invalidated ? 'Invalidates ' : 'Undoes ') + action.reverses));
      if (invalidated) {
        entry.append(node('code', 'Correction ' + action.job));
        for (const id of action.retained || []) entry.append(node('code', 'Retained ' + id));
        for (const id of action.detached || []) entry.append(node('code', 'Credit only ' + id));
      }
      if (action.replaces) entry.append(node('code', 'Corrects ' + action.replaces));
      entry.append(node('code', 'Action ' + action.id));
      if (linked.has(action.id)) entry.append(node('small', 'Part of this overturn', 'linked'));
      log.append(entry);
    }
    get('moreActions').hidden = !details.cursor;
    get('moreActions').textContent = 'More actions';
    get('moreActions').onclick = () => run(() => inspect(row, details.cursor));
    if (!history.open) history.showModal();
  }
  get('closeHistory').onclick = () => history.close();

  async function report(more = false) {
    if (!more) {
      query = Object.fromEntries(new FormData(filters));
      query.uid = query.uid.trim();
      for (const key of ['from', 'to']) {
        if (!query[key]) continue;
        const day = new Date(query[key] + 'T00:00:00');
        if (key === 'to') day.setDate(day.getDate() + 1);
        query[key] = day.getTime();
      }
      cursor = null;
      results.replaceChildren();
      get('personal').replaceChildren();
    }
    const { rows, totals, cursor: next } = await call('report', { ...query, cursor });
    if (!more && query.uid) {
      const summary =
        count(totals.count) +
        ' total contributions · ' +
        count(totals.creditOnly) +
        ' credit only · ' +
        count(totals.sameTier) +
        ' same-tier overturns · ' +
        count(totals.higherTier) +
        ' higher-tier overturns';
      const verify = button('Verify totals', () =>
        run(async () => {
          const result = await call('reconcile', { uid: query.uid });
          verify.textContent = result.matches ? 'Totals verified' : 'Totals differ';
        }),
      );
      get('personal').append(node('span', summary), verify);
    }
    cursor = next;
    get('more').hidden = !next;
    for (const row of rows) {
      const entry = node('article', '', 'entry');
      const identity = node('div');
      identity.append(
        node('strong', row.name),
        button(
          row.uid,
          () => {
            filters.elements.uid.value = row.uid;
            run(() => report());
          },
          'text',
        ),
      );
      const facts = node('div');
      facts.append(
        node('span', [row.answer, viewLabel(row), describe(row)].filter(Boolean).join(' · ')),
        node('small', row.batch.toUpperCase() + ' · ' + reviewer(row) + ' · ' + date(row.at)),
      );
      entry.append(identity, facts);
      if (!row.hidden) entry.append(button('View history', () => run(() => inspect(row))));
      results.append(entry);
    }
    if (!results.childElementCount && !cursor) results.textContent = 'No contributions match these filters.';
  }
  get('contributionSort').onchange = () => run(() => report());
  filters.onsubmit = (event) => {
    event.preventDefault();
    run(() => report());
  };
  get('more').onclick = () => run(() => report(true));
  get('refresh').onclick = () =>
    run(async () => {
      display(await activity());
      await report();
    });
  get('admin').hidden = false;
  get('refresh').click();
  let pending = false, closed = false;
  async function checkRelease() {
    if (closed || busy || pending || document.hidden || !data) return;
    pending = true;
    const prior = data;
    try {
      const latest = await activity();
      if (closed || busy || prior !== data) return;
      if (confirm.open || email.open || changedTiers() || !get('photoBrowser').hidden) showProgress(latest);
      else display(latest);
    } catch {
      if (!closed && prior === data) releaseAlerts(get('releaseAlerts'), null);
    } finally {
      pending = false;
    }
  }
  const timer = setInterval(checkRelease, 60000);
  document.addEventListener('visibilitychange', checkRelease);
  return () => {
    closed = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', checkRelease);
    email.dispose();
    disposeMap();
    gallery.dispose();
  };
}
