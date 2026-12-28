import { releaseAlerts } from '../release-alerts.mjs?v=2';
import { showContributions } from '../contributions.mjs?v=1';
import { inspector } from './inspector.mjs?v=1';

const get = (id) => document.getElementById(id);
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
    ? 'Undone'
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
  const gallery = inspector(call);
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
    get('releaseHint').textContent = reason;
    get('releaseHint').hidden = !reason;
    release.textContent = selection?.status === 'staging' ? 'Continue release' : 'Release batch';
  }
  function display(snapshot) {
    showContributions(get('adminContributions'), snapshot.personal);
    data = { extraTiers: [], ...snapshot };
    get('admin').hidden = false;
    get('status').textContent = 'Derm1M Review · v' + data.activeVersion;
    const active = data.batches.find((b) => b.id === (data.viewed || data.current));
    const released = data.batches.filter(b => ['open','paused','complete'].includes(b.status));
    viewed.replaceChildren(...released.map(b => new Option('Batch ' + b.id.toUpperCase() + ' · ' + b.status, b.id)));
    get('viewBatchLabel').hidden = released.length < 2;
    if (active) viewed.value = active.id;
    const staging = data.batches.find((b) => b.id === data.staging);
    releaseAlerts(get('releaseAlerts'),active && !staging && {...data.releaseStatus,size:active.size},
      data.batches.some(b=>b.status==='unreleased'));
    const completed = data.batches.filter((b) => b.status === 'complete').length;
    const total = data.batches.reduce((sum, b) => sum + b.size, 0);
    get('currentBatch').textContent = staging
      ? 'Preparing batch ' + staging.id
      : active
        ? 'Batch ' + active.id.toUpperCase() + ' · ' + active.status
        : 'Photo batches';
    get('batchTitle').textContent = staging
      ? count(staging.staged) + ' of ' + count(staging.size) + ' staged'
      : active
        ? count(data.queues[0]) + ' of ' + count(active.size) + ' resolved'
        : 'No batch released';
    get('inventory').textContent =
      count(total) + ' photos · ' + completed + ' of ' + data.batches.length + ' batches complete';
    const queues = get('queues');
    const actions = get('batchActions');
    queues.replaceChildren();
    actions.replaceChildren();
    const progress = get('resolvedProgress');
    progress.hidden = !active || !!staging;
    if (active && !staging) {
      progress.max = active.size;
      progress.value = data.queues[0];
      if (data.browseEnabled) actions.append(button('Browse photos', () => gallery.open(), 'action'));
      data.queues.forEach((number, i) => {
        const status = ['resolved', 'tier1', 'tier2', 'tier3', 'admin'][i];
        const value = data.browseEnabled
          ? button('', () => gallery.open(status), 'queue-status')
          : node('div');
        value.append(node('strong', count(number)), roles[i]);
        queues.append(value);
      });
      if (active.status !== 'complete') {
        const pause = active.status === 'open';
        actions.append(
          button(pause ? 'Pause batch' : 'Resume batch', () =>
            run(async () => {
              display(await call(pause ? 'pause' : 'resume', { batch: active.id }));
            }),
          ),
        );
        if (pause && data.queues[4]) {
          const link = node('a', 'Resolve cases');
          const url = new URL(location.href);
          url.searchParams.set('mode', 'adjudicate');
          link.href = url.href;
          actions.append(link);
        }
      }
    }
    const selected = list.value;
    const previous = get('filterBatch').value;
    list.replaceChildren();
    get('filterBatch').replaceChildren(new Option('All batches', ''));
    for (const b of data.batches) {
      if (data.staging ? b.id === data.staging : b.status === 'unreleased')
        list.add(new Option(b.id.toUpperCase() + ' · ' + count(b.size) + ' photos', b.id));
      get('filterBatch').add(new Option(b.id.toUpperCase(), b.id));
    }
    if (Array.from(list.options).some(o => o.value === selected)) list.value = selected;
    list.disabled = list.options.length < 2;
    get('filterBatch').value = previous;
    get('coverage').hidden = get('activeTiers').hidden = !active && !staging;
    get('activeTiers').textContent = describeTiers((staging || active)?.extraTiers);
    for (const choice of choices) {
      choice.checked = data.extraTiers.includes(choice.value);
      choice.disabled = !!data.staging;
    }
    saveTiers.disabled = true;
    get('tierStatus').textContent = data.staging ? 'Tier settings are locked during staging.' : '';
    selectBatch();
    viewed.disabled = !!data.staging;
    gallery.configure({ ...data, current: active?.id });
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
      viewed.disabled = dirty || !!data.staging;
      get('tierStatus').textContent = dirty ? 'Save your changes before releasing a batch.' : '';
      selectBatch();
    };
  saveTiers.onclick = () =>
    run(async () => {
      display(await call('configure', { extraTiers: selectedTiers(), previousTiers: data.extraTiers }));
      get('tierStatus').textContent = 'Saved for future batches.';
    });
  viewed.onchange = () => run(async () => {
    const focus = viewed.value;
    viewed.value = data.viewed || data.current;
    display(await call('dashboard', { focus }));
  });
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
        await call('release', {
          batch: selection.id,
          confirm: typed,
          ...(data.current && data.parallelReleases ? { alongside: data.current } : {}),
          extraTiers: data.extraTiers,
        }),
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
      const headline = '#' + action.sequence + ' · ' + reviewer(action) + ' · ' + (action.answer || 'Undo');
      entry.append(node('strong', headline, active ? 'selected' : linked.has(action.id) ? 'linked' : ''));
      entry.append(node('small', date(action.at) + ' · ' + action.uid));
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
      if (action.reverses) entry.append(node('code', 'Undoes ' + action.reverses));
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
        node('span', [row.answer, describe(row)].filter(Boolean).join(' · ')),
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
      display(await call('dashboard'));
      await report();
    });
  get('admin').hidden = false;
  get('refresh').click();
  let pending=false,closed=false;
  async function checkRelease(){
    if (closed || pending || document.hidden || !data?.current || data.staging) return;
    pending=true;
    const prior=data;
    try{
      const focus = data.viewed && data.viewed !== data.current ? data.viewed : undefined;
      const progress=await call('progress', { focus });
      if (closed || prior!==data) return;
      if (progress.batch!==(focus || data.current) || progress.status!==data.batches.find(b=>b.id===progress.batch)?.status){
        if (!confirm.open && !changedTiers()) get('refresh').click();
        return;
      }
      releaseAlerts(get('releaseAlerts'),progress,data.batches.some(b=>b.status==='unreleased'));
    }catch{if(!closed && prior===data)releaseAlerts(get('releaseAlerts'),null)}
    finally{pending=false}
  }
  const timer=setInterval(checkRelease,60000);
  document.addEventListener('visibilitychange',checkRelease);
  return ()=>{closed=true;clearInterval(timer);document.removeEventListener('visibilitychange',checkRelease);gallery.dispose()};
}
