import { feedbackSettings } from './feedback.mjs?v=6';
import { acceptanceLabel, compareMembers, memberOrder } from './member-order.mjs?v=1';
import { memberFlow } from './member-flow.mjs?v=3';
import { composeMemberEmail } from './member-email.mjs?v=1';
import { locationLabel, states, countries } from './location.mjs?v=1';
import { types } from './qualification.mjs?v=19';
import { displayPhone } from './phone.mjs?v=1';

const endpoint = 'https://dermlab-review-11533392174.us-central1.run.app/project-members';
const siteEndpoint='https://dermlab-review-11533392174.us-central1.run.app/site-members';
const regions = new Intl.DisplayNames(['en'],{type:'region'});
const timeFormat = new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeStyle:'short'});
function when(person) {
  if (!person.lastActive) return 'No activity recorded';
  return (person.profileUpdate ? 'Profile updated ' : 'Last active ') + timeFormat.format(new Date(person.lastActive));
}
const presenceHint = 'Active on DermLab in the last 2 minutes';
function onlineBadge(person) {
  const badge = el('span','Online','online-badge');
  badge.title = presenceHint;
  badge.hidden = !person.online;
  return badge;
}
function region(person) {
  if(!countries.includes(person.country)) return '';
  const state=person.country==='US' && Object.hasOwn(states,person.state)?states[person.state]:'';
  return [regions.of(person.country),state,person.city].map(v=>v||'').join(' ');
}
const fullName = person => [person.firstName, person.lastName].filter(Boolean).join(' ') || 'Project member';
const role = (key, other) => (key === 'other' && other) || (Object.hasOwn(types, key) ? types[key] : '');
const normalized = value => value.normalize('NFKD').replace(/\p{Mark}/gu, '').toLowerCase();

function el(tag, text = '', style = '') {
  const node = document.createElement(tag);
  node.className = style;
  node.textContent = text;
  return node;
}
function button(label, run, style = 'text') {
  const node = el('button', label, style);
  node.type = 'button';
  node.onclick = run;
  return node;
}

export function portrait(person) {
  const face = el('span', [person.firstName, person.lastName]
    .map(value => Array.from(value?.trim() || '')[0]).join('').toUpperCase() || '•', 'avatar member-avatar');
  face.setAttribute('aria-hidden', 'true');
  const tone = fullName(person).codePointAt(0) % 4;
  face.dataset.tone = tone;
  if (person.thumbnail) {
    const image = new Image();
    image.alt = '';
    image.onerror = () => image.remove();
    image.src = 'data:image/webp;base64,' + person.thumbnail;
    face.append(image);
  }
  return face;
}

async function request(user, data, signal, url=endpoint) {
  const token = await user.getIdToken();
  const response = await fetch(url, {
    method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    const feedback = [400,409].includes(response.status) && ['previewMemberEmail','sendMemberEmail'].includes(data.action)
      ? (await response.json().catch(() => ({}))).error : undefined;
    throw Object.assign(new Error('Member unavailable'), {status: response.status, feedback});
  }
  return response.json();
}

function reviewTiers(settings, save, refresh, current) {
  const box = el('section','','member-tiers');
  box.setAttribute('aria-label','Review tiers');
  const title = el('strong','Review tiers');
  const header = el('div','','member-bar');
  const summary = el('p','','tier-summary');
  const content = el('div','','tier-editor');
  const edit = button('Edit tiers', () => open());
  const status = el('p','','tier-status');
  status.setAttribute('role','status');
  header.append(title,edit);
  box.append(header,summary,content,status);
  function draw(message='') {
    edit.hidden = false;
    content.replaceChildren();
    content.hidden = true;
    summary.hidden = false;
    summary.textContent = settings.tiers
      ? settings.tiers.map(n=>'Tier '+n).join(' + ') + (settings.visible ? ' · Visible to member' : ' · Hidden from member')
      : 'Project defaults';
    status.textContent = message;
  }
  async function apply(tiers, visible) {
    if (!current()) return;
    content.replaceChildren();
    status.textContent = 'Saving…';
    try {
      const updated = await save({action:'setTierAccess',revision:settings.revision,tiers,visible});
      if (!current()) return;
      settings = updated;
      draw(tiers ? 'Tiers saved.' : 'Project defaults restored.');
      edit.focus({preventScroll:true});
    } catch (error) {
      if (!current()) return;
      status.textContent = error.status===409 ? 'Settings changed. Refresh before editing again.' :
        'Couldn’t verify the change. Refresh to check access.';
      content.append(button('Refresh profile',refresh));
    }
  }
  function open() {
    edit.hidden = true;
    summary.hidden = true;
    status.textContent = '';
    const choices = el('div','','tier-choices');
    choices.setAttribute('role','group');
    choices.setAttribute('aria-label','Allowed review tiers');
    const pick = [1,2,3].map(n=>{
      const option = button('Tier '+n, () => {
        option.setAttribute('aria-pressed',String(option.getAttribute('aria-pressed')!=='true'));
        update();
      },'tier-pick');
      option.setAttribute('aria-pressed',String(!!settings.tiers?.includes(n)));
      return option;
    });
    choices.append(...pick);
    const selected = () => pick.flatMap((option,i)=>option.getAttribute('aria-pressed')==='true'?[i+1]:[]);
    const visibility = button('Show tiers to member',()=>{
      visibility.setAttribute('aria-checked',String(!visible()));
      update();
    },'tier-switch');
    visibility.setAttribute('role','switch');
    visibility.setAttribute('aria-checked',String(!!settings.visible));
    const visible = () => visibility.getAttribute('aria-checked')==='true';
    const submit = button('Save tiers',()=>apply(selected(),visible()),'tier-save');
    const cancel = button('Cancel',()=>{draw();edit.focus({preventScroll:true})});
    const tools = el('div','','tier-tools');
    tools.append(submit,cancel);
    if (settings.tiers) tools.append(button('Restore defaults',()=>apply(null,false)));
    function update() {
      const tiers = selected();
      submit.disabled = !tiers.length ||
        (tiers.join()===settings.tiers?.join() && visible()===settings.visible);
    }
    const note = el('p','Only the selected tiers will apply across all batches.','tier-summary');
    content.replaceChildren(note,choices,visibility,tools);
    content.hidden = false;
    update();
    pick[0].focus({preventScroll:true});
  }
  draw();
  return box;
}

function contestAccess(contest, save, refresh) {
  const card=el('div','','contest-access');
  const date=new Date(contest.endDate+'T00:00:00Z').toLocaleDateString('en-US',{dateStyle:'long',timeZone:'UTC'});
  const label=el('strong','Leaderboard · Ends on '+date);
  const state=el('p');
  state.setAttribute('role','status');
  const tools=el('div');
  function paint() {
    state.textContent=contest.excluded ? 'Hidden from the leaderboard and ineligible for the '+contest.prize+'.'
      : 'Eligible for the leaderboard and the '+contest.prize+'.';
    tools.replaceChildren(button(contest.excluded?'Restore eligibility':'Exclude from contest',confirmChange));
  }
  function confirmChange(){
    state.textContent=contest.excluded?'Restore this member to the leaderboard and gift contest?':
      'Hide this member from the leaderboard and exclude them from the gift? Their project access and reviews will stay the same.';
    const confirm=button(contest.excluded?'Confirm restore':'Confirm exclusion',async()=>{
      tools.replaceChildren();
      state.textContent='Saving…';
      try {
        const result=await save(contest);
        Object.assign(contest,result);
        window.dispatchEvent(new Event('dermlab-eligibility'));
        paint();
      } catch {
        state.textContent='Refresh the profile to check eligibility before trying again.';
        tools.replaceChildren(button('Refresh profile',refresh));
      }
    });
    tools.replaceChildren(confirm,button('Cancel',paint));
    confirm.focus({preventScroll:true});
  }
  card.append(label,state,tools);
  paint();
  return card;
}


// Preview and confirmation are separate requests. The server binds the
// confirmation to this membership and its current set of active votes.
function memberActions(name, project, removed, call, current, onRemoved) {
  const card = el('div', '', 'member-actions');
  card.setAttribute('role','group');
  card.setAttribute('aria-label','Project membership');
  const title = el('strong');
  const note = el('p');
  note.setAttribute('role','status');
  const tools = el('div');
  const content = el('div');
  card.append(title, note, content, tools);
  const valid = () => current() && card.isConnected;
  const votes = n => n.toLocaleString() + (n === 1 ? ' vote' : ' votes');
  function idle(message = '') {
    title.textContent = 'Project membership';
    note.textContent = message;
    content.replaceChildren();
    tools.replaceChildren();
    if (!removed) tools.append(button('Remove from project', () => prepare(true)));
    tools.append(button('Invalidate votes', () => prepare(false)));
  }
  function busy(text) {
    content.replaceChildren();
    tools.replaceChildren();
    note.textContent = text;
  }
  function failed(error, removing) {
    if (!valid()) return;
    if ([401,403,404].includes(error.status)) {
      title.textContent = 'Action unavailable';
      busy('Close this profile and check your permissions.');
      return;
    }
    busy(error.status === 409 ? 'Membership or votes changed. Check the latest details before continuing.' :
      'Couldn’t verify the result. Check the current status before trying again.');
    tools.append(button('Check status', () => prepare(removing)), button('Back', () => idle()));
  }
  async function run(job) {
    title.textContent = 'Invalidating votes';
    try {
      while (valid() && !job.finished) {
        busy(job.invalidated.toLocaleString() + ' of ' + votes(job.total) + ' invalidated. Keep this window open to finish.');
        job = await call({action:'advanceInvalidation', requestId:job.requestId, step:job.step});
      }
      if (!valid()) return;
      window.dispatchEvent(new Event('dermlab-eligibility'));
      idle(votes(job.invalidated) + ' invalidated. ' + job.reopened.toLocaleString() +
        (job.reopened === 1 ? ' photo reopened.' : ' photos reopened.') +
        (job.detached ? ' ' + votes(job.detached) + ' kept for credit only.' : ''));
    } catch (error) { failed(error, false); }
  }
  async function prepare(removing) {
    if (!valid()) return;
    title.textContent = removing ? 'Remove from project' : 'Invalidate votes';
    busy('Checking membership and votes…');
    try {
      const plan = await call({action:'memberPreview'});
      if (!valid()) return;
      if (plan.job) {
        title.textContent = 'Unfinished vote correction';
        note.textContent = plan.job.invalidated.toLocaleString() + ' of ' + votes(plan.job.total) +
          ' by ' + name + ' invalidated. Resume to finish updating this project.';
        tools.append(button('Resume invalidation', () => run(plan.job)), button('Back', () => idle()));
        return;
      }
      if (plan.status === 'revoked' && !removed) return onRemoved();
      if (removed && plan.status !== 'revoked') return failed({status:403});
      if (!removing && !plan.total) return idle(name + ' has no active votes in this project.');
      title.textContent = removing ? 'Remove ' + name + '?' : 'Invalidate ' + votes(plan.total) + ' by ' + name + '?';
      note.textContent = removing ?
        'They’ll lose access to ' + project + ' immediately. Their account, other projects and existing votes will stay intact.' :
        'This removes their votes and points across all batches of ' + project +
        '. Photos that lose consensus return to review. ' +
        (removed ? 'They’ll stay removed.' : 'Their access stays the same.') + ' This can’t be undone.';
      const label = el('label', 'Reason for the audit log');
      const reason = el('textarea');
      reason.required = true;
      reason.maxLength = 300;
      reason.rows = 2;
      reason.autocomplete = 'off';
      label.append(reason);
      content.append(label);
      const confirm = button(removing ? 'Confirm removal' : 'Invalidate ' + votes(plan.total), async () => {
        if (!valid() || confirm.disabled || !reason.value.trim()) return;
        confirm.disabled = true;
        busy(removing ? 'Removing member…' : 'Starting correction…');
        try {
          const result = await call({
            action: removing ? 'removeMember' : 'startInvalidation', requestId:crypto.randomUUID(),
            preview: plan.preview, reason: reason.value.trim(),
          });
          if (!valid()) return;
          if (removing) {
            if (!result.removed) throw Error();
            onRemoved();
          } else await run(result);
        } catch (error) { failed(error, removing); }
      }, 'member-confirm');
      confirm.disabled = true;
      reason.oninput = () => { confirm.disabled = !reason.value.trim(); };
      tools.append(button('Cancel', () => idle()), confirm);
      reason.focus({preventScroll:true});
      tools.scrollIntoView({block:'nearest'});
    } catch (error) { failed(error, removing); }
  }
  idle();
  return card;
}

function details(person, site = false) {
  const result = el('div', '', 'member-details');
  const header = el('div', '', 'member-heading');
  const summary = el('div');
  const name = el('h2', fullName(person));
  name.id = 'member-name';
  const current = role(person.role, person.other);
  const approved = role(person.approvedRole, person.approvedOther);
  summary.append(name, el('p', current || 'Member'));
  if (Object.hasOwn(person,'lastActive')) summary.lastElementChild.append(onlineBadge(person));
  header.append(portrait(person), summary);
  const fields = el('dl');
  function add(label, value) {
    const pair = el('div');
    pair.append(el('dt',label), el('dd',value || 'Not provided'));
    fields.append(pair);
  }
  add('Institution', person.institution);
  if (['resident','attending'].includes(person.role)) add('Specialty', person.specialty);
  if(!site) add('Phone number', displayPhone(person.phone));
  if(site || Object.hasOwn(person, 'lastActive')) {
    add(person.profileUpdate ? 'Profile updated' : 'Last active',
      person.lastActive ? timeFormat.format(new Date(person.lastActive)) : 'No activity recorded');
    fields.lastElementChild.className = 'last-activity';
  }
  add('Location', locationLabel(person));
  if(!site) add('Application email', person.applicationEmail);
  if (person.institutionalEmail) add('Institutional email', person.institutionalEmail);
  if (person.graduationYear) {
    const month = person.graduationMonth;
    const date = month >= 1 && month <= 12
      ? new Date(2000, month-1).toLocaleString('en-US', {month:'long'}) + ' ' : '';
    add('Graduation', date + person.graduationYear);
  }
  if (approved && approved !== current) add('Role at approval', approved);
  if (person.joinedAt) add('Member since', new Date(person.joinedAt).toLocaleDateString('en-US', {dateStyle:'long'}));
  result.append(header, fields);
  return result;
}

// A single active page belongs to the selected site member. Only request
// activity after the operator opens it, and discard it when they leave.
function activityHistory(panel, read, signal, current, denied, unavailable) {
  const fields = panel.querySelector('dl');
  const tabs = el('div', '', 'member-tabs');
  tabs.setAttribute('role', 'group');
  tabs.setAttribute('aria-label', 'Member details');
  const profile = button('Profile', () => switchTo(false));
  const history = button('Activity history', () => switchTo(true));
  tabs.append(profile, history);
  const view = el('section', '', 'member-history');
  view.setAttribute('aria-label', 'Member activity history');
  const filters = el('div', '', 'history-filters');
  const type = el('select');
  for (const [id,title] of [
    ['all','All activity'], ['signins','Sign-ins'], ['reviews','Photo reviews'],
    ['account','Account'], ['projects','Projects'], ['admin','Project admin'], ['announcements','Batch emails'], ['directory','Site directory'],
  ]) type.add(new Option(title,id));
  const category = el('label','Activity type');
  category.append(type);
  const date = el('input');
  date.type = 'date';
  date.min = '1970-01-02';
  date.max = '9999-12-30';
  const day = el('label','Date');
  day.append(date);
  const reset = button('Clear filters', () => {
    type.value = 'all';
    date.value = '';
    refresh();
  });
  const reload = button('Refresh', refresh);
  filters.append(category,day);
  const status = el('div', '', 'history-state');
  status.setAttribute('role','status');
  const tools = el('div','','history-tools');
  tools.append(status,reset,reload);
  const list = el('ol','','history-list');
  const pages = el('div','','member-bar history-pages');
  const newer = button('← Newer', () => load(cursors.slice(0,-1)));
  const older = button('Older →', () => load([...cursors,next]));
  pages.append(newer,older);
  view.append(filters,tools,list,pages);
  fields.before(tabs);
  panel.append(view);

  const dates = new Intl.DateTimeFormat('en-US',{dateStyle:'medium'});
  const clock = new Intl.DateTimeFormat('en-US',{timeStyle:'medium'});
  const sources = {firebase:'Verified sign-in',browser:'Browser',service:'Server'};
  const devices = new Map([
    ['computer','Computer'], ['iphone','iPhone'], ['android','Android'], ['other','Other'],
  ]);
  let pending, next, cursors;
  function draw(events) {
    const content = document.createDocumentFragment();
    let previous;
    for (const event of events) {
      const at = new Date(event.at);
      const stamp = dates.format(at);
      const item = el('li');
      if (stamp !== previous) {
        item.append(el('h3',stamp));
        previous = stamp;
      }
      const line = el('div','','history-line');
      const time = el('time', clock.format(at));
      time.dateTime = at.toISOString();
      const text = el('div');
      const project = event.project === 'derm1m-review' ? 'Derm1M Review' : event.project;
      const meta = [project, event.commented && 'With comment', sources[event.source]].filter(Boolean);
      text.append(el('strong',event.label), el('small',meta.join(' · ')));
      const stampGroup = el('div','','history-stamp');
      const label = devices.get(event.device);
      const device = el('span',label || 'Unknown', 'history-device');
      if (label) {
        device.title = event.device === 'computer' ? 'Estimated device · Laptop or desktop' : 'Estimated device · ' + label;
      } else {
        device.title = 'Device not recorded';
        device.classList.add('unrecorded');
      }
      stampGroup.append(time,device);
      line.append(text,stampGroup);
      item.append(line);
      content.append(item);
    }
    list.replaceChildren(content);
  }
  function refresh() { return load([undefined]); }
  async function load(trail) {
    pending?.abort();
    if (!current() || view.hidden) return;
    const controller = pending = new AbortController();
    const active = () => current() && !controller.signal.aborted;
    const input = {activity:type.value,after:trail.at(-1)};
    if (date.value) {
      const start = new Date(date.value + 'T00:00:00');
      input.from = start.getTime();
      start.setDate(start.getDate()+1);
      input.until = start.getTime();
    }
    panel.closest('dialog').scrollTop = 0;
    reset.hidden = type.value === 'all' && !date.value;
    reload.textContent = 'Refresh';
    reload.disabled = true;
    list.replaceChildren();
    pages.hidden = true;
    status.textContent = 'Loading activity…';
    try {
      const data = await read(input,AbortSignal.any([signal,controller.signal]));
      if (!active()) return;
      draw(data.events);
      next = data.next;
      cursors = trail;
      newer.disabled = trail.length === 1;
      older.disabled = !next;
      pages.hidden = !next && newer.disabled;
      status.textContent = data.events.length ? 'Page ' + trail.length + ' · Local time' :
        reset.hidden ? 'No activity recorded yet.' : 'No matching activity.';
    } catch (error) {
      if (!active()) return;
      if ([401,403].includes(error.status)) return denied();
      if (error.status === 404) return unavailable();
      status.textContent = 'Could not load activity.';
      reload.textContent = 'Try again';
      reload.onclick = () => load(trail);
      return;
    } finally {
      if (active()) reload.disabled = false;
    }
    reload.onclick = refresh;
  }
  function switchTo(show) {
    pending?.abort();
    profile.setAttribute('aria-pressed',String(!show));
    history.setAttribute('aria-pressed',String(show));
    fields.hidden = show;
    for (const card of panel.querySelectorAll('.contest-access,.member-actions,.member-tiers')) card.hidden = show;
    view.hidden = !show;
    list.replaceChildren();
    if (show) refresh();
  }
  date.onchange = type.onchange = refresh;
  switchTo(false);
}

export function memberDirectory(api, viewer, canBrowse = () => false, canModerate = () => false, openDirect) {
  const canManage = id => canModerate() && !!viewer() && viewer().uid !== id;
  const dialog = el('dialog');
  dialog.id = 'members-dialog';
  dialog.setAttribute('aria-label', 'Project members');
  document.body.append(dialog);
  let session, stop, detail;
  function leaveProfile() {
    stop?.();
    stop = null;
    detail?.abort();
    detail = null;
  }
  function close() {
    leaveProfile();
    session?.abort();
    session = null;
    if (dialog.open) dialog.close();
    dialog.replaceChildren();
  }
  dialog.oncancel = event => { event.preventDefault(); close(); };
  window.addEventListener('pagehide', close);

  function open(project, selected, removedName, initial) {
    close();
    const site = project === null;
    const user = viewer();
    const activityAllowed = canBrowse();
    if (!user || (site && !activityAllowed)) return;
    dialog.setAttribute('aria-label',site ? 'All site members' : 'Project members');
    const {signal} = session = new AbortController();
    const active = () => !signal.aborted && viewer()?.uid === user.uid && (!activityAllowed || canBrowse());
    const read = (fields, cancel) => site
      ? request(user,fields,cancel,siteEndpoint)
      : request(user,{project:project.id,...fields},cancel);
    const bar = el('div', '', 'member-bar');
    const title = el('h2',site?'All members':'Members');
    const count = el('span', '', 'member-count');
    count.setAttribute('aria-live', 'polite');
    title.append(count);
    let onlineOnly = false, syncing = false, stale = false, selectedPerson;
    const online = button('', () => {
      onlineOnly = !onlineOnly;
      drawFlow();
      paint();
    }, 'online-filter');
    online.title = presenceHint;
    online.setAttribute('aria-pressed','false');
    online.hidden = true;
    if (activityAllowed) title.append(online);
    const type = el('select', '', 'member-type');
    type.setAttribute('aria-label', 'Filter by user type');
    type.add(new Option('All user types', ''));
    for (const [key, label] of Object.entries(types)) type.add(new Option(label, key));
    const heading = el('div', '', 'member-filters');
    const residence = el('select', '', 'member-location');
    residence.setAttribute('aria-label', 'Filter by location');
    for (const [key,label] of [['','All locations'],['us','US'],['non-us','Non-US'],['unknown','Unknown']])
      residence.add(new Option(label,key));
    const filters = el('div', '', 'member-selects');
    filters.append(type, residence);
    heading.append(title, filters);
    const search = el('input');
    search.type = 'search';
    search.autocomplete = 'off';
    search.placeholder = site ? 'Search by name or location' : 'Search by name or institution';
    const sort = memberOrder(site ? 'Sort site members' : 'Sort project members', { activity:activityAllowed, site, initial });
    const label = el('label', 'Sort by', 'member-order');
    label.append(sort);
    search.setAttribute('aria-label',site ? 'Search by name, location, role or institution' : 'Search by name, role or institution');
    const state = el('p','','member-state');
    state.setAttribute('role','status');
    const list = el('div','','member-list');
    const retry = button('Try again', () => load());
    const refresh = button('Refresh', () => open(project, undefined, undefined, sort.value));
    const tools = el('div','','member-bar member-footer');
    tools.append(refresh, retry);
    const directory = el('section');
    const flow = el('section', '', 'member-flow');
    flow.setAttribute('aria-label', 'Onboarding and reviews');
    flow.hidden = true;
    const email = button('', null, 'member-email-open');
    email.hidden = true;
    directory.append(heading,flow,email,search,label,state,list,tools);
    const profile = el('section');
    profile.hidden = true;
    const back = button('← Members', returnToList);
    const projectName = el('span', site?'DermLab directory':project.name,'eyebrow');
    const exit = button('Close', close);
    bar.append(projectName, exit);
    dialog.replaceChildren(bar, directory, profile);
    dialog.showModal();
    let cursor, loading=false, failed=false, focusRow, scrollTop=0;
    const entries = new Map();
    let tracked = false, canEmail = false;
    let stage;
    const matchesFilters = item => (!onlineOnly || item.online) && (!type.value || item.role === type.value) &&
      (!residence.value || item.residence === residence.value);
    function drawFlow() {
      if (!tracked || cursor || failed) return;
      memberFlow(flow, [...entries.values()].filter(matchesFilters), selection => {
        stage = selection;
        paint();
      }, stage);
    }
    function compose(rows) {
      if (!active() || !canEmail || !tracked || !rows.length || directory.hidden) return;
      const previous = dialog.scrollTop;
      const filters = [
        stage?.title, type.value && type.selectedOptions[0].label,
        residence.value && residence.selectedOptions[0].label,
        onlineOnly && 'Online', search.value.trim() && '“' + search.value.trim() + '”',
      ].filter(Boolean);
      directory.hidden = true;
      const editor = el('section', '', 'member-email');
      dialog.append(editor);
      dialog.scrollTop = 0;
      composeMemberEmail({
        editor, dialog, el, button,
        people:rows.map(person => ({id:person.id, name:fullName(person)})),
        label:filters.join(' · ') || 'All approved members', group:stage?.group || {},
        call:fields=>read(fields,signal), current:()=>active() && editor.isConnected, close,
        done:()=>{
          editor.remove();
          directory.hidden = false;
          drawFlow();
          paint();
          dialog.scrollTop = previous;
          (email.hidden ? search : email).focus({preventScroll:true});
        },
      });
    }
    // Request only recent activity while this directory is visible. The
    // directory grant is verified again on every page of each refresh.
    async function syncOnline() {
      if (!active() || document.hidden || syncing || loading || !activityAllowed) return;
      syncing = true;
      try {
        const recent = new Map(), cursors = new Set();
        let after;
        do {
          const result = await request(user,{presence:true,after},signal,siteEndpoint);
          if (!active()) return;
          for (const person of result.online) recent.set(person.id,person.lastActive);
          after = result.next;
          if (cursors.has(after)) throw Error();
          cursors.add(after);
        } while (after);
        stale = false;
        for (const item of entries.values()) {
          const last = recent.get(item.id);
          item.online = !!last;
          item.badge.hidden = !last;
          if (last && last >= item.active) {
            item.active = last;
            item.seen.textContent = when({lastActive:last});
          }
        }
        if (selectedPerson) {
          const last = recent.get(selectedPerson.id);
          const badge = profile.querySelector('.online-badge');
          if (badge) badge.hidden = !last;
          if (badge && last) {
            profile.querySelector('.last-activity dt').textContent = 'Last active';
            profile.querySelector('.last-activity dd').textContent = timeFormat.format(new Date(last));
          }
        }
      } catch (error) {
        if (!active()) return;
        if ([401,403].includes(error.status)) return close();
        stale = true;
        onlineOnly = false;
        for (const badge of dialog.querySelectorAll('.online-badge')) badge.hidden = true;
      } finally {
        syncing = false;
      }
      if (active() && !directory.hidden) {
        if (onlineOnly || stale) drawFlow();
        paint();
      }
    }
    if (activityAllowed) {
      const pulse = setInterval(syncOnline,30000);
      signal.addEventListener('abort',()=>clearInterval(pulse),{once:true});
      document.addEventListener('visibilitychange',syncOnline,{signal});
    }
    function returnToList() {
      leaveProfile();
      selectedPerson = null;
      profile.replaceChildren();
      profile.hidden = true;
      directory.hidden = false;
      back.replaceWith(projectName);
      drawFlow();
      paint();
      dialog.scrollTop = scrollTop;
      (focusRow?.isConnected ? focusRow : search).focus({preventScroll:true});
    }
    function show(id, row) {
      if (!active()) return;
      leaveProfile();
      const controller = detail = new AbortController();
      const current = () => active() && !controller.signal.aborted;
      if (!directory.hidden && !selected) {
        scrollTop = dialog.scrollTop;
        focusRow = row;
        projectName.replaceWith(back);
      }
      directory.hidden = true;
      profile.hidden = false;
      const note = el('p','Loading profile…','member-state');
      note.setAttribute('role','status');
      profile.replaceChildren(note);
      dialog.scrollTop = 0;
      (selected ? exit : back).focus();
      function unavailable() {
        if (!current()) return;
        leaveProfile();
        entries.delete(id);
        drawFlow();
        profile.replaceChildren(el('p','This member is no longer available.','member-state'));
      }
      function actions(name, removed = false) {
        return memberActions(name, project.name, removed, async fields => {
          if (!current() || !canManage(id)) throw Error();
          return read({member:id, ...fields},controller.signal);
        }, () => current() && canManage(id), () => removedProfile(name));
      }
      function removedProfile(name) {
        if (!current() || !canManage(id)) return unavailable();
        stop?.();
        stop = null;
        entries.delete(id);
        drawFlow();
        profile.replaceChildren(el('h2',name),el('p','Removed from '+project.name+'.','member-state'),actions(name,true));
        dialog.scrollTop = 0;
        window.dispatchEvent(new Event('dermlab-eligibility'));
      }
      if (removedName && !site) return removedProfile(removedName);
      let memberName;
      if (!site) stop = api.watchApplication(project.id, id, data => {
        if (data?.status === 'revoked' && memberName && canManage(id)) return removedProfile(memberName);
        if (data?.status !== 'accepted' || data.revokedAt) unavailable();
      }, unavailable);
      read({member:id}, controller.signal).then(person => {
        if (!current()) return;
        if (person.id !== id) return unavailable();
        selectedPerson = person;
        const panel=details(person,site);
        memberName = fullName(person);
        if (openDirect && id !== user.uid) {
          const message = button('Message', () => {
            if (current()) openDirect(user.uid, { id, firstName:person.firstName, lastName:person.lastName }, project);
          }, 'member-message');
          message.setAttribute('aria-haspopup', 'dialog');
          message.prepend(document.querySelector('#open-messages svg').cloneNode(true));
          panel.querySelector('.member-heading').append(message);
        }
        for (const period of person.contests || []) {
          panel.append(contestAccess(period, contest=>{
            if (!current()) throw Error();
            return request(user,{
              action:'setLeaderboardExclusion',admin:true,project:project.id,task:contest.task,period:contest.id,
              member:id,revision:contest.revision,excluded:!contest.excluded,
            },controller.signal,'https://dermlab-review-11533392174.us-central1.run.app/review');
          },()=>show(id,row)));
        }
        if (!site && canManage(id) && !person.protectedMember) panel.append(actions(memberName));
        profile.replaceChildren(panel);
        if (activityAllowed) activityHistory(panel, (filters, cancel) => read({member:id,...filters},cancel),
          controller.signal, current, close, unavailable);
        if (!site && activityAllowed && person.feedbackAccess) panel.querySelector('dl').before(feedbackSettings({
          settings:person.feedbackAccess, user, project:project.id, member:id, name:memberName,
          save:fields=>read({member:id,...fields},controller.signal), refresh:()=>show(id,row),
          current, signal:controller.signal, denied:()=>show(id,row),
        }));
        if (!site && person.tierAccess) panel.querySelector('dl').before(reviewTiers(
          person.tierAccess, fields => read({member:id,...fields},controller.signal),
          () => show(id,row), current,
        ));
      }).catch(error => {
        if (!current()) return;
        if (site && [401,403].includes(error.status)) return close();
        if ([401,403,404].includes(error.status)) return unavailable();
        profile.replaceChildren(el('p','Could not load the profile.','member-state'), button('Try again',()=>show(id,row)));
      });
    }
    function paint() {
      refresh.disabled = loading;
      retry.hidden = !failed;
      email.hidden = true;
      email.onclick = null;
      // A page follows document IDs. It cannot establish the first name or newest acceptance.
      if (loading || failed) {
        state.textContent = failed ? 'Could not load members. Try again.' : 'Loading members…';
        return;
      }
      const query = normalized(search.value.trim());
      const filtering = !!(query || type.value || residence.value || stage || onlineOnly);
      if (activityAllowed) {
        online.hidden = false;
        const total = [...entries.values()].filter(item=>item.online).length;
        online.textContent = stale ? 'Status unavailable' : total + ' online';
        online.disabled = stale;
        online.setAttribute('aria-pressed',String(onlineOnly));
      }
      const rows = [...entries.values()]
        .filter(item => matchesFilters(item) && (!stage || stage.test(item)) && item.match.includes(query))
        .sort(compareMembers(sort.value));
      if (tracked && canEmail && rows.length) {
        email.hidden = false;
        email.textContent = (filtering ? 'Email selected members' : 'Email all members') + ' (' + rows.length.toLocaleString() + ')';
        email.onclick = () => compose(rows);
      }
      list.classList.toggle('by-acceptance', sort.value === 'newest' || sort.value === 'oldest');
      if (list.children.length !== rows.length || rows.some((item,i)=>item.row !== list.children[i])) {
        const focused = list.contains(document.activeElement) && document.activeElement;
        list.replaceChildren(...rows.map(item=>item.row));
        if (focused?.isConnected) focused.focus({preventScroll:true});
      }
      count.textContent = rows.length !== entries.size ? rows.length + ' of ' + entries.size : entries.size;
      state.textContent = rows.length ? '' : filtering ? 'No matching members.' :
        site ? 'No members yet.' : 'No approved members yet.';
    }
    async function load() {
      if (!active() || loading) return;
      loading = true;
      failed = false;
      paint();
      try {
        const result = await read({after:cursor}, signal);
        if (!active()) return;
        tracked = !site && result.tracking === true;
        if (!cursor) canEmail = tracked && result.canEmailMembers === true;
        for (const person of result.members) {
          const name = fullName(person);
          const subtitle = [role(person.role,person.other),person.institution].filter(Boolean).join(' · ');
          const row = button('', () => show(person.id,row), 'member-row');
          row.setAttribute('aria-label', 'View profile for ' + name);
          const copy = el('span');
          copy.append(el('strong',name),el('small',subtitle));
          const location=site?locationLabel(person):'';
          const regionName=site?region(person):'';
          if(site) copy.append(el('small',location || 'Location not provided'));
          else copy.append(el('small', acceptanceLabel(person.joinedAt), 'member-accepted'));
          let badge, seen;
          if(activityAllowed) {
            badge = onlineBadge(person);
            seen = el('small',when(person),'member-seen');
            copy.firstElementChild.after(badge);
            copy.append(seen);
          }
          const { onboarded, reviewed } = person;
          if (tracked) copy.append(el('small', (onboarded ? 'Onboarded' : 'Needs onboarding') +
            (reviewed ? ' · Started reviewing' : ' · No reviews'), 'member-seen'));
          row.append(portrait(person),copy);
          const domestic = site ? (countries.includes(person.country) ? person.country === 'US' : null) : person.inUS;
          const area = domestic === true ? 'us' : domestic === false ? 'non-us' : 'unknown';
          const { id, firstName, lastName, joinedAt } = person;
          entries.set(id, {row, id, badge, seen, online:!!person.online, firstName, lastName, joinedAt, residence:area, role:person.role, onboarded, reviewed, region:regionName,
            active:person.lastActive||0,match:normalized([name,subtitle,location,regionName].join(' '))});
        }
        cursor = result.next || undefined;
      } catch (error) {
        if (!active()) return;
        if ([401,403].includes(error.status)) return close();
        failed = true;
      } finally {
        loading = false;
        if (active()) {
          if (cursor && !failed) void load();
          else {
            drawFlow();
            paint();
          }
        }
      }
    }
    sort.onchange=paint;
    type.onchange = residence.onchange = () => {
      drawFlow();
      paint();
    };
    search.oninput = paint;
    if (selected) show(selected);
    else load();
  }
  return {
    open, close, canManage,
    async portraits(project, ids, signal) {
      const user = viewer();
      if (!user || !ids.length) return [];
      const result = await request(user, {project, portraits:ids}, signal);
      return viewer()?.uid === user.uid ? result.portraits : [];
    },
  };
}
