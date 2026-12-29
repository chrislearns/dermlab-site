import { describe, eligibleType } from './qualification.mjs?v=19';
import { portrait } from './members.mjs?v=11';
import { acceptanceLabel, compareMembers, memberOrder } from './member-order.mjs?v=1';
import { reasonLimit, rejectionCopy, validReason } from './rejection-copy.mjs?v=1';
const states = { pending: 'Pending', accepted: 'Accepted', rejected: 'Rejected', revoked: 'Revoked' };

function node(tag, text = '', style = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  element.className = style;
  return element;
}

function action(label, run, style = 'text') {
  const button = node('button', label, style);
  button.type = 'button';
  button.onclick = run;
  return button;
}

function date(timestamp) {
  return timestamp?.toDate?.().toLocaleDateString('en-US', { dateStyle: 'medium' });
}

function submission(data) {
  const copy = node('div', '', 'review-copy');
  const submitted = date(data.submittedAt);
  const decided = date(data.decidedAt);
  const revoked = date(data.revokedAt);
  copy.append(node('strong', data.email), node('p', [
    'Attempt ' + data.attempt, submitted && 'Submitted ' + submitted,
    decided && 'Decision on ' + decided, revoked && 'Revoked on ' + revoked,
  ].filter(Boolean).join(' · ')));
  copy.append(node('p', describe(data.qualification)));
  if (data.institution === 'Independent') {
    if (data.independentReview) copy.append(node('small','Independent applicant review confirmed.'));
    else if (data.status === 'pending') copy.append(node('small',
      'Independent contributor. Check their experience and eligibility before accepting.', 'independent-note'));
  }
  data.questions.forEach((question, i) => {
    copy.append(node('strong', question), node('p', data.answers[i] || 'No answer provided.'));
  });
  if (data.status === 'rejected' && data.rejectionEmail?.reason)
    copy.append(node('strong', 'Reason for the applicant'), node('p', data.rejectionEmail.reason));
  return copy;
}

function rejectionEditor(project, data) {
  const panel = node('div', '', 'rejection-editor');
  const label = node('label', 'Reason for the applicant');
  const field = node('textarea');
  field.rows = 3;
  field.maxLength = reasonLimit;
  field.placeholder = 'Explain the decision or leave blank for the standard email.';
  label.append(field);
  const hint = node('small', 'The applicant will see what you write.');
  const counter = node('span');
  hint.append(counter);
  const problem = node('p', '', 'reason-problem');
  problem.setAttribute('role', 'alert');
  const preview = node('section', '', 'decision-preview');
  preview.setAttribute('aria-label', 'Email preview');
  const header = node('div', 'Email preview');
  header.append(node('span', data.email));
  const body = node('div');
  preview.append(header, body);
  panel.append(label, hint, problem, preview);
  let notice;
  function render() {
    const reason = field.value.trim();
    counter.textContent = field.value.length + ' / ' + reasonLimit;
    notice = undefined;
    preview.hidden = !validReason(reason);
    field.setAttribute('aria-invalid', String(preview.hidden));
    problem.textContent = preview.hidden ? 'Use plain text without links, email addresses or special control characters.' : '';
    body.replaceChildren();
    if (preview.hidden) return;
    notice = { templateId: 3, projectName: project.name, reason };
    const copy = rejectionCopy(notice);
    body.append(node('small', copy.subject), node('strong', copy.title), node('p', copy.intro));
    if (reason) {
      const note = node('div', '', 'reason-note');
      note.append(node('strong', 'Reason'), node('p', copy.reason));
      body.append(note);
    }
    body.append(node('p', copy.instructions), node('span', copy.action + ' →'),
      node('p', 'The DermLab team'), node('small', copy.footer));
  }
  render();
  return { panel, field, render, get notice() { return notice; } };
}

export function applicationReview(api, canApproveOwn = () => false, members, badges) {
  const dialog = node('dialog');
  dialog.id = 'review-dialog';
  dialog.setAttribute('aria-labelledby', 'review-title review-project');
  document.body.append(dialog);
  let generation = 0;
  let unsubscribe;
  let portraits;
  function close() {
    generation++;
    portraits?.abort();
    unsubscribe?.();
    unsubscribe = undefined;
    if (dialog.open) dialog.close();
    dialog.replaceChildren();
  }
  dialog.oncancel = event => { event.preventDefault(); close(); };

  function open(project, user, watchAssignment) {
    close();
    const session = generation;
    const title = node('h2', 'Applications');
    title.id = 'review-title';
    const name = node('span', project.name, 'eyebrow');
    name.id = 'review-project';
    const head = node('div', '', 'review-tools');
    head.append(name, action('Close', close, 'text review-close'));
    const filters = node('div', '', 'review-tools');
    filters.setAttribute('role', 'group');
    filters.setAttribute('aria-label', 'Application status');
    const sort = memberOrder('Sort accepted applications', { initial:'newest' });
    const order = node('label', 'Sort by', 'member-order');
    order.append(sort);
    const notice = node('p');
    notice.setAttribute('role', 'status');
    const list = node('div');
    const more = action('Load more applications', null, 'text review-more');
    const refresh = action('Refresh', () => load(), 'text review-more');
    const footer = node('div', '', 'review-tools');
    footer.append(refresh, more);
    let cursor;
    let status = 'pending';
    let version = 0;
    let saving = false;
    let loading = false;
    for (const [key, label] of Object.entries(states)) {
      const filter = action(label, () => {
        status = key;
        load();
      }, '');
      filter.value = key;
      if (key === 'pending' && !watchAssignment && project.status === 'active') badges.mark(project.id, filter);
      filters.append(filter);
    }

    function card(doc, current, joinedAt) {
      const data = doc.data();
      const person = data.firstName + ' ' + data.lastName;
      const row = node('details');
      const summary = node('summary');
      const identity = node('span', person);
      identity.append(node('small', data.institution));
      if (data.status === 'accepted') {
        summary.append(portrait(data));
        identity.append(node('small', acceptanceLabel(joinedAt)));
      }
      summary.append(identity);
      row.append(summary, submission(data));
      if (data.status === 'accepted' && !watchAssignment) {
        row.append(action('View profile', () => members.open(project, doc.id), 'text member-profile-link'));
      }
      if (data.status === 'revoked' && !watchAssignment && members.canManage(doc.id)) {
        row.append(action('Manage votes', () => members.open(project, doc.id, person), 'text member-profile-link'));
      }
      if (data.attempt > 1) {
        const history = node('div');
        let after;
        const previous = action('Earlier attempts', async () => {
          previous.disabled = true;
          try {
            const { docs } = await api.history(project.id, doc.id, after);
            if (!current()) return;
            for (const old of docs) {
              const record = old.data();
              const earlier = node('details');
              earlier.append(node('summary', 'Attempt ' + record.attempt + ' · Rejected'),
                node('small', record.firstName + ' ' + record.lastName + ' · ' + record.institution),
                submission(record));
              history.append(earlier);
            }
            after = docs.at(-1);
            previous.hidden = docs.length < 50;
            previous.textContent = 'More attempts';
          } catch {
            previous.textContent = 'Retry earlier attempts';
          } finally {
            previous.disabled = false;
          }
        });
        row.append(history, previous);
      }
      if (data.status !== 'pending') return row;
      const own = doc.id === user.uid;
      if ((own && !canApproveOwn()) || project.status !== 'active') {
        row.append(node('p', own && !canApproveOwn() ? 'Another reviewer must decide your application.' :
          'Decisions are available only for active projects.'));
        return row;
      }

      const controls = node('div', '', 'card-actions');
      const warning = node('p');
      warning.setAttribute('role', 'alert');
      row.append(controls, warning);
      function options() {
        if (!eligibleType(project, data.qualification)) {
          controls.replaceChildren(node('small','Applicant must update their role or meet eligibility requirements.'));
        } else controls.replaceChildren(action(own ? 'Approve my application' : 'Accept', () => confirm('accepted'), 'primary'));
        if (!own) controls.append(action('Reject', () => confirm('rejected')));
      }
      function confirm(outcome) {
        if (saving || !current()) return;
        const accept = outcome === 'accepted';
        const question = node('strong', own ? 'Approve your own application for ' + project.name + '?' :
          (accept ? 'Accept ' : 'Reject ') + person + ' for ' + project.name + '?');
        const independent = accept && data.institution === 'Independent';
        const editor = accept ? null : rejectionEditor(project, data);
        const prompt = node('div');
        prompt.append(question);
        const check = document.createElement('input');
        if (independent) {
          const confirmation = node('label', '', 'independent-check');
          check.type = 'checkbox';
          confirmation.append(check, 'I checked this independent contributor’s experience and eligibility for this project.');
          prompt.append(confirmation);
        } else if (editor) {
          prompt.className = 'rejection-prompt';
          prompt.append(editor.panel);
        } else prompt.append(node('small', 'Check the applicant’s role and eligibility before granting project access.'));
        const cancel = action('Cancel', () => { options(); controls.firstChild.focus(); });
        const commit = action(accept ? 'Confirm acceptance' : 'Reject & email', async () => {
          if (saving || loading || !current() || !row.isConnected || (independent && !check.checked)) return;
          if (editor) {
            editor.render();
            if (!editor.notice) return editor.field.focus();
            editor.field.disabled = true;
          }
          saving = true;
          const buttons = dialog.querySelectorAll('button:enabled:not(.review-close)');
          for (const button of buttons) button.disabled = true;
          warning.textContent = 'Saving…';
          try {
            await api.decide(project.id, doc.id, user, outcome, data.attempt, independent && check.checked, editor?.notice);
            if (!current()) return;
            badges.refresh(project.id);
            row.remove();
            notice.textContent = person + ' was ' + outcome + '.' + (editor ? ' Email requested.' : '') +
              (!list.childElementCount && more.hidden ? ' No pending applications.' : '');
            notice.tabIndex = -1;
            notice.focus();
          } catch {
            if (!current()) return;
            controls.remove();
            warning.textContent = 'Decision not saved. Refresh to check the latest application and your access.';
          } finally {
            saving = false;
            for (const button of buttons) button.disabled = false;
          }
        }, 'primary');
        if (independent) {
          commit.disabled = true;
          check.onchange = () => { commit.disabled = saving || !check.checked; };
        }
        if (editor) editor.field.oninput = () => {
          editor.render();
          commit.disabled = saving || !editor.notice;
        };
        controls.replaceChildren(prompt, commit, cancel);
        (editor?.field || cancel).focus();
      }
      options();
      return row;
    }

    async function acceptedList(current) {
      // Firestore pages follow document IDs. Establish the complete ordering first,
      // then build cards and request thumbnails only for the pages actually shown.
      const people = [];
      let after;
      do {
        const { docs } = await api.applications(project.id, 'accepted', after);
        if (!current()) return;
        for (const doc of docs) {
          const { firstName, lastName, decidedAt } = doc.data();
          people.push({ doc, id:doc.id, firstName, lastName, joinedAt:decidedAt?.toMillis?.() ?? decidedAt });
        }
        after = docs.length === 50 ? docs.at(-1) : null;
      } while (after);

      function nextPage() {
        const start = list.childElementCount;
        const added = new Map();
        for (const person of people.slice(start, start + 50)) {
          if (!person.row) {
            person.row = card(person.doc, current, person.joinedAt);
            added.set(person.id, person);
          }
          list.append(person.row);
        }
        more.hidden = list.childElementCount >= people.length;
        if (!watchAssignment && added.size) {
          members.portraits(project.id, [...added.keys()], portraits.signal).then(images => {
            if (!current()) return;
            for (const {id, thumbnail} of images) {
              const person = added.get(id);
              if (person && thumbnail) person.row.querySelector('.member-avatar')?.replaceWith(
                portrait({ firstName:person.firstName, lastName:person.lastName, thumbnail }));
            }
          }).catch(() => { /* Keep the initials if thumbnails are unavailable. */ });
        }
      }
      function reorder() {
        const shown = Math.max(1, list.childElementCount);
        people.sort(compareMembers(sort.value));
        list.replaceChildren();
        for (let start = 0; start < shown; start += 50) nextPage();
      }
      more.onclick = nextPage;
      sort.onchange = reorder;
      reorder();
    }

    async function load(after) {
      const request = after ? version : ++version;
      const current = () => generation === session && request === version;
      if (!after) {
        portraits?.abort();
        portraits = new AbortController();
        list.replaceChildren();
        order.hidden = status !== 'accepted';
        sort.onchange = null;
        sort.disabled = true;
        more.onclick = () => load(cursor);
      }
      for (const filter of filters.children) filter.setAttribute('aria-pressed', String(filter.value === status));
      notice.textContent = 'Loading applications…';
      more.hidden = true;
      loading = refresh.disabled = true;
      list.inert = true;
      try {
        if (!after && !watchAssignment) badges.refresh(project.id);
        if (status === 'accepted') {
          await acceptedList(current);
          if (!current()) return;
          sort.disabled = false;
        } else {
          const { docs } = await api.applications(project.id, status, after);
          if (!current()) return;
          for (const doc of docs) list.append(card(doc, current));
          cursor = docs.at(-1);
          more.hidden = docs.length < 50;
        }
        notice.textContent = list.childElementCount ? '' : 'No ' + status + ' applications.';
      } catch {
        if (!current()) return;
        list.replaceChildren();
        notice.textContent = 'Could not load applications. Refresh to try again.';
      } finally {
        if (current()) loading = refresh.disabled = list.inert = false;
      }
    }

    dialog.append(head, title, filters, order, notice, list, footer);
    dialog.showModal();
    dialog.scrollTop = 0;
    if (watchAssignment) {
      unsubscribe = watchAssignment(() => { if (session === generation) close(); });
    }
    load();
  }

  return { open, close };
}
