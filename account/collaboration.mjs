import { track } from './activity.mjs?v=1';
import { proposals } from './proposals.mjs?v=1';
import { types } from './qualification.mjs?v=16';

const get = (id) => document.getElementById(id);
function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function collaboration(db, sdk, currentUser) {
  const api = proposals(db, sdk);
  const form = get('proposal-form');
  const title = get('proposal-title');
  const body = get('proposal-message');
  const feedback = get('proposal-feedback');
  const submit = get('proposal-send');
  const inbox = get('proposal-inbox');
  const badge = get('proposal-count');
  const panel = get('proposal-dialog');
  const list = get('proposal-list');
  const status = get('proposal-status');
  const more = get('proposal-more');
  const refresh = get('proposal-refresh');
  let author, recipient, stop, submissionId;
  let pageVersion = 0;
  let total, cursor;
  function length() {
    get('proposal-length').textContent = body.value.length + ' / ' + body.maxLength;
  }
  form.oninput = () => {
    length();
    feedback.textContent = '';
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    const active = author;
    if (!active || submit.disabled) return;
    if (!title.value.trim() || !body.value.trim()) {
      feedback.textContent = 'Enter a title and a short description of your idea.';
      (!title.value.trim() ? title : body).focus();
      return;
    }
    submit.disabled = title.disabled = body.disabled = true;
    feedback.textContent = 'Sending…';
    try {
      await api.submit(submissionId, active.user, active.profile, title.value.trim(), body.value.trim());
      void track(active.user, 'proposalSubmitted');
      if (author !== active) return;
      form.reset();
      form.hidden = true;
      get('proposal-sent').hidden = false;
      get('proposal-sent').focus();
      feedback.textContent = '';
    } catch {
      if (author === active) {
        feedback.textContent = 'Could not send your proposal. Your text is still here. Please try again.';
        submit.disabled = title.disabled = body.disabled = false;
      }
    }
  };
  function showForm(person) {
    if (author?.user.uid === person?.user.uid) return;
    author = person;
    form.reset();
    length();
    submit.disabled = title.disabled = body.disabled = false;
    get('proposal-sent').hidden = true;
    get('proposal-section').hidden = form.hidden = !person;
    get('proposal-contact').textContent = person ? person.user.email : '';
    feedback.textContent = '';
    submissionId = person ? crypto.randomUUID() : undefined;
  }
  function clear() {
    pageVersion++;
    list.replaceChildren();
    cursor = undefined;
    more.hidden = true;
    status.textContent = '';
    refresh.disabled = false;
  }
  function close() {
    if (panel.open) panel.close();
    clear();
  }
  get('proposal-close').onclick = close;
  panel.oncancel = (event) => {
    event.preventDefault();
    close();
  };

  function row(entry, current, uid) {
    const card = element('details', '');
    const headline = element('summary', '');
    const label = element('span', entry.title, 'idea-title');
    const flag = element('span', 'Unread', 'idea-unread');
    flag.hidden = !entry.unread;
    const date = entry.submittedAt?.toDate?.();
    if (date)
      label.append(
        element('small', date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })),
      );
    headline.append(label, flag);
    const message = element('div', '', 'idea-content');
    card.append(headline, message);
    let loaded = false,
      pending = false;
    card.ontoggle = async () => {
      if (!card.open || !current() || pending || (loaded && flag.hidden)) return;
      pending = true;
      try {
        if (!loaded) {
          message.textContent = 'Loading proposal…';
          const details = await api.read(entry.id);
          void track(currentUser(), 'proposalViewed');
          if (!current() || !card.open) return;
          message.replaceChildren(
            element('strong', details.firstName + ' ' + details.lastName),
            element('small', [types[details.role], details.institution].filter(Boolean).join(' · ')),
            element('p', details.email, 'idea-contact'),
            element('p', details.message, 'idea-body'),
          );
          loaded = true;
        }
        if (!flag.hidden) {
          await api.markRead(uid, entry.id);
          if (current()) flag.hidden = true;
        }
      } catch {
        if (!current()) return;
        if (loaded) status.textContent = 'Could not mark this proposal as read. Reopen it to retry.';
        else message.textContent = 'Could not load this proposal. Reopen it to try again.';
      } finally {
        pending = false;
      }
    };
    return card;
  }

  async function load(after) {
    if (!panel.open || !recipient) return;
    if (!after) clear();
    const version = pageVersion,
      uid = recipient;
    const current = () => pageVersion === version && uid === recipient && panel.open;
    status.textContent = 'Loading proposals…';
    refresh.disabled = more.disabled = true;
    try {
      const page = await api.page(uid, after);
      if (!current()) return;
      for (const entry of page.rows) list.append(row(entry, current, uid));
      cursor = page.next;
      more.hidden = !cursor;
      status.textContent = list.childElementCount ? '' : 'No proposals yet.';
    } catch {
      if (current()) status.textContent = 'Could not load proposals. Refresh to try again.';
    } finally {
      if (current()) refresh.disabled = more.disabled = false;
    }
  }
  inbox.onclick = () => {
    if (!recipient) return;
    panel.showModal();
    load();
  };
  refresh.onclick = () => load();
  more.onclick = () => load(cursor);

  function showInbox(uid) {
    if (uid === recipient) return;
    close();
    stop?.();
    recipient = uid;
    total = undefined;
    inbox.hidden = !uid;
    badge.hidden = true;
    badge.textContent = '';
    if (!uid) return;
    stop = api.watch(
      uid,
      (unread, count) => {
        if (uid !== recipient) return;
        badge.hidden = !unread;
        badge.textContent = unread ? unread + ' unread' : '';
        if (panel.open && total !== undefined && count > total)
          status.textContent = 'New proposal received. Refresh to see it.';
        total = count;
      },
      () => {
        if (uid !== recipient) return;
        badge.hidden = false;
        badge.textContent = 'Count unavailable';
        if (panel.open) {
          clear();
          status.textContent = 'Inbox connection interrupted. Refresh to try again.';
        }
      },
    );
  }
  return (person, uid) => {
    showForm(person);
    showInbox(uid);
  };
}
