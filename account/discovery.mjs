import { projectPath } from './project-routes.mjs?v=1';
import { releaseAlerts, reviewBadge } from './release-alerts.mjs?v=3';
import { inviteCode, invitation, welcome } from './invites.mjs?v=3';
import { showGuestLeaderboard, showLeaderboard } from './leaderboard.mjs?v=15';
import { openFeedback } from './feedback.mjs?v=6';
import { showContributions } from './contributions.mjs?v=1';
import { reviewPath, screening } from './review-link.mjs?v=3';
import { audiences, scheduleLabel, projectCopy, synopsisCopy } from './project-details.mjs?v=18';
import { plainCopy } from './markdown.mjs?v=12';

import { audience, describe, eligibleType, completeQualification } from './qualification.mjs?v=19';
const outcomes = { pending: 'Pending review', accepted: 'Member', rejected: 'Not accepted', revoked: 'Membership ended' };
const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
};
function button(text, fn, className = 'primary') {
  const b = el('button', text, className);
  b.type = 'button';
  b.onclick = fn;
  return b;
}
function link(text, href, className = 'text') {
  const a = el('a', text, className);
  a.href = href;
  return a;
}
function eligible(p) {
  return (!p.outcome || p.outcome === 'rejected') && !p.reviewer &&
    p.applicationMethod !== 'closed' && (p.invited || (p.privacy !== 'private' && p.applicationMethod === 'apply'));
}
function intake(p) {
  return p.applicationMethod === 'closed' ? 'Applications closed' :
    eligible(p) ? 'Applications open' : 'Invitation only';
}
function row(p) {
  const item = p.unavailable ? el('div', '', 'project-link') : link('', projectPath(p.id), 'project-link');
  const badges = [p.reviewer && 'Reviewer', outcomes[p.outcome], p.invited && !p.outcome && 'Invited'].filter(Boolean);
  const top = el('div', '', 'card-top');
  const labels = badges.length ? badges : [intake(p)];
  for (const label of labels) {
    const tone = ['Applications open', 'Member'].includes(label) ? 'positive' :
      ['Pending review', 'Invited', 'Reviewer'].includes(label) ? 'accent' : 'neutral';
    top.append(el('span', label, 'chip ' + tone));
  }
  if (!p.unavailable) {
    const arrow = el('span', '↗', 'card-arrow');
    arrow.setAttribute('aria-hidden', 'true');
    top.append(arrow);
  }
  const caption = el('small', '', 'project-caption');
  if (p.unavailable) caption.textContent = 'Project unavailable';
  else if (p.synopsis) {
    caption.classList.add('project-synopsis');
    caption.append(synopsisCopy(p.synopsis, true));
  } else caption.textContent = plainCopy(p.description);
  item.append(top, el('strong', p.name), caption);
  if (!p.unavailable && p.outcome === 'pending' && !p.reviewer) {
    item.append(el('small', p.needsUpdate ? 'Open your application to check your role.' :
      'Application received. No further action is needed.', 'receipt-summary'));
  } else if (!p.unavailable && !p.outcome && p.applicationMethod !== 'closed' && audience(p))
    item.append(el('small', 'Eligible · ' + audience(p), 'eligible-list'));
  if (p.startDate && !p.unavailable) item.append(el('span', scheduleLabel(p), 'card-date'));
  return item;
}

// Resolve only this account's references. The index alone never grants project access.
async function activity(api, uid, current) {
  const byId = new Map();
  const groups = ['projectApplications', 'projectInvitations', 'projectReviews'];
  await Promise.all(groups.map(async group => {
    let cursor;
    do {
      const { docs } = await api.activity(uid, group, cursor);
      if (!current()) return;
      for (const doc of docs) {
        if (!byId.has(doc.id)) byId.set(doc.id, { id: doc.id });
        byId.get(doc.id)[group] = doc.data();
      }
      cursor = docs.length === 50 && docs.at(-1);
    } while (cursor);
  }));
  const entries = [...byId.values()];
  const results = [];
  for (let i = 0; current() && i < entries.length; i += 10) {
    const batch = await Promise.all(entries.slice(i, i + 10).map(async entry => {
      const { id, projectApplications, projectInvitations, projectReviews } = entry;
      const application = projectApplications && (await api.getApplication(id, uid)).data();
      const outcome = application?.status;
      let project;
      try {
        project = (await api.get(id)).data();
      } catch (error) {
        if (error.code !== 'permission-denied') throw error;
      }
      if (project?.status !== 'active') {
        return outcome && { id, outcome, name: projectApplications.name, unavailable: true };
      }
      return { ...project, id, outcome, invited: !!projectInvitations, reviewer: !!projectReviews,
        needsUpdate: outcome === 'pending' && !completeQualification(application.qualification) };
    }));
    results.push(...batch.filter(Boolean));
  }
  return results;
}

function menu(title, choices, selected) {
  const label = el('label', title, 'browse-menu');
  const select = el('select');
  select.setAttribute('aria-label', title + ' projects');
  for (const [value, text] of Object.entries(choices)) select.add(new Option(text, value));
  if (selected) select.value = selected;
  label.append(select);
  return select;
}

function byStart(a, b, descending) {
  if (!a.startDate || !b.startDate) return Number(!a.startDate) - Number(!b.startDate);
  const time = p => p.startDate.toMillis?.() ?? new Date(p.startDate).getTime();
  return descending ? time(b) - time(a) : time(a) - time(b);
}

function browse(host, mine, signedIn, searchState, api, current) {
  const searchText = new WeakMap();
  const memberships = new Set();
  const options = [];
  if (signedIn) {
    const joined = el('div', '', 'project-grid');
    for (const item of mine) {
      memberships.add(item.id);
      if (item.invited && !item.outcome && !item.reviewer) options.push(item);
      else joined.append(row(item));
    }
    if (joined.childElementCount) host.append(joined);
    else host.append(el('p', 'You haven’t joined or applied to any projects yet.', 'empty-projects'));
  }
  const head = el('div', '', 'browse-heading');
  if (signedIn) head.append(el('h2', 'Explore projects'));
  const filter = menu('Filter', {
    all: 'All projects', open: 'Open to apply', invite: 'Invitation only', closed: 'Closed',
  }, searchState.filter);
  const sort = menu('Sort', {
    suggested: 'Suggested', name: 'Alphabetical', newest: 'Start date ↓', oldest: 'Start date ↑',
  }, searchState.sort);
  sort.querySelector('[value=newest]').setAttribute('aria-label', 'Start date, newest first');
  sort.querySelector('[value=oldest]').setAttribute('aria-label', 'Start date, oldest first');
  const label = el('label', '', 'project-search');
  label.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>';
  const search = el('input');
  search.type = 'search';
  search.placeholder = 'Search projects by name or topic';
  search.setAttribute('aria-label', 'Search projects');
  search.value = searchState.query || '';
  label.append(search);
  const results = el('div', '', 'project-grid');
  const note = el('p', '', 'results-note');
  note.setAttribute('role', 'status');
  const more = button('Show more projects', () => { count += 10; paint(); }, 'text');
  let count = 10;
  let complete = false;
  let cursor;
  let loading = false;
  let failed = false;
  const retry = button('Try again', load, 'text');
  async function load() {
    if (loading || complete || !current()) return;
    failed = false;
    retry.hidden = true;
    loading = true;
    try {
      const { docs } = await api.discover(cursor, signedIn);
      if (!current()) return;
      for (const doc of docs) {
        if (!memberships.has(doc.id)) {
          options.push({ ...doc.data(), id: doc.id });
          memberships.add(doc.id);
        }
      }
      complete = docs.length < 50;
      cursor = docs.at(-1);
    } catch {
      failed = true;
    }
    loading = false;
    if (current()) paint();
  }
  const rank = p => p.invited ? 0 : eligible(p) ? 1 : 2;
  function paint() {
    const words = search.value.trim().toLowerCase().split(/\s+/);
    const hits = options.filter(p => {
      if (words[0] && !searchText.has(p)) {
        searchText.set(p, [p.name, plainCopy(p.synopsis || ''), plainCopy(p.description), p.type].join(' ').toLowerCase());
      }
      const text = searchText.get(p) || '';
      const matches = filter.value === 'all' || (filter.value === 'open' && eligible(p)) ||
        (filter.value === 'closed' && p.applicationMethod === 'closed') ||
        (filter.value === 'invite' && p.applicationMethod === 'invite_only');
      return matches && words.every(word => text.includes(word));
    });
    hits.sort((a, b) => {
      const alphabetical = a.name.localeCompare(b.name, 'en', { sensitivity: 'base', numeric: true });
      if (sort.value === 'name') return alphabetical;
      if (sort.value === 'oldest' || sort.value === 'newest') {
        return byStart(a, b, sort.value === 'newest') || alphabetical;
      }
      return rank(a) - rank(b) || alphabetical;
    });
    results.replaceChildren(...hits.slice(0, count).map(row));
    more.hidden = hits.length <= count && complete;
    // Explicit ordering must include matches past the first Firestore page.
    if (!complete && (hits.length < count || sort.value !== 'suggested') && !failed) load();
    more.hidden = more.hidden || loading || failed;
    retry.hidden = !failed;
    note.textContent = failed ? 'Could not load projects.' : loading ? 'Finding projects…' : hits.length ? '' :
      search.value.trim() ? 'No matching projects. Try another search.' :
      filter.value !== 'all' ? 'No projects match this filter.' :
      signedIn ? 'No other projects to explore right now.' : 'No public projects are listed right now.';
  }
  search.oninput = filter.onchange = sort.onchange = () => {
    searchState.query = search.value;
    searchState.filter = filter.value;
    searchState.sort = sort.value;
    count = 10;
    paint();
  };
  const tools = el('div', '', 'search-tools');
  tools.append(label, filter.parentElement, sort.parentElement);
  if (signedIn) host.append(head);
  host.append(tools, results, note, retry, more);
  if (!signedIn) host.append(link('Sign in to see more projects', '/account/#signin'));
  paint();
}

function receipt(box, project, submittedAt, watch) {
  box.classList.add('application-receipt');
  const heading = el('h2', 'Application received!');
  const check = el('span', '', 'receipt-check');
  check.setAttribute('aria-hidden', 'true');
  heading.prepend(check);
  const stamp = el('time');
  const status = el('div', '', 'receipt-status');
  status.append(el('span', 'Pending review', 'chip accent'), stamp);
  const description = el('p', 'You’ve applied to ' + project.name + '. Our team will review your application. No further action is needed.');
  const home = link('View my projects', '/projects/', 'primary');
  box.replaceChildren(heading, description, status, home);
  box.setAttribute('role', 'region');
  box.setAttribute('aria-label', 'Application submitted');
  function showTime(value) {
    const date = value?.toDate?.();
    if (!date || !Number.isFinite(date.getTime())) return;
    stamp.dateTime = date.toISOString();
    stamp.textContent = 'Submitted ' + date.toLocaleString('en-US', {dateStyle:'medium', timeStyle:'short'});
  }
  showTime(submittedAt);
  watch(project.id, application => showTime(application.submittedAt));
}

function application(box, p, account, api, current, watch) {
  const { user, profile } = account;
  const form = el('form', '', 'application-box');
  form.append(el('h2', 'Your application'),
    el('p', 'Review your details, then select “Submit application” to send them to the project team.'),
    el('p', [profile.firstName + ' ' + profile.lastName, profile.institution, user.email, describe(profile.qualification)].join('\n')));
  if (p.referral && !p.outcome)
    form.append(el('p', 'Project admins will see that '+p.referral.name+' invited you.', 'referral-note'));
  const answers = p.questions.map((question, i) => {
    const label = el('label', question);
    const field = el('textarea');
    field.rows = 3;
    field.maxLength = 3000;
    field.required = true;
    field.name = 'answer-' + i;
    label.append(field);
    form.append(label);
    return field;
  });
  const actions = el('div', '', 'actions');
  const submit = el('button', 'Submit application', 'primary');
  submit.type = 'submit';
  const cancel = button('Cancel', () => { form.remove(); box.hidden = false; box.querySelector('button').focus(); }, 'text');
  const error = el('p');
  error.setAttribute('role', 'alert');
  actions.append(submit, cancel);
  form.append(actions, error);
  box.hidden = true;
  box.after(form);
  (answers[0] || submit).focus();
  form.onsubmit = async event => {
    event.preventDefault();
    if (!current() || submit.disabled) return;
    const values = answers.map(input => input.value.trim());
    if (values.some(value => !value)) {
      error.textContent = 'Answer each question before submitting.';
      return;
    }
    error.textContent = '';
    submit.disabled = cancel.disabled = true;
    submit.textContent = 'Submitting…';
    try {
      await api.apply(p.id, user, p.questions, values, profile, p.referral?.code);
      if (!current()) return;
      form.remove();
      box.hidden = false;
      document.getElementById('message').textContent = '';
      receipt(box, p, null, watch);
      box.tabIndex = -1;
      box.focus();
      box.scrollIntoView({ block: 'nearest' });
    } catch {
      if (!current()) return;
      error.textContent = 'Could not submit. Your profile, the questions or eligibility may have changed. Refresh the page or try again.';
      submit.textContent = 'Submit application';
      submit.disabled = cancel.disabled = false;
    }
  };
}

async function landing(api, id, account, host, current, title, signIn, openReview, watch, members, badges) {
  const uid = account?.user.uid;
  const [snapshot, submission, directInvitation, review, referral] = await Promise.all([
    api.get(id), uid && api.getApplication(id, uid), uid && api.invited(id, uid), uid && api.reviewing(id, uid), invitation(id),
  ]);
  if (!current()) return;
  const p = { ...snapshot.data(), id, outcome: submission?.data()?.status,
    invited: directInvitation?.exists(), reviewer: review?.exists(), referral };
  if (p.status !== 'active' || (p.privacy === 'private' && !account?.admin && !p.invited && !p.reviewer && p.outcome !== 'accepted')) {
    throw new Error('Unavailable');
  }
  title(p.name);
  const box = el('div', '', 'application-box');
  box.append(el('h2', outcomes[p.outcome] || (p.reviewer ? 'Reviewer' : intake(p))));
  const legacy = p.outcome === 'pending' && !completeQualification(submission.data().qualification);
  if (p.reviewer) {
    box.append(button('Review applications', () => openReview(p)));
  } else if (p.outcome === 'pending' && !legacy) {
    receipt(box, p, submission.data().submittedAt, watch);
  } else if ((legacy && eligible({...p, outcome:null})) || eligible(p)) {
    box.append(el('p', 'Eligible applicants · ' + audience(p)));
    if (legacy) box.append(el('p', 'Update your application with your current role before review.'));
    if (account && !eligibleType(p, account.profile.qualification)) {
      box.append(el('p', 'Your current user type is outside this project’s eligibility criteria.'));
    } else {
      if (!legacy && !p.outcome) box.append(el('p', account ? 'You haven’t applied yet. Review your details and send them to the project team for approval.' :
        'Already approved? Use the Google account you applied with. New applications require approval.'));
      box.append(account ? button(legacy ? 'Update application' : p.outcome ? 'Apply again' : 'Join Project',
        () => application(box, p, account, api, current, watch)) : button('Login to join project', signIn));
    }
  } else if (p.outcome === 'rejected') box.append(el('p', 'Reapplication is currently unavailable.'));
  if (p.id === 'derm1m-review' && p.outcome === 'accepted') {
    box.append(link('Start Reviewing', reviewPath(), 'primary start-review'));
  }
  const overview = el('div', '', 'project-about');
  const meta = el('div', '', 'project-meta');
  meta.append(el('span', audiences[p.privacy], 'chip'), el('span', scheduleLabel(p), 'schedule'));
  overview.append(meta);
  if (p.synopsis) overview.append(synopsisCopy(p.synopsis));
  overview.append(projectCopy(p.description, 'project-copy'));
  if (account?.admin) {
    let stopSummary;
    const actions = el('div', '', 'project-actions');
    const details = el('details', '', 'project-info');
    details.append(el('summary', 'Project details'), overview);
    const management = el('section', '', 'project-management');
    management.setAttribute('aria-label', 'Project actions');
    management.append(actions);
    if (p.id === screening.project) {
      const url = reviewPath({ ...screening, mode: 'admin' });
      actions.append(link('Manage photo reviews', url, 'primary manage-review'), link('Browse photos', url + '#photos', 'text'));
      const personal = box.querySelector('a.primary');
      if (personal) {
        personal.classList.replace('primary', 'text');
        actions.append(personal);
      }
      management.classList.add('screening-panel');
      stopSummary = taskSummary(account.user, management, current, true);
    }
    const roster = button('View members', () => members(p), actions.childElementCount ? 'text' : 'primary');
    roster.setAttribute('aria-haspopup','dialog');
    const queue = button('Review applications', () => openReview(p), 'text');
    badges.mark(id, queue);
    actions.append(roster, queue);
    if (!p.reviewer && p.outcome !== 'accepted') details.append(box);
    host.replaceChildren(management, details);
    if (p.id === screening.project) {
      const dispose=showLeaderboard(host,account.user,screening,current,null,member=>members(p,member));
      return ()=>{stopSummary?.();dispose()};
    }
  } else if (p.outcome === 'accepted' || p.reviewer) {
    let stopSummary;
    box.classList.add('joined-project');
    if (p.id === screening.project && p.outcome === 'accepted') {
      box.className = 'joined-project screening-panel';
      box.setAttribute('aria-label', 'Photo review');
      box.setAttribute('role', 'region');
      const actions = el('div', '', 'project-actions');
      const review = box.querySelector('a.primary');
      const tutorial = link('Watch tutorial', reviewPath({ ...screening, mode: 'tutorial' }), 'watch-tutorial');
      tutorial.hidden = true;
      actions.append(review, tutorial);
      const applications = box.querySelector('button');
      if (applications) {
        applications.className = 'text';
        actions.append(applications);
      }
      box.replaceChildren(el('h2', 'Application approved'), actions);
      stopSummary = taskSummary(account.user, box, current, false, tutorial);
    }
    const details = el('details', '', 'project-info');
    details.open = p.outcome === 'accepted';
    details.append(el('summary', 'Project details'), overview);
    host.replaceChildren(box, details);
    if (p.id === screening.project && p.outcome === 'accepted') {
      const hideCompletion = () => {
        stopSummary();
        box.querySelectorAll('.project-completion,.assigned-tiers,.feedback-link').forEach(node=>node.remove());
      };
      const dispose = showLeaderboard(host,account.user,screening,current,
        (changed,failed) => api.watchApplication(id,uid,data => {
          if (data?.status !== 'accepted' || data.revokedAt) hideCompletion();
          changed(data);
        }, () => { hideCompletion(); failed(); }));
      return ()=>{stopSummary();dispose()};
    }
  } else {
    host.replaceChildren(box, overview);
    if (!p.outcome && p.referral) box.before(welcome(p.referral));
    else if (!p.outcome && inviteCode())
      host.prepend(el('p', 'We couldn’t verify this invite. You can still view the project below.', 'invite-welcome'));
    if (!account && p.id === screening.project) return showGuestLeaderboard(box, screening, current, signIn);
  }
}

// A dated, anonymous snapshot. Project visitors never query contributor profiles.
function contributorMaps() {
  const views = [
    {
      name: 'United States', asset: 'us', count: 45, reach: '18 states and Puerto Rico',
      description: 'Pennsylvania 9, West Virginia 8, Illinois and Texas 4 each, Utah 3, Michigan, New Jersey and New York 2 each. ' +
        'California, Connecticut, Florida, Hawaii, Indiana, Louisiana, Massachusetts, Nevada, Ohio, Tennessee and Puerto Rico each have one contributor.',
    },
    {
      name: 'Worldwide', asset: 'world', count: 51, reach: 'five continents',
      description: '44 contributors in U.S. states and one each in Puerto Rico, Australia, Egypt, India, Pakistan, the United Arab Emirates and the United Kingdom.',
    },
  ];
  const section = el('section', '', 'contributor-maps');
  section.setAttribute('aria-label', 'Contributor maps');
  const copy = el('div', '', 'map-copy');
  const date = el('time', 'As of January 1, 2027');
  date.dateTime = '2027-01-01';
  const summaries = el('div', '', 'map-summaries');
  summaries.setAttribute('aria-live', 'polite');
  summaries.setAttribute('aria-atomic', 'true');
  const controls = el('div', '', 'map-switch');
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', 'Map area');
  const full = link('', '', 'map-full');
  full.target = '_blank';
  full.rel = 'noopener noreferrer';
  const view = el('span', 'View full size ↗');
  const key = el('span', '1 contributor', 'map-key');
  const choices = views.map(item => {
    const choice = button(item.name, () => select(item), 'map-choice');
    const heading = el('h2');
    heading.append(el('span', String(item.count)), ' contributors across ', el('em', item.reach));
    controls.append(choice);
    summaries.append(heading);
    return {item, choice, heading};
  });
  function select(item) {
    for (const option of choices) {
      option.choice.setAttribute('aria-pressed', String(option.item === item));
      option.heading.setAttribute('aria-hidden', String(option.item !== item));
    }
    const image = el('img');
    image.alt = item.description;
    image.width = 3200;
    image.height = 2200;
    image.loading = 'lazy';
    image.decoding = 'async';
    image.src = '/assets/derm1m-contributors-' + item.asset + '-' + date.dateTime + '.png';
    full.href = image.src;
    full.setAttribute('aria-label', 'View full size ' + item.name + ' map in a new tab');
    full.setAttribute('aria-description', item.description);
    full.replaceChildren(image, key, view);
  }
  copy.append(controls, summaries, date);
  section.append(copy, full);
  select(views[0]);
  return section;
}

// Account changes invalidate all outstanding reads and application callbacks.
export function discovery(api, signIn, openReview, members, badges) {
  const host = document.getElementById('home');
  let key, generation = 0, pageTitle, searchState = {};
  let stopWatching;
  function title(name) {
    pageTitle = name;
    document.getElementById('title').textContent = name;
    document.title = name + ' · DermLab';
  }
  return async function show(screen, id, account, force = false) {
    const next = [screen, id, account?.user.uid, id && account?.admin, id && inviteCode()].join('/');
    if (!force && next === key) {
      if (pageTitle) title(pageTitle);
      return;
    }
    const token = ++generation;
    const current = () => token === generation;
    stopWatching?.();
    stopWatching = undefined;
    // Only listen to a pending application on its own page. Reload permissions on a decision.
    function watch(project, pending) {
      stopWatching = api.watchApplication(project, account.user.uid, data => {
        if (!current()) return;
        if (data?.status === 'pending') pending(data);
        else show(screen, id, account, true);
      }, () => {
        // Keep the acknowledged submission visible through a connection failure.
        if (current()) host.querySelector('.application-receipt')?.append(el('p', 'Refresh to check for a decision.'));
      });
    }
    key = next;
    pageTitle = '';
    host.replaceChildren();
    host.hidden = !['project', 'directory', 'home'].includes(screen);
    if (host.hidden) { searchState = {}; return; }
    host.append(el('p', id ? 'Loading project…' : 'Loading projects…'));
    try {
      if (id) {
        const dispose = await landing(api, id, account, host, current, title, signIn, openReview, watch, members, badges);
        if (dispose && current()) stopWatching = dispose;
        else dispose?.();
        if (current() && id === screening.project) host.append(contributorMaps());
        return;
      }
      const mine = account ? await activity(api, account.user.uid, current) : [];
      if (!current()) return;
      host.replaceChildren();
      browse(host, mine, !!account, searchState, api, current);
    } catch {
      if (!current()) return;
      const retry = button('Try again', () => show(screen, id, account, true), 'text');
      host.replaceChildren(el('p', id ? 'This project is unavailable or access is restricted.' : 'Could not load projects.'), retry);
      if (id && !account) host.append(button('Sign in', signIn));
    }
  };
}

// Allocate whole display units by largest remainder. Keep enough decimal
// places to show even a single photo in the full inventory.
function stageShares(counts, size) {
  if (!size) return counts.map(() => '—');
  const smallest = Math.min(...counts.filter(Boolean));
  let units = 10000;
  while (smallest * units < size) units *= 10;
  const parts = counts.map(n => Math.floor(n * units / size));
  const remaining = units - parts.reduce((a, b) => a + b, 0);
  const order = counts.map((n, i) => ({ i, remainder: (n * units) % size }))
    .sort((a, b) => b.remainder - a.remainder);
  for (const { i } of order.slice(0, remaining)) parts[i]++;
  return parts.map(value => value / (units / 100) + '%');
}

function stageButton(stage, text, style, description) {
  if (!stage.open) return el('span', text, style);
  const control = button(text, stage.open, style);
  control.setAttribute('aria-label', description);
  control.setAttribute('aria-haspopup', 'dialog');
  return control;
}

function showResults(host, stage, title, read) {
  const dialog = el('dialog', '', 'stage-results');
  dialog.setAttribute('aria-label', title);
  const content = el('div');
  content.setAttribute('role', 'status');
  dialog.append(button('Close', () => dialog.close(), 'contest-close'), el('h2', title), content);
  dialog.onclose = () => dialog.remove();
  dialog.onclick = event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  };
  host.append(dialog);
  dialog.showModal();
  async function load() {
    content.replaceChildren(el('p', 'Loading results…'));
    try {
      const data = await read(stage);
      if (!dialog.open || !dialog.isConnected) return;
      if (data.stage !== stage || !data.counts) throw Error();
      const { yes, no, unsure, excluded } = data.counts;
      const answers = stage === 1
        ? data.counts.byVotes.map((n, i) => [i === 0 ? 'No votes' : i === 1 ? '1 vote' : i + ' votes', n])
        : [['Yes', yes], ['No', no], ['Unsure', unsure]];
      if (excluded) answers.push(['Excluded', excluded]);
      const counts = answers.map(([, n]) => n);
      const total = counts.reduce((a, b) => a + b, 0);
      const shares = stageShares(counts, total);
      const source = stage === 0 ? 'Final decisions' : 'Tier ' + (stage - 1) + ' results';
      const quantity = total.toLocaleString() + (total === 1 ? ' photo' : ' photos');
      const any = data.counts.anyVotes;
      content.replaceChildren(el('p', stage === 1
        ? any.toLocaleString() + ' of ' + quantity + (total === 1 ? ' has' : ' have') + ' at least one vote.'
        : source + ' · ' + quantity));
      if (!total) return;
      const results = el('ul');
      answers.forEach(([label, n], index) => {
        const line = el('li', '', stage === 1 ? 'votes-' + index : 'answer-' + label.toLowerCase());
        const track = el('span', '', 'result-track');
        track.setAttribute('aria-hidden', 'true');
        const fill = el('span');
        fill.style.width = (100 * n / total) + '%';
        track.append(fill);
        line.append(el('span', label), el('span', n.toLocaleString()), el('b', shares[index]), track);
        results.append(line);
      });
      content.append(results);
      if (stage > 1) content.append(el('p', 'Ties and disagreements count as Unsure.', 'result-note'));
    } catch {
      if (dialog.open && dialog.isConnected) content.replaceChildren(
        el('p', 'Couldn’t load these results.'), button('Try again', load, 'text'));
    }
  }
  load();
}

function progressRow({ title, size, count, shares }, stages) {
  const row = el('section');
  row.setAttribute('aria-label', title);
  const header = el('div', '', 'progress-head');
  const name = el('span', title);
  name.append(el('span', ' · ' + count.toLocaleString(), 'batch-count'));
  header.append(name);
  row.append(header);
  if (!size) {
    row.append(el('div', 'No photos released yet', 'progress-head'));
    return row;
  }
  const resolved = stages[0].photos;
  header.append(el('strong', shares[0]));
  const meter = el('div', '', 'stage-bar');
  meter.setAttribute('role', 'group');
  meter.setAttribute('aria-label', 'Photo stages across ' + title.toLowerCase());
  shares.forEach((share, i) => {
    const stage = stages[i];
    if (!stage.photos) return;
    const description = stage.label + ' · ' + stage.photos.toLocaleString() + ' (' + share + ')';
    const segment = stageButton(stage, '', 'stage-' + stage.key, description);
    segment.style.flexGrow = stage.photos;
    segment.title = description;
    meter.append(segment);
  });
  const caption = el('div', '', 'progress-head');
  caption.append(el('span', resolved.toLocaleString() + ' of ' + size.toLocaleString() + ' resolved'),
    el('span', (size - resolved).toLocaleString() + ' left'));
  row.append(meter, caption);
  return row;
}

function projectProgress({ released, all, queues }, open) {
  const stages = [
    { key: 'complete', label: 'Complete', photos: queues[0] },
    { key: 'first', label: 'Tier 1', photos: queues[1] },
    { key: 'second', label: 'Tier 2', photos: queues[2] },
    { key: 'third', label: 'Tier 3', photos: queues[3] },
    { key: 'admin', label: 'Admin / specialized review', photos: queues[4] },
    { key: 'unreleased', label: 'Unreleased', photos: all.size - released.size },
  ];
  // Tier 1 shows vote counts. Later stages show the prior result.
  for (const index of [0, 1, 2, 3, 4]) {
    const stage = stages[index];
    if (stage.photos) stage.open = () => open(index, stage.label);
  }
  const groups = [
    { ...released, title: 'Released batches', shares: stageShares(queues, released.size) },
    { ...all, title: 'All batches', shares: stageShares(stages.map(stage => stage.photos), all.size) },
  ];
  // The photo counts are shared. Only the denominators differ.
  const table = el('table', '', 'stage-key');
  table.setAttribute('aria-label', 'Photos by review stage');
  const head = table.createTHead().insertRow();
  for (const title of ['Stage', 'Photos', 'Released', 'All']) {
    const th = el('th', title);
    th.scope = 'col';
    head.append(th);
  }
  const body = table.createTBody();
  stages.forEach(({ key, label, photos }, i) => {
    const row = body.insertRow();
    const stage = el('th', '', 'stage-' + key);
    stage.scope = 'row';
    stage.append(stageButton(stages[i], label, 'stage-label', label + ' results'));
    row.append(stage, el('td', photos.toLocaleString()));
    for (const group of groups) row.append(el('td', group.shares[i] ?? '—'));
  });
  return [...groups.map(group => progressRow(group, stages)), table];
}

function showCompletion(host, percent) {
  host.replaceChildren();
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return;
  const title = 'Total Project Completion';
  const heading = el('div', '', 'completion-head');
  heading.append(el('h3', title), el('strong', percent + '%'));
  const meter = el('progress');
  meter.setAttribute('aria-label', title);
  meter.max = 100;
  meter.value = percent;
  host.append(heading, meter);
}

// Counts come from authenticated task reads. Never put them in the public project.
function taskSummary(user, panel, isCurrent, admin, tutorial) {
  const life = new AbortController();
  const current = () => isCurrent() && !life.signal.aborted;
  const personal = el('section', '', 'personal-counts');
  const progress = el('div', '', admin ? 'batch-progress' : 'project-completion');
  const status = el('div', '', 'summary-status');
  status.setAttribute('role', 'status');
  personal.hidden = true;
  panel.append(personal, status);
  const reminder = admin && el('div', '', 'release-alerts');
  if (admin) {
    reminder.setAttribute('role','status');
    reminder.hidden=true;
    panel.querySelector('.project-actions').after(reminder);
  }
  panel.append(progress);
  async function read(stage) {
    const token = await user.getIdToken();
    if (!current() || !token) throw Error();
    const query = admin ? { action: 'progress', allReleased: true, stage } : { action: 'contributions' };
    const response = await fetch('https://dermlab-review-11533392174.us-central1.run.app/review', {
      method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...screening, admin, ...query }),
    });
    if (!response.ok || !current()) throw Error();
    return response.json();
  }
  async function load() {
    if ((admin && document.hidden) || !current()) return;
    if (personal.hidden) status.textContent = 'Loading your reviews…';
    try {
      const data = await read();
      if (!current()) return;
      status.replaceChildren();
      showContributions(personal, data.personal);
      if (tutorial) tutorial.hidden = !data.tutorialAvailable;
      if (!admin) {
        if (data.assignedTiers?.length) {
          const tiers = data.assignedTiers.map(n => 'Tier ' + n).join(' + ');
          status.append(el('span', 'Your review assignment · ' + tiers, 'assigned-tiers'));
        }
        if (data.feedbackAvailable) {
          const feedback = button('View my feedback',()=>openFeedback({
            ...screening, user, current, signal:life.signal, denied:()=>feedback.remove(),
          }),'feedback-link');
          feedback.setAttribute('aria-haspopup','dialog');
          status.append(feedback);
        }
        return showCompletion(progress, data.completionPercent);
      }
      reviewBadge(panel.querySelector('.manage-review'), data.openAdmin, data.canRelease && data.live?.alerts?.length);
      releaseAlerts(reminder, data.live, data.canRelease);
      if (!data.released || !data.all || !data.queues) {
        // An older service may still return only the latest release during rollout.
        progress.textContent = 'Updating overall progress…';
        return;
      }
      progress.replaceChildren(...projectProgress(data, (stage, label) => showResults(panel, stage, label, read)));
    } catch {
      if (current() && admin) {
        reviewBadge(panel.querySelector('.manage-review'), 0);
        releaseAlerts(reminder,null);
      }
      if (current()) status.replaceChildren(button('Retry progress', load, 'text'));
    }
  }
  load();
  if(admin) {
    const timer=setInterval(load,60000);
    document.addEventListener('visibilitychange',load);
    return ()=>{life.abort();clearInterval(timer);document.removeEventListener('visibilitychange',load)};
  }
  return ()=>life.abort();
}
