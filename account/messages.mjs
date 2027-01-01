import { openFeedback } from './feedback.mjs?v=6';
import { composeAnnouncement } from './announcements.mjs?v=1';
import { composeGroup } from './group-chat.mjs?v=1';
import { peopleDetails } from './message-people.mjs?v=1';
import { doc, onSnapshot } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';

const nudgeLabels = new Map([
  ['queued', ['Queued','The email is waiting to be sent.']],
  ['sent', ['Sent','The email provider accepted the nudge. Delivery is unconfirmed.']],
  ['delayed', ['Delayed','The email provider is still trying to deliver the nudge.']],
  ['delivered', ['Delivered','The recipient’s mail server accepted the email.']],
  ['failed', ['Failed','The email provider reported a problem with this nudge.']],
  ['skipped', ['Skipped','The reminder was no longer eligible when DermLab checked before sending.']],
  ['unknown', ['Unconfirmed','Delivery information is unavailable.']],
]);

// One launcher, one listener and one inbox per page. Only fixed markup
// belongs here. Member and message text is always inserted via textContent.
function mount() {
  const markup = document.createElement('template');
  markup.innerHTML = `
  <button id="open-messages" type="button" aria-label="Messages" aria-haspopup="dialog" hidden>
    <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4.3 16.2 3 21l5.1-1.5a9 9 0 1 0-3.8-3.3Z"/><path d="M8 10h8m-8 4h5"/></svg>
    <span>Messages</span><span id="inbox-count" aria-hidden="true" hidden></span>
  </button>
  <dialog id="messages" aria-labelledby="dm-title">
    <div class="dm-heading">
      <button id="dm-back" aria-label="Back to inbox"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m15 5-7 7 7 7"/></svg></button>
      <h2 id="dm-title">Messages</h2>
      <button id="dm-close" aria-label="Close messages"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m6 6 12 12M6 18 18 6"/></svg></button>
    </div>
    <div id="dm-alert" role="status" hidden></div>
    <div class="dm-layout">
      <div class="dm-people">
        <button id="dm-new"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>New message</button>
        <button id="dm-group" hidden><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.5"/><path d="M2 20v-1a7 5 0 0 1 14 0v1M16 5a3 3 0 0 1 0 6m2 3q4 1 4 6"/></svg>New group chat</button>
        <button id="dm-announce" hidden><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 9v6h5l12 5V4L8 9H3Zm5 0v6m-3 0 2 6h3l-2-6"/></svg>New announcement</button>
        <div id="dm-picker" hidden>
          <div class="dm-line"><strong>New message</strong><button id="dm-cancel">Cancel</button></div>
          <select id="dm-project" aria-label="Choose a project"></select>
          <input id="dm-search" type="search" aria-label="Find a member" placeholder="Find a member" autocomplete="off" maxlength="80">
        </div>
        <div id="dm-list" aria-label="Conversations"></div>
      </div>
      <div id="dm-start">
        <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4.3 16.2 3 21l5.1-1.5a9 9 0 1 0-3.8-3.3Z"/><path d="M8 10h8m-8 4h5"/></svg>
        <strong>Your inbox</strong>
        <span>Open a conversation or message someone who shares a project with you.</span>
      </div>
      <div id="dm-announcement" hidden></div>
      <div id="dm-chat" hidden>
        <div class="dm-peer">
          <div id="dm-face" class="dm-face" aria-hidden="true"></div>
          <div class="dm-description"><strong id="dm-name"></strong><span id="dm-study"></span></div>
          <button id="dm-block" hidden>Block</button>
          <button id="dm-people" aria-expanded="false" aria-controls="dm-roster" hidden>People</button>
        </div>
        <div id="dm-roster" hidden>
          <ul id="dm-participants"></ul>
          <button class="dm-action" id="dm-leave">Leave group</button>
          <div id="dm-leave-check" hidden>Leave and lose access to this chat?
            <button class="dm-action" id="dm-stay">Cancel</button>
            <button class="dm-action" id="dm-confirm-leave">Yes, leave</button>
          </div>
        </div>
        <div id="dm-history" role="region" aria-label="Conversation" tabindex="0">
          <button id="dm-earlier" hidden>Earlier messages</button>
          <div id="dm-entries"></div>
        </div>
        <div id="dm-status" role="status" hidden></div>
        <div id="dm-compose" hidden>
          <div class="dm-input">
            <textarea id="dm-text" rows="1" aria-label="Message" placeholder="Write a message…" maxlength="1600" autocomplete="off" aria-describedby="dm-hint"></textarea>
            <button id="dm-send" disabled>Send<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 20V4m-7 7 7-7 7 7"/></svg></button>
          </div>
          <div id="dm-hint">Leave out patient information.</div>
        </div>
      </div>
    </div>
  </dialog>`;
  const launcher = markup.content.querySelector('#open-messages');
  const [header, ...overlays] = document.querySelectorAll('[data-inbox]');
  const place = () => {
    const anchor = overlays.find((slot) => slot.closest('dialog')?.open) || header;
    if (anchor.previousElementSibling !== launcher) anchor.before(launcher);
  };
  place();
  document.body.append(markup.content);
  const observer = new MutationObserver(place);
  for (const slot of overlays)
    observer.observe(slot.closest('dialog'), { attributes: true, attributeFilter: ['open'] });
}

const endpoint = 'https://dermlab-review-11533392174.us-central1.run.app/messages';
const byId = (id) => document.getElementById('dm-' + id);
const label = (person) => person.firstName + (person.lastName ? ' ' + person.lastName + '.' : '');
const searchKey = (value) =>
  value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/gu, ' ');
const fullName = (person) => [person.firstName, person.lastName].filter(Boolean).join(' ');
const initials = (person) =>
  (Array.from(person.firstName)[0] + (Array.from(person.lastName || '')[0] || '')).toLocaleUpperCase();
const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const date = (ms) => new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
const when = (ms) => (date(Date.now()) === date(ms) ? time(ms) : date(ms));
function receiptLabel({readAt, readCount, total}, interactive = false) {
  const tag = interactive ? 'button' : 'span';
  if (Number.isInteger(readCount)) {
    return node(readCount ? tag : 'span',readCount ? 'dm-read' : 'dm-waiting','Read by ' + readCount.toLocaleString() +
      (Number.isInteger(total) ? ' of ' + total.toLocaleString() : ''));
  }
  if (!readAt) return node('span','dm-waiting','Unread');
  const today = date(readAt) === date(Date.now());
  const receipt = node(tag,'dm-read','Read ' + (today ? '' : date(readAt) + ' · ') + time(readAt));
  const label = 'Read ' + date(readAt) + ' at ' + time(readAt);
  if (!interactive) receipt.title = label;
  receipt.setAttribute('aria-label', label);
  return receipt;
}
function node(tag, cls, value) {
  const el = document.createElement(tag);
  el.className = cls;
  if (value !== undefined) el.textContent = value;
  return el;
}
function action(text, onClick) {
  const el = node('button', 'dm-action', text);
  el.onclick = onClick;
  return el;
}
function notice(el, text = '', retry) {
  el.hidden = !text;
  el.textContent = text;
  if (retry) el.append(action('Retry', retry));
}

export function messages(database, { publicPage = false } = {}) {
  mount();
  const watch = (uid, changed, failed) =>
    onSnapshot(
      doc(database, 'messageSignals', uid),
      { includeMetadataChanges: true },
      (snapshot) => {
        if (!snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites) changed(snapshot.data());
      },
      failed,
    );
  const launcher = document.getElementById('open-messages');
  const badge = document.getElementById('inbox-count');
  const dialog = document.getElementById('messages');
  const details = peopleDetails(dialog, api);
  const list = byId('list'),
    history = byId('history'),
    entries = byId('entries');
  const picker = byId('picker'),
    select = byId('project'),
    search = byId('search');
  const status = byId('status'),
    alert = byId('alert'),
    block = byId('block');
  const text = byId('text'),
    send = byId('send');
  let account, project, unsubscribe, session, chat, directory, version, disconnected;
  let readTimer, refreshTimer, pollTimer, searchTimer;

  async function api(action, params = {}) {
    const token = await account.getIdToken();
    const response = await fetch(endpoint, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      credentials: 'omit',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...params }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Object.assign(new Error('Request failed'), { status: response.status });
    return response.json();
  }

  // Refresh only the visible people and the open thread. The server returns
  // one boolean per target, never a project directory or last-active times.
  const contacts=new WeakMap();
  let dotTimer, dotVersion=0;
  function clearDots() {
    dialog.querySelectorAll('.dm-online').forEach(dot=>{
      dot.parentElement.setAttribute('aria-hidden','true');
      dot.parentElement.removeAttribute('role');
      dot.parentElement.removeAttribute('aria-label');
      dot.remove();
    });
  }
  function updateDots(delay=160) {
    clearTimeout(dotTimer);
    const run=++dotVersion;
    if (!session || !dialog.open || document.hidden) return clearDots();
    dotTimer=setTimeout(async()=>{
      const visible=()=>dotVersion===run && !!session && dialog.open && !document.hidden;
      if (!visible()) return;
      const targets=[],faces=[];
      const add=(face,target)=>{
        const {peer,project}=target||{};
        if (!peer || !project) return;
        let i=targets.findIndex(t=>t.peer===peer && t.project===project);
        if (i<0) {
          if (targets.length>=20) return;
          i=targets.push({peer,project})-1;
        }
        faces.push({face,i});
      };
      if (chat?.allowed) add(byId('face'),chat.target);
      const bounds=list.getBoundingClientRect();
      if (bounds.height) for (const face of list.querySelectorAll('.dm-face')) {
        const box=face.getBoundingClientRect();
        if (box.bottom>bounds.top && box.top<bounds.bottom) add(face,contacts.get(face));
      }
      if (!targets.length) return clearDots();
      try {
        const {online}=await api('online',{targets});
        if (!visible()) return;
        clearDots();
        for (const {face,i} of faces) if (online?.[i]===true) {
          const dot=node('span','dm-online');
          dot.title='Online · Active in the last 2 minutes';
          dot.setAttribute('role','img');
          dot.setAttribute('aria-label','Online');
          face.removeAttribute('aria-hidden');
          face.setAttribute('role','img');
          face.setAttribute('aria-label','Online');
          face.append(dot);
        }
      } catch {
        if (visible()) clearDots();
      } finally {
        if (visible()) updateDots(30000);
      }
    },delay);
  }
  list.addEventListener('scroll',()=>updateDots(),{passive:true});
  window.addEventListener('resize',()=>updateDots());
  document.addEventListener('visibilitychange',()=>updateDots());

  // Keep the unread total visible in a background tab and while a page
  // dialog covers the main navigation. Preserve the current route's title.
  let prefix = '';
  const title = document.querySelector('title');
  const updateTitle = () => {
    const next = prefix + title.textContent.replace(/^\(\d+\+?\) /, '');
    if (title.textContent !== next) title.textContent = next;
  };
  new MutationObserver(updateTitle).observe(title, { childList: true });
  function count(value) {
    badge.hidden = !value;
    badge.textContent = value > 99 ? '99+' : String(value);
    prefix = value ? '(' + badge.textContent + ') ' : '';
    updateTitle();
    launcher.setAttribute('aria-label', value ? 'Messages, ' + value + ' unread' : 'Messages');
  }

  // Measure wrapped lines in the actual composer. CSS caps it at five lines.
  function resizeComposer() {
    const pinned = history.scrollHeight - history.clientHeight - history.scrollTop < 3;
    text.style.height = '';
    if (text.value) text.style.height = text.scrollHeight + 'px';
    if (pinned) history.scrollTop = history.scrollHeight;
  }
  function resetComposer() {
    text.value = '';
    text.style.height = '';
  }
  let inputWidth;
  new ResizeObserver(([entry]) => {
    if (inputWidth === entry.contentRect.width) return;
    inputWidth = entry.contentRect.width;
    if (inputWidth && text.value) resizeComposer();
  }).observe(byId('compose'));

  function clearChat() {
    details.close();
    clearTimeout(readTimer);
    chat?.photos?.abort();
    clearDots();
    chat = null;
    updateDots();
    dialog.classList.remove('dm-active');
    byId('chat').hidden = true;
    byId('announcement').hidden = true;
    byId('announcement').replaceChildren();
    byId('start').hidden = false;
    byId('compose').hidden = true;
    byId('earlier').hidden = true;
    resetComposer();
    text.disabled = false;
    send.disabled = true;
    block.hidden = true;
    byId('people').hidden = byId('roster').hidden = byId('leave-check').hidden = true;
    byId('people').setAttribute('aria-expanded', 'false');
    byId('participants').replaceChildren();
    byId('leave').hidden = byId('confirm-leave').disabled = false;
    entries.replaceChildren();
    for (const id of ['face', 'name', 'study']) byId(id).textContent = '';
    notice(status);
  }
  function close() {
    clearTimeout(searchTimer);
    clearTimeout(refreshTimer);
    clearInterval(pollTimer);
    session = null;
    byId('group').hidden = true;
    byId('announce').hidden = true;
    directory = null;
    clearChat();
    list.replaceChildren();
    select.replaceChildren();
    search.value = '';
    picker.hidden = true;
    byId('new').hidden = false;
    notice(alert);
    if (dialog.open) dialog.close();
  }
  function refresh() {
    if (!session || document.hidden) return;
    if (!directory) loadInbox();
    if (chat?.target.project && (!chat.announcement || chat.receipts) && !chat.leaving) loadThread(chat);
  }
  function schedule() {
    clearTimeout(refreshTimer);
    if (session) refreshTimer = setTimeout(refresh, 150);
  }
  function fallback() {
    clearInterval(pollTimer);
    if (!session || !disconnected) return;
    notice(alert, 'Live updates are paused. Checking for new messages every 30 seconds.');
    pollTimer = setInterval(refresh, 30000);
  }
  function bind(user, currentProject) {
    project = currentProject;
    if (user === account) return;
    launcher.hidden = !user || publicPage;
    unsubscribe?.();
    unsubscribe = null;
    close();
    account = user;
    version = undefined;
    disconnected = false;
    count(0);
    if (!user) return;
    unsubscribe = watch(
      user.uid,
      (data) => {
        if (account !== user) return;
        launcher.hidden = false;
        count(data?.unread || 0);
        if (version !== data?.version) schedule();
        version = data?.version;
      },
      () => {
        if (account !== user) return;
        if (publicPage) {
          bind(null);
          return;
        }
        disconnected = true;
        fallback();
      },
    );
  }

  function row(person, item) {
    const button = node('button', 'dm-row');
    let container = button;
    const face = node('span', 'dm-face', person.group ? '#' : initials(person));
    face.setAttribute('aria-hidden', 'true');
    if (!person.announcement && !person.group) contacts.set(face,item || {peer:person.id,project:select.value});
    const description = node('span', 'dm-description');
    const heading = node('span', 'dm-line');
    heading.append(node('strong', '', item ? label(person) : fullName(person)));
    if (item) heading.append(node('time', '', when(item.at)));
    description.append(
      heading,
      node('span', 'dm-project', item ? (item.size ? 'Group · ' + item.size + ' · ' : '') + item.projectName
        : person.admin ? 'Project admin' : 'Member'),
    );
    if (item) {
      const preview = item.announcement && !item.mine ? 'Project update' : item.preview;
      description.append(node('span', 'dm-preview', (item.mine ? 'You · ' : '') + preview));
      if (session.canPreviewReceipts && item.mine && item.receipt) {
        const receipt = receiptLabel(item.receipt, item.announcement || !!item.receiptEntry);
        receipt.classList.add('dm-inbox-receipt');
        if (receipt.tagName === 'BUTTON') {
          container = node('div', 'dm-row-wrap');
          container.append(button, receipt);
          details.bind(receipt, item, item.receiptEntry, 'read');
        } else description.append(receipt);
      }
      if (item.unread) {
        const unread = node('span', 'dm-unread', item.unread);
        unread.setAttribute('aria-label', item.unread + ' unread');
        face.append(unread);
        button.classList.add('dm-unseen');
      }
      if (chat?.id === item.id) button.setAttribute('aria-current', 'true');
    }
    button.append(face, description);
    button.onclick = () =>
      openChat(
        item || {
          ...person,
          peer: person.id,
          project: select.value,
          projectName: select.selectedOptions[0].textContent,
        },
      );
    return container;
  }

  function showInbox() {
    if (directory || !session) return;
    const { threads, next } = session;
    byId('announce').hidden = !session.canAnnounce;
    byId('group').hidden = !session.canCreateGroup;
    const sorted = [...threads.values()].sort((a, b) => b.at - a.at);
    list.replaceChildren(...sorted.map((item) => row(item, item)));
    updateDots();
    if (next) list.append(action('More conversations', () => loadInbox(next)));
    if (!sorted.length)
      list.append(node('div', 'dm-empty', 'No conversations yet. Choose New message to get started.'));
  }

  async function loadInbox(after) {
    const active = session;
    if (!active || directory) return;
    const revision = ++active.revision;
    try {
      const { threads, next, canAnnounce, canCreateGroup, canPreviewReceipts } = await api('inbox', { after });
      if (session !== active || directory || active.revision !== revision) return;
      active.canAnnounce = canAnnounce === true;
      active.canPreviewReceipts = canPreviewReceipts === true;
      if (!active.canPreviewReceipts) for (const row of active.threads.values()) delete row.receipt;
      active.canCreateGroup = canCreateGroup === true;
      if (!active.canCreateGroup && byId('group-project')) clearChat();
      if (!active.canAnnounce && (chat?.receipts || chat?.canSeeReceipts)) clearChat();
      if (!after && (!active.extended || !next)) {
        active.threads.clear();
        active.extended = false;
      }
      for (const item of threads) active.threads.set(item.id, item);
      if (after || !active.extended) active.next = next;
      if (after) active.extended = true;
      if (!disconnected) notice(alert);
      showInbox();
    } catch {
      if (session === active && !directory && active.revision === revision)
        notice(alert, 'Couldn’t load the inbox.', () => loadInbox(after));
    }
  }

  function leavePicker() {
    clearTimeout(searchTimer);
    directory = null;
    picker.hidden = true;
    byId('new').hidden = false;
    list.setAttribute('aria-label', 'Conversations');
    search.value = '';
    select.replaceChildren();
    notice(alert);
    showInbox();
    loadInbox();
  }
  function showPeople() {
    const { people, next, query } = directory;
    list.replaceChildren(...people.map((p) => row(p)));
    updateDots();
    if (next) list.append(action('More members', () => loadPeople(directory, next)));
    if (!people.length)
      list.append(node('div', 'dm-empty', query ? 'No matching members.' : 'No other members yet.'));
  }
  function findPeople(delay = 0) {
    clearTimeout(searchTimer);
    if (!directory || !select.value) return;
    const roster = directory.project === select.value ? directory.roster : undefined;
    const current = (directory = { people: [], project: select.value, query: search.value.trim(), roster });
    list.scrollTop = 0;
    notice(alert);
    // Keep only the complete list already displayed in this open picker.
    if (roster) {
      const needle = searchKey(current.query);
      current.people = roster.filter((p) => searchKey(fullName(p)).includes(needle));
      showPeople();
      return;
    }
    list.textContent = 'Loading members…';
    if (delay) searchTimer = setTimeout(() => loadPeople(current), delay);
    else loadPeople(current);
  }
  async function loadPeople(current, after) {
    if (directory !== current || current.busy) return;
    current.busy = true;
    try {
      const { project, query } = current;
      const result = await api('contacts', { project, after, ...(query ? { query } : {}) });
      if (directory !== current) return;
      const seen = new Set(current.people.map((p) => p.id));
      current.people.push(...result.people.filter((p) => !seen.has(p.id)));
      current.next = result.next;
      if (!query && !result.next) current.roster = current.people;
      notice(alert);
      showPeople();
    } catch {
      if (directory === current) {
        if (!after) list.replaceChildren();
        notice(alert, 'Couldn’t load the members.', () => findPeople());
      }
    } finally {
      current.busy = false;
    }
  }
  async function choose() {
    clearChat();
    const current = (directory = { people: [] });
    picker.hidden = false;
    byId('new').hidden = true;
    byId('group').hidden = true;
    byId('announce').hidden = true;
    list.setAttribute('aria-label', 'Project members');
    list.textContent = 'Loading projects…';
    select.replaceChildren();
    search.value = '';
    search.disabled = select.disabled = true;
    try {
      let after;
      do {
        const result = await api('projects', { after });
        if (directory !== current) return;
        for (const p of result.projects) select.add(new Option(p.name, p.id, false, p.id === project));
        after = result.next;
      } while (after);
      notice(alert);
      if (!select.length) {
        list.textContent = 'Join an active project to start messaging other members.';
        return;
      }
      search.disabled = select.disabled = false;
      findPeople();
    } catch {
      if (directory === current) notice(alert, 'Couldn’t load projects.', choose);
    }
  }

  // A list preview, a hidden document and a scrolled-off bubble must never
  // create a receipt. Acknowledge just the incoming rows visible in this tab.
  function checkRead(delay = 280) {
    clearTimeout(readTimer);
    if (!chat || !session || chat.reading) return;
    readTimer = setTimeout(markVisible, delay);
  }
  async function markVisible() {
    if (!chat || !dialog.open || document.hidden || !document.hasFocus() || chat.reading) return;
    const current = chat;
    const bounds = history.getBoundingClientRect();
    const ids = [];
    for (const el of entries.querySelectorAll('[data-unread]')) {
      const rect = el.getBoundingClientRect();
      const overlap = Math.min(bounds.bottom, rect.bottom) - Math.max(bounds.top, rect.top);
      if (overlap >= Math.min(rect.height * 0.8, bounds.height * 0.7) && overlap > 0)
        ids.push(el.dataset.unread);
      if (ids.length === 40) break;
    }
    if (!ids.length) return;
    current.reading = true;
    let retry = false;
    try {
      if (current.announcement) await api('readAnnouncement', current.target);
      else await api(current.group ? 'readGroup' : 'read', { ...current.target, ids });
      if (chat !== current) return;
      for (const id of ids) current.rows.get(id).acknowledged = true;
      for (const el of entries.querySelectorAll('[data-unread]'))
        if (ids.includes(el.dataset.unread)) delete el.dataset.unread;
      schedule();
    } catch {
      retry = true;
    } finally {
      current.reading = false;
      if (chat === current) checkRead(retry ? 5000 : 280);
    }
  }

  // A reminder is a separate, deliberate action on a saved outgoing
  // message. The browser never supplies or receives an email address.
  async function nudge(current, entry) {
    if (
      chat !== current ||
      current.sendingNudge ||
      !current.allowed ||
      !current.canNudge ||
      entry.readAt ||
      entry.nudged ||
      !entry.mine
    )
      return;
    current.sendingNudge = true;
    current.confirmNudge = null;
    render(current, 'update');
    try {
      await api('nudge', { ...current.target, entry: entry.id });
      if (chat !== current) return;
      const saved = current.rows.get(entry.id);
      if (saved) {
        saved.nudged = true;
        saved.nudgeStatus ??= 'queued';
      }
    } catch (error) {
      if (chat !== current) return;
      current.nudgeError =
        error.status === 429
          ? 'One reminder per recipient per hour.'
          : error.status === 409
            ? 'Message read or no longer eligible.'
            : 'Couldn’t confirm the nudge. Try again.';
    } finally {
      current.sendingNudge = false;
      if (chat === current) render(current, 'update');
    }
  }

  function readerList(current) {
    const panel = node('details', 'dm-readers');
    const title = node('summary', '');
    const heading = node('div', 'dm-line');
    const refresh = action('Refresh', () => load());
    const rows = node('ul', '');
    const status = node('div', 'dm-receipt-status');
    status.setAttribute('role', 'status');
    const more = action('More readers', () => load(next));
    more.hidden = true;
    heading.append(node('span', '', 'First opened · Newest first'), refresh);
    panel.append(title, heading, rows, status, more);
    let next, revision = 0;
    function update({ read, total }) {
      title.textContent = 'Read by ' + read.toLocaleString() + ' of ' + total.toLocaleString();
    }
    current.updateReaders = receipts => {
      if (!panel.isConnected || chat !== current) return;
      const previous = title.textContent;
      update(receipts);
      if (panel.open && title.textContent !== previous) load();
    };
    update(current.receipts);
    if (session.canPreviewReceipts) details.bind(title, {...current.target, announcement:true}, null, 'read');
    async function load(after) {
      const request = ++revision;
      const active = () => chat === current && panel.open && panel.isConnected && request === revision;
      refresh.disabled = more.disabled = true;
      notice(status, 'Loading readers…');
      try {
        const page = await api('announcementReaders', { ...current.target, after });
        if (!active()) return;
        update(page);
        if (!after) rows.replaceChildren();
        for (const reader of page.readers) {
          const row = node('li', '');
          const opened = new Date(reader.readAt);
          const stamp = node('time', '', when(reader.readAt) +
            (date(Date.now()) === date(reader.readAt) ? '' : ' · ' + time(reader.readAt)));
          stamp.dateTime = opened.toISOString();
          stamp.title = opened.toLocaleString();
          row.append(node('span', '', reader.name), stamp);
          rows.append(row);
        }
        next = page.next;
        more.hidden = !next;
        notice(status, page.read ? '' : 'No one has opened this announcement yet.');
      } catch (error) {
        if (!active()) return;
        if ([401, 403, 409].includes(error.status)) {
          clearChat();
          notice(alert, 'Reader details are unavailable.');
          return;
        }
        notice(status, 'Couldn’t load readers.', () => load(after));
      } finally {
        if (active()) refresh.disabled = more.disabled = false;
      }
    }
    panel.ontoggle = () => {
      if (panel.open) load();
      else {
        revision++;
        rows.replaceChildren();
        more.hidden = true;
      }
    };
    return panel;
  }

  function messagePhotos(current,entry,stamp) {
    const {task,count,stopped}=entry.feedback;
    if (stopped) return node('span','dm-shared-stop','Photo sharing stopped');
    const open=action(count===1?'View 1 photo':'View '+count+' photos',()=>{
      if (chat!==current || !current.allowed || current.rows.get(entry.id)?.feedback?.stopped) return;
      current.photos?.abort();
      const {project,peer}=current.target;
      const life=current.photos=new AbortController();
      current.photoEntry=entry.id;
      const active=()=>chat===current && !life.signal.aborted && dialog.open && current.allowed;
      openFeedback({user:account,project,task,member:entry.mine?peer:undefined,name:entry.mine?byId('name').textContent:'Your reviews',
        message:{peer,entry:entry.id},signal:life.signal,current:active,
        denied:()=>{if(active()) notice(status,'These photos are no longer available.');},
      });
    });
    open.disabled=!current.allowed;
    open.classList.add('dm-photos');
    open.setAttribute('aria-haspopup','dialog');
    if (entry.mine) {
      if (current.stopEntry===entry.id) stamp.append(node('span','','Stopping…'));
      else if (current.confirmStop===entry.id) {
        stamp.append(action('Cancel',()=>{current.confirmStop=null;render(current,'update');}),
          action('Confirm stop',async()=>{
            if (current.stopEntry || chat!==current) return;
            current.stopEntry=entry.id;
            current.confirmStop=null;
            render(current,'update');
            try {
              await api('stopFeedback',{...current.target,entry:entry.id});
              if (chat!==current) return;
              const row=current.rows.get(entry.id);
              if (row) row.feedback.stopped=true;
              if (current.photoEntry===entry.id) current.photos?.abort();
              notice(status,'Photo sharing stopped. The message stays in the conversation.');
            } catch {
              if (chat===current) notice(status,'Couldn’t confirm the change. Try again.');
            } finally {
              current.stopEntry=null;
              if (chat===current) render(current,'update');
            }
          }));
      } else stamp.append(action('Stop sharing',()=>{current.confirmStop=entry.id;render(current,'update');}));
    }
    return open;
  }

  const newestHearts = (a, b) => (a?.version || 0) > (b?.version || 0) ? a : b;

  function paintHeart(entry) {
    const button = entry.heartButton;
    if (!button) return;
    const { count = 0, mine = false } = entry.hearts || {};
    const active = entry.reacting?.active ?? mine;
    const total = count + Number(active) - Number(mine);
    button.setAttribute('aria-pressed', String(active));
    button.setAttribute('aria-label', 'Heart reaction, ' + total + (total === 1 ? ' heart' : ' hearts'));
    if (entry.heartCount && total) button.removeAttribute('title');
    else button.title = active ? 'Remove your heart' : 'Add a heart';
    if (entry.heartCount) {
      entry.heartCount.hidden = !total;
      entry.heartCount.textContent = total || '';
      entry.heartCount.setAttribute('aria-label', 'Show who reacted with a heart (' + total + ')');
    } else button.lastElementChild.textContent = total || '';
    button.classList.toggle('dm-hearted', total > 0);
  }

  // Apply a tap immediately and serialize writes per message. The latest
  // choice stays visible across live refreshes and rapid changes of mind.
  async function toggleHeart(current, id) {
    details.close();
    const row = current.rows.get(id);
    if (chat !== current || !current.allowed || !current.canHeart || current.leaving || !row) return;
    row.heartButton.closest('.dm-entry')?.querySelector('.dm-heart-error')?.remove();
    if (row.reacting) {
      row.reacting.active = !row.reacting.active;
      paintHeart(row);
      return;
    }
    const pending = row.reacting = { active: !row.hearts?.mine };
    paintHeart(row);
    for (;;) {
      const active = pending.active;
      let result, failure;
      try {
        result = await api(current.group ? 'heartGroup' : 'heart', { ...current.target, entry:id, active });
      } catch (error) {
        failure = error;
      }
      const saved = current.rows.get(id);
      if (chat !== current || saved?.reacting !== pending) return;
      if (result) saved.hearts = newestHearts(saved.hearts, result.hearts);
      if (!failure && current.allowed && !current.leaving && active !== pending.active) continue;
      delete saved.reacting;
      paintHeart(saved);
      if (failure && current.allowed) {
        const message = failure.status === 429 ? 'Wait a minute before reacting again.'
          : 'Couldn’t save your reaction. Try again.';
        const error = node('span', 'dm-heart-error', message);
        error.setAttribute('role','status');
        saved.heartButton?.closest('.dm-entry')?.append(error);
        if ([401,403,409].includes(failure.status)) loadThread(current);
      }
      return;
    }
  }

  function reaction(current, entry) {
    const button = entry.heartButton = node('button', 'dm-heart');
    button.type = 'button';
    button.dataset.entry = entry.id;
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.8 4.9a5.6 5.6 0 0 0-8 0l-.8.9-.9-.9a5.6 5.6 0 0 0-8 8L12 21.5l8.8-8.6a5.6 5.6 0 0 0 0-8Z"/></svg><span></span>';
    button.onclick = () => toggleHeart(current, entry.id);
    entry.heartCount = null;
    if (current.canSeeMessagePeople) {
      const tools = node('div','dm-heart-tools');
      const count = entry.heartCount = node('button','dm-heart-count');
      tools.append(button, count);
      details.bind(count, {...current.target, group:current.group}, entry.id, 'heart', tools);
      paintHeart(entry);
      return tools;
    }
    paintHeart(entry);
    return button;
  }

  function render(current, mode) {
    const focusedHeart = document.activeElement?.closest('.dm-heart')?.dataset.entry;
    const previousHeight = history.scrollHeight;
    const scroll = history.scrollTop;
    const atBottom = previousHeight - scroll - history.clientHeight < 64;
    const nodes = [];
    let day;
    const rows = [...current.rows.values()].sort((a, b) => a.seq - b.seq);
    const latest = rows.at(-1);
    for (const entry of rows) {
      const sentDay = date(entry.sentAt);
      if (day !== sentDay) {
        day = sentDay;
        nodes.push(node('div', 'dm-date', day === date(Date.now()) ? 'Today' : day));
      }
      const line = node('div', 'dm-entry' + (entry.mine ? ' dm-mine' : ''));
      const bubble = node('div', 'dm-bubble', entry.text);
      bubble.dir = 'auto';
      const stamp = node('div', 'dm-stamp', time(entry.sentAt));
      if (current.group && !entry.mine) line.append(node('strong', 'dm-author', entry.author));
      if (entry.mine) {
        if (current.canSeeReceipts) {
          line.dataset.sentSeq = entry.seq;
          const receipt = receiptLabel(entry, current.canSeeMessagePeople);
          if (receipt.tagName === 'BUTTON')
            details.bind(receipt, {...current.target, group:current.group}, entry.id, 'read');
          stamp.append(receipt);
        } else stamp.append(node('span', '', 'Sent'));
      } else if (!entry.readAt && !entry.seen && !entry.acknowledged) bubble.dataset.unread = entry.id;
      if (entry.feedback && !current.announcement) bubble.append(messagePhotos(current,entry,stamp));
      if (current.allowed && current.canHeart) {
        const message = node('div', 'dm-message');
        message.append(bubble, reaction(current, entry));
        line.append(message, stamp);
      } else line.append(bubble, stamp);
      if (entry.nudged && entry.mine && current.canSeeReceipts && current.allowed) {
        const state = nudgeLabels.has(entry.nudgeStatus) ? entry.nudgeStatus : 'unknown';
        const [label,description] = nudgeLabels.get(state);
        const badge = node('span','dm-delivery','Nudge · '+label);
        badge.dataset.status = state;
        badge.title = description;
        stamp.append(badge);
      } else if (entry === latest && current.allowed && current.canNudge && entry.mine && !entry.readAt && !entry.nudged) {
        if (current.sendingNudge) {
          stamp.append(node('span', '', 'Requesting…'));
        } else if (current.confirmNudge === entry.id) {
          const panel = node('div', 'dm-nudge');
          panel.append(
            node(
              'span',
              '',
              'Email ' +
                byId('name').textContent +
                ' a link to Messages? The email will leave out your message text.',
            ),
            action('Cancel', () => {
              current.confirmNudge = null;
              render(current, 'update');
            }),
            action('Send email nudge', () => nudge(current, entry)),
          );
          line.append(panel);
        } else {
          stamp.append(
            action('Email nudge', () => {
              current.confirmNudge = entry.id;
              current.nudgeError = '';
              render(current, 'update');
            }),
          );
          if (current.nudgeError) line.append(node('span', 'dm-stamp', current.nudgeError));
        }
      }
      nodes.push(line);
    }
    if (current.announcement && current.receipts && latest?.mine) nodes.push(readerList(current));
    if (!nodes.length)
      nodes.push(node('div', 'dm-empty', 'Send the first message to ' + byId('name').textContent));
    entries.replaceChildren(...nodes);
    if (focusedHeart) current.rows.get(focusedHeart)?.heartButton?.focus({preventScroll:true});
    byId('earlier').hidden = !current.before;
    if (mode === 'earlier') history.scrollTop = scroll + history.scrollHeight - previousHeight;
    else if (mode === 'first' || mode === 'sent' || atBottom) history.scrollTop = history.scrollHeight;
    else history.scrollTop = scroll;
    checkRead();
  }

  function controls(current) {
    if (!current.allowed || current.rows.get(current.photoEntry)?.feedback?.stopped) current.photos?.abort();
    updateDots();
    block.hidden = !current.exists || current.group;
    byId('people').hidden = !current.group;
    byId('leave').disabled = !!current.pending;
    block.disabled = !!current.pending;
    block.textContent = current.blocked ? 'Unblock' : 'Block';
    block.title = current.blocked
      ? 'Allow messages across projects'
      : 'Stop messages with this person across all projects';
    byId('compose').hidden = !current.allowed;
    if (!current.allowed) {
      resetComposer();
      current.pending = null;
      notice(
        status,
        current.blocked ? 'You blocked this person across all projects.' : 'This conversation is read-only.',
      );
    } else if (!current.pending) notice(status);
    text.disabled = !!current.pending;
    send.disabled = !!current.pending || !text.value.trim();
  }

  // Refresh the visible older page as well as the newest page. The cursor
  // for "Earlier messages" stays independent of these updates.
  function visibleEarlier(current) {
    if (!current.canSeeReceipts || !current.extended) return;
    const bounds = history.getBoundingClientRect();
    let high = 0;
    for (const el of entries.querySelectorAll('[data-sent-seq]')) {
      const seq = Number(el.dataset.sentSeq);
      if (seq > current.latest - 40) break;
      const rect = el.getBoundingClientRect();
      if (rect.top >= bounds.bottom) break;
      if (rect.bottom > bounds.top) high = seq;
    }
    return high ? high + 1 : undefined;
  }

  async function loadThread(current, before) {
    if (chat !== current) return;
    if (current.loading) {
      if (!before) current.refresh = true;
      return;
    }
    current.loading = true;
    byId('earlier').disabled = true;
    try {
      const earlier = !before && visibleEarlier(current);
      const thread = cursor => api(current.group ? 'groupThread' : 'thread', { ...current.target, before:cursor });
      const [result, older] = await Promise.all([
        current.announcement ? api('announcement', current.target) : thread(before),
        earlier ? thread(earlier) : null,
      ]);
      if (chat !== current || current.leaving) return;
      const first = !current.id;
      if (current.announcement && current.receipts && result.receipts && current.updateReaders) {
        current.receipts = result.receipts;
        current.updateReaders(result.receipts);
        return;
      }
      // A sleeping device can miss an entire page of messages. Restore a
      // contiguous history and a working earlier-page cursor after reconnect.
      const gap = !before && current.latest && result.entries[0]?.seq > current.latest + 1;
      if (gap) {
        current.extended = false;
        current.rows.clear();
      }
      if (!before) current.latest = result.entries.at(-1)?.seq || 0;
      current.id = result.id;
      current.allowed = !current.announcement && result.allowed;
      current.canHeart = result.canHeart === true;
      current.exists = !current.announcement && (result.exists || current.rows.size > 0);
      current.blocked = result.blocked;
      current.canNudge = result.canNudge === true;
      current.canSeeReceipts = result.canSeeReceipts === true;
      current.canSeeMessagePeople = result.canSeeMessagePeople === true;
      if (!current.canSeeReceipts) {
        for (const row of current.rows.values()) {
          delete row.readAt;
          delete row.readCount;
        }
      } else if (older?.canSeeReceipts && older.id === current.id) {
        for (const row of older.entries) {
          const prior = current.rows.get(row.id);
          if (prior?.mine && row.mine) {
            if (current.group) prior.readCount = row.readCount;
            else prior.readAt = row.readAt;
          }
        }
      }
      current.receipts = current.announcement && result.receipts;
      if (first || before || !current.extended) current.before = result.before;
      if (before) current.extended = true;
      byId('name').textContent = result.fullName ? fullName(result) : label(result);
      clearDots();
      byId('face').textContent = current.group ? '#' : initials(result);
      byId('study').textContent = result.projectName;
      if (current.group) {
        byId('people').textContent = result.participants.length + ' people';
        byId('participants').replaceChildren(...result.participants.map(p =>
          node('li', '', p.name + (p.me ? ' (You)' : ''))));
      }
      for (const entry of result.entries) {
        const old = current.rows.get(entry.id);
        current.rows.set(entry.id, {
          ...entry,
          hearts: newestHearts(old?.hearts, entry.hearts),
          reacting: old?.reacting,
          ...(old?.feedback?.stopped ? {feedback:old.feedback} : {}),
          acknowledged: old?.acknowledged,
          nudged: entry.nudged || old?.nudged,
          nudgeStatus: entry.nudgeStatus ?? old?.nudgeStatus,
          readAt: entry.readAt || (current.canSeeReceipts ? old?.readAt : undefined),
        });
      }
      controls(current);
      if (current.announcement) notice(status, 'Project announcement · Replies are off.');
      render(current, first || gap ? 'first' : before ? 'earlier' : 'update');
      if (first && current.compose && current.allowed && document.activeElement === history)
        text.focus({ preventScroll: true });
      if (current.announcement) history.scrollTop = 0;
      showInbox();
    } catch (error) {
      if (chat !== current) return;
      if ([401, 403, 409].includes(error.status)) {
        details.close();
        if (current.group) clearGroupContent(current);
        current.allowed = false;
        controls(current);
        notice(status, 'This conversation is unavailable.');
      } else if (!current.pending)
        notice(status, 'Couldn’t load messages.', () => loadThread(current, before));
    } finally {
      current.loading = false;
      if (chat === current) {
        byId('earlier').disabled = false;
        if (current.refresh) {
          current.refresh = false;
          loadThread(current);
        }
      }
    }
  }

  async function chooseMessageProject(current) {
    notice(status, 'Checking shared projects…');
    try {
      const choices = [];
      let after;
      do {
        const result = await api('projects', { peer: current.target.peer, after });
        if (chat !== current) return;
        choices.push(...result.projects);
        after = result.next;
      } while (after);
      const selectProject = study => {
        if (chat !== current || current.target.project) return;
        current.target.project = study.id;
        byId('study').textContent = study.name;
        entries.replaceChildren();
        notice(status, 'Loading messages…');
        history.focus({ preventScroll: true });
        loadThread(current);
      };
      if (choices.length === 1) return selectProject(choices[0]);
      notice(status);
      entries.replaceChildren(node('div','dm-empty',choices.length
        ? 'Choose a project for this conversation.'
        : 'You need a shared active project to message this member.'));
      for (const study of choices) {
        const option = action(study.name, () => selectProject(study));
        option.classList.add('dm-project-option');
        entries.append(option);
      }
    } catch {
      if (chat === current) notice(status, 'Couldn’t load shared projects.', () => chooseMessageProject(current));
    }
  }

  function openChat(person, compose = false) {
    const target = person.announcement || person.group ? { project: person.project, id: person.id }
      : { project: person.project, peer: person.peer };
    clearChat();
    const chosen = !!directory;
    if (directory) leavePicker();
    chat = { target, rows: new Map(), announcement: !!person.announcement, group: !!person.group, compose };
    byId('start').hidden = true;
    byId('chat').hidden = false;
    dialog.classList.add('dm-active');
    byId('face').textContent = person.group ? '#' : initials(person);
    byId('name').textContent = chosen || compose ? fullName(person) : label(person);
    byId('study').textContent = person.projectName || '';
    notice(status, 'Loading messages…');
    history.focus({ preventScroll: true });
    if (compose && !target.project) chooseMessageProject(chat);
    else loadThread(chat);
  }

  async function deliver(current, pending) {
    if (chat !== current || current.busy || !current.allowed || current.leaving) return;
    current.busy = true;
    current.pending = pending;
    controls(current);
    notice(status, 'Sending…');
    try {
      const { entry } = await api(current.group ? 'sendGroup' : 'send', { ...current.target, ...pending });
      if (chat !== current) return;
      current.pending = null;
      current.exists = true;
      current.nudgeError = '';
      current.confirmNudge = null;
      resetComposer();
      const prior = current.rows.get(entry.id);
      current.rows.set(entry.id, { ...entry, readAt: entry.readAt || prior?.readAt,
        hearts: newestHearts(prior?.hearts, entry.hearts), reacting: prior?.reacting });
      controls(current);
      render(current, 'sent');
      text.focus({ preventScroll: true });
      schedule();
    } catch (error) {
      if (chat !== current) return;
      if ([400, 401, 403, 409, 413, 429].includes(error.status)) {
        current.pending = null;
        controls(current);
        if (error.status === 429) notice(status, 'Please wait a minute before sending another message.');
        else if ([400, 413].includes(error.status))
          notice(status, 'Check your message for unsupported characters.');
        else if (current.group && error.status === 409) {
          notice(status, 'Message not sent. Check that this group can still message each other.');
        } else {
          if (current.group) clearGroupContent(current);
          current.allowed = false;
          controls(current);
          notice(status, 'Message not sent. This conversation is unavailable.');
        }
      } else {
        // A timeout might come after the server committed. Retry this exact
        // request instead of generating a new ID for a possible duplicate.
        notice(status, 'Couldn’t confirm sending.', () => deliver(current, pending));
      }
    } finally {
      current.busy = false;
    }
  }

  function clearGroupContent(current) {
    details.close();
    current.rows.clear();
    current.before = null;
    entries.replaceChildren();
    byId('earlier').hidden = true;
    byId('participants').replaceChildren();
    byId('people').textContent = 'Options';
    byId('name').textContent = 'Group unavailable';
    byId('study').textContent = '';
    session.threads.delete(current.target.id);
    showInbox();
  }
  byId('people').onclick = () => {
    const panel = byId('roster');
    panel.hidden = !panel.hidden;
    byId('people').setAttribute('aria-expanded', String(!panel.hidden));
    byId('leave').hidden = false;
    byId('leave-check').hidden = true;
    checkRead();
  };
  byId('leave').onclick = () => {
    byId('leave').hidden = true;
    byId('leave-check').hidden = false;
    byId('stay').focus();
  };
  byId('stay').onclick = () => {
    byId('leave-check').hidden = true;
    byId('leave').hidden = false;
    byId('leave').focus();
  };
  byId('confirm-leave').onclick = async () => {
    const current = chat;
    if (!current?.group || current.pending || current.leaving) return;
    current.leaving = true;
    byId('confirm-leave').disabled = text.disabled = send.disabled = true;
    try {
      await api('leaveGroup', current.target);
      if (chat !== current) return;
      session.threads.delete(current.target.id);
      clearChat();
      showInbox();
      loadInbox();
      byId('new').focus();
    } catch {
      if (chat !== current) return;
      current.leaving = byId('confirm-leave').disabled = false;
      controls(current);
      notice(status, 'Couldn’t confirm you left. Try again.');
    }
  };
  block.onclick = async () => {
    const current = chat;
    if (!current?.exists || current.pending) return;
    block.disabled = true;
    try {
      await api('block', { ...current.target, blocked: !current.blocked });
      if (chat === current) loadThread(current);
    } catch {
      if (chat === current) notice(status, 'Couldn’t update blocking. Try again.');
    } finally {
      block.disabled = false;
    }
  };
  text.oninput = () => {
    resizeComposer();
    send.disabled = !text.value.trim() || !!chat?.pending;
  };
  text.onkeydown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      send.click();
    }
  };
  send.onclick = () => {
    if (!chat?.allowed || chat.pending || !text.value.trim()) return;
    deliver(chat, { text: text.value.trim(), requestId: crypto.randomUUID() });
  };
  byId('earlier').onclick = () => {
    if (chat?.before) loadThread(chat, chat.before);
  };
  byId('back').onclick = () => {
    clearChat();
    showInbox();
    byId('new').focus();
  };
  byId('new').onclick = choose;
  byId('group').onclick = () => {
    if (!session?.canCreateGroup || directory) return;
    clearChat();
    const host = byId('announcement');
    host.hidden = false;
    byId('start').hidden = true;
    dialog.classList.add('dm-active');
    composeGroup(host, api, project, () => {
      clearChat();
      byId('group').focus();
    }, group => {
      openChat(group);
      loadInbox();
    });
  };
  byId('announce').onclick = () => {
    if (!session?.canAnnounce || directory) return;
    clearChat();
    const host = byId('announcement');
    host.hidden = false;
    byId('start').hidden = true;
    dialog.classList.add('dm-active');
    composeAnnouncement(host, api, project, () => {
      clearChat();
      byId('announce').focus();
    }, () => loadInbox());
  };
  byId('cancel').onclick = leavePicker;
  select.onchange = () => {
    search.value = '';
    findPeople();
  };
  search.oninput = () => findPeople(search.value.trim() ? 260 : 0);
  byId('close').onclick = close;
  dialog.oncancel = (event) => {
    event.preventDefault();
    close();
  };
  dialog.onclose = () => {
    if (!dialog.open && session) close();
  };
  history.addEventListener('scroll', () => checkRead(), { passive: true });
  window.addEventListener('resize', () => checkRead());
  window.addEventListener('focus', () => {
    checkRead();
    schedule();
  });
  document.addEventListener('visibilitychange', () => {
    checkRead();
    schedule();
  });
  window.addEventListener('online', schedule);
  window.addEventListener('pagehide', close);
  function open() {
    if (!account || session) return false;
    document.getElementById('tutorialVideo')?.pause();
    session = { threads: new Map(), revision: 0 };
    list.textContent = 'Loading conversations…';
    dialog.showModal();
    fallback();
    loadInbox();
    return true;
  }
  function openDirect(uid, person, study) {
    if (!uid || account?.uid !== uid || !person.id || person.id === uid || !open()) return;
    openChat({ peer: person.id, firstName: person.firstName || 'Member', lastName: person.lastName,
      project: study?.id, projectName: study?.name }, true);
  }
  launcher.onclick = open;
  return { bind, open, openDirect };
}
