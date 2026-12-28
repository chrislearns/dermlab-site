import { inviteFriend, inviteReport, pendingHelp } from './invites.mjs?v=1';
import { portrait } from './members.mjs?v=2';

const endpoint = 'https://dermlab-review-11533392174.us-central1.run.app/review';
const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' });

function el(tag, style, text = '') {
  const element = document.createElement(tag);
  element.className = style;
  element.textContent = text;
  return element;
}

function trophy(rank) {
  const cup = el('span', 'ranking-cup');
  cup.setAttribute('aria-label', 'Trophy');
  cup.setAttribute('role', 'img');
  cup.dataset.place = rank;
  cup.innerHTML =
    '<svg aria-hidden="true" viewBox="0 0 24 24"><path stroke-width="2" d="M7 5H2.5v1c0 4 2.3 6 5.7 6m8.8-7h4.5v1c0 4-2.3 6-5.7 6M12 14v5"/><path fill="currentColor" stroke="none" d="M5.5 2h13v5c0 5.5-3.6 8.3-6.5 8.3S5.5 12.5 5.5 7ZM9 17h6l.7 2.5H18V22H6v-2.5h2.3Z"/><path fill="#fff" opacity=".52" stroke="none" d="M7.5 4h1.8c-.3 4.6.2 6 1.2 8.1C8.7 10.9 7.5 9.2 7.5 4"/></svg>';
  return cup;
}

function heading(board) {
  const box = el('div', 'contest-heading');
  const title = el('h2', 'contest-end', board.ended ? 'Ended on ' : 'Ends on ');
  const end = el('time', '', date.format(new Date(board.endDate + 'T00:00:00Z')));
  end.dateTime = board.endDate;
  title.append(end);
  const prize = el('div', 'contest-prize');
  const gift = el('span', 'contest-gift');
  gift.innerHTML =
    '<svg aria-hidden="true" viewBox="0 0 105 91" stroke="none"><g fill="#ffd697"><path d="M18 8q0 10-9 10 9 0 9 10 0-10 9-10-9 0-9-10M92 40q0 8-7 8 7 0 7 8 0-8 7-8-7 0-7-8M81 2q0 6-6 6 6 0 6 6 0-6 6-6-6 0-6-6"/><circle cx="12" cy="57" r="2"/><circle cx="92" cy="26" r="1.6"/></g><g transform="rotate(10 54 47)"><path d="M50 33C6 36 28-6 48 22l5 10c9-35 44-13 13 0Z" fill="#9a3525" stroke="#ffba79" stroke-width="6"/><path d="M25 40h57v33l-20 11-37-8Z" fill="#ff7140"/><path d="M62 49l20-9v33L62 84Z" fill="#ba3725"/><path d="M25 41l57-1v12L62 62l-37-9Z" fill="#832119" opacity=".48"/><path d="M39 49l11 2v30L39 79zm30 5 6-3v26l-6 3Z" fill="#ffd38e"/><path d="M20 34l23-9 44 7-24 11Z" fill="#ffb77a"/><path d="M20 34l43 9v14l-43-9Z" fill="#ff8550"/><path d="M63 43l24-11v14L63 57Z" fill="#e05434"/><path d="M35 37l23-10 11 2-23 10v14l-11-2Z" fill="#ffe4a1"/><path d="M32 29l39 10v14l7-3V36L39 27Z" fill="#ffcd82"/><circle cx="53" cy="30" r="5.6" fill="#ffdf9a"/></g></svg>';
  const copy = el('div', 'prize-copy');
  copy.append(
    el('span', '', board.ended ? 'Contest prize' : 'The winner gets a'),
    el('strong', '', board.prize),
  );
  prize.append(copy, gift);
  box.append(title, prize);
  return box;
}

function settings(board, save) {
  const editor = el('dialog', 'contest-settings');
  editor.setAttribute('aria-label', 'Leaderboard settings');
  const form = el('form', '');
  const title = el('h2', '', 'Leaderboard settings');
  const name = el('label', '', 'Prize');
  const prize = el('input', '');
  prize.maxLength = 68;
  prize.required = true;
  prize.value = board.prize;
  name.append(prize);
  const medals = el('fieldset', '');
  medals.append(el('legend', '', 'Show trophies beside these places'));
  const ranks = el('div', 'trophy-options');
  for (let rank = 1; rank <= 10; rank++) {
    const label = el('label', '');
    const box = el('input', '');
    box.type = 'checkbox';
    box.value = rank;
    box.checked = board.trophyRanks.includes(rank);
    label.append(box, el('span', '', rank));
    ranks.append(label);
  }
  medals.append(ranks);
  const hint = el('p', '', 'Trophies are for recognition. The winner receives the prize.');
  const status = el('p', '');
  status.setAttribute('role', 'status');
  const actions = el('div', 'actions');
  const submit = el('button', 'primary', 'Save settings');
  const cancel = el('button', 'text', 'Cancel');
  cancel.type = 'button';
  cancel.onclick = () => editor.close();
  actions.append(submit, cancel);
  form.append(title, name, medals, hint, status, actions);
  editor.append(form);
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (!prize.value.trim()) {
      prize.focus();
      status.textContent = 'Enter a prize.';
      return;
    }
    const trophyRanks = Array.from(ranks.querySelectorAll(':checked'), (input) => Number(input.value));
    submit.disabled = cancel.disabled = true;
    status.textContent = 'Saving…';
    try {
      await save({
        period: board.id,
        appearanceRevision: board.appearanceRevision,
        prize: prize.value.trim(),
        trophyRanks,
      });
      editor.close();
    } catch {
      status.textContent = 'Could not save. Reopen settings to check for changes.';
      cancel.disabled = submit.disabled = false;
    }
  };
  return editor;
}

function pendingScore(personal, help) {
  const wrap = el('div', 'pending-wrap');
  const description = 'How do I get these (tap for info)';
  const hint = el('span', 'points-tooltip', description);
  hint.setAttribute('role', 'tooltip');
  const points = el('button', 'pending-chip');
  points.type = 'button';
  points.setAttribute('aria-label', personal.pending.toLocaleString() + ' pending points. ' + description);
  points.setAttribute('aria-haspopup', 'dialog');
  points.append(el('span', '', '+' + personal.pending.toLocaleString()), el('span', 'help-icon', '?'));
  points.onclick = () => help(personal.pending);
  wrap.append(points, hint);
  return wrap;
}

function ranking(board, openMember, help, expanded = false) {
  const { leaders, trophyRanks = [1, 2] } = board;

  const box = el('div', 'ranking');
  const labels = el('div', 'ranking-labels');
  labels.setAttribute('aria-hidden', 'true');
  labels.append(el('span', '', 'Reviewer'), el('span', '', 'Validated points'));
  const list = el('ol', 'ranking-list');
  list.setAttribute('aria-label', 'Validated points');
  for (const person of leaders.slice(0, 10)) {
    const name = [person.firstName, person.lastName].filter(Boolean).join(' ');
    const row = el('li', 'ranking-row');
    row.dataset.rank = person.rank;
    row.value = person.rank;
    const label = el('div', 'ranking-name');
    label.append(el('span', '', name));
    if (trophyRanks.includes(person.rank)) label.append(trophy(person.rank));
    if (openMember && person.member) {
      const open = el('button', 'open-ranked-member', '');
      open.type = 'button';
      open.setAttribute('aria-label', 'Open profile for ' + name);
      open.onclick = () => openMember(person.member);
      label.append(open);
    }
    if (person.you) {
      row.classList.add('ranking-self');
      label.append(el('small', '', 'You'));
    }
    const score = el('strong', 'ranking-score', person.score.toLocaleString());
    const group = el('div', 'score-pair');
    group.append(score);
    if (person.you && board.personal && !openMember) group.append(pendingScore(board.personal, help));
    row.append(el('span', 'ranking-position', person.rank), portrait(person), label, group);
    list.append(row);
  }
  if (leaders.length) box.append(labels, list);
  else box.append(el('p', 'contest-empty', 'The first scores will appear when photos reach a final decision.'));
  if (board.personal && !openMember) {
    const i = leaders.findIndex((item) => item.you);
    if (i < 0 || (i >= 3 && !expanded)) {
      const own = el('div', 'private-points' + (i >= 3 ? ' compact-own' : ''));
      const pair = el('div', 'score-pair');
      pair.append(
        el('strong', 'ranking-score', board.personal.score.toLocaleString()),
        pendingScore(board.personal, help),
      );
      own.append(el('span', '', board.personal.excluded ? 'Your points · Unranked' : 'Your points'), pair);
      box.append(own);
    }
  }
  return box;
}

// Only a server-authorized member response supplies names and thumbnails.
// Nothing survives leaving the project, a sign-out or a failed access recheck.
export function showLeaderboard(host, user, target, current, watch, openMember) {
  const card = el('aside', 'contest');
  card.setAttribute('aria-label', 'Review leaderboard');
  card.hidden = true;
  const modal = el('dialog', 'contest-modal');
  modal.setAttribute('aria-label', 'Top 10 reviewers');
  const close = el('button', 'contest-close', 'Close');
  close.type = 'button';
  close.onclick = () => modal.close();
  const body = el('div', 'contest-content');
  modal.append(close, body);
  const expand = el('button', 'contest-expand', 'View top 10');
  expand.type = 'button';
  expand.setAttribute('aria-haspopup', 'dialog');
  modal.onclose = () => {
    if (!modal.open) body.replaceChildren();
  };
  host.querySelector('.screening-panel').after(card);
  const panel = el('div', 'contest-content');
  card.append(panel, modal);
  let timer,
    waiting = false,
    retries = 0,
    chosen,
    editor;
  const admin = !!openMember;
  const invite = () => inviteFriend(host, send, target);
  const help = (n) => pendingHelp(host, n, invite);
  const link = el('button', 'text project-invite', admin ? 'View invites' : 'Invite a friend');
  link.type = 'button';
  link.setAttribute('aria-haspopup', 'dialog');
  link.onclick = () => (admin ? inviteReport(host, send) : invite());
  host.querySelector('.screening-panel').append(link);
  async function send(input) {
    const token = await user.getIdToken();
    const response = await fetch(endpoint, {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...target, ...(admin ? { admin: true } : {}), ...input }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    });
    if ([401, 403].includes(response.status)) stop();
    if (!response.ok) throw Error();
    return response.json();
  }
  const controller = new AbortController();
  const { signal } = controller;
  const active = () => current() && !signal.aborted;
  function hide() {
    if (modal.open) modal.close();
    if (editor?.open) editor.close();
    body.replaceChildren();
    panel.replaceChildren();
    card.hidden = true;
  }
  function stop() {
    clearTimeout(timer);
    controller.abort();
    hide();
    card.remove();
    link.remove();
    for (const dialog of host.querySelectorAll('.invite-dialog')) {
      dialog.close();
      dialog.remove();
    }
  }
  function schedule(ms) {
    clearTimeout(timer);
    if (active()) timer = setTimeout(load, ms);
  }
  function paint(board) {
    const more = board.leaders.length > 0;
    expand.textContent = board.leaders.length > 3 ? 'View top 10' : 'View leaderboard';
    panel.replaceChildren(heading(board), ranking(board, openMember, help));
    if (!more && modal.open) modal.close();
    if (more) panel.append(expand);
    card.classList.toggle('expandable', more);
    card.hidden = false;
    if (modal.open) body.replaceChildren(heading(board), ranking(board, openMember, help, true));
    expand.onclick = () => {
      if (!active() || modal.open) return;
      body.replaceChildren(heading(board), ranking(board, openMember, help, true));
      modal.showModal();
      modal.scrollTop = 0;
    };
    if (admin) {
      if (board.periods?.length > 1) {
        const select = el('select', 'contest-period');
        select.setAttribute('aria-label', 'Leaderboard period');
        for (const p of board.periods)
          select.add(
            new Option(
              'Through ' + date.format(new Date(p.endDate + 'T00:00:00Z')),
              p.id,
              false,
              p.id === board.id,
            ),
          );
        select.onchange = () => {
          chosen = select.value;
          load();
        };
        panel.append(select);
      }
      if (!board.ended) {
        const edit = el('button', 'text edit-contest', 'Leaderboard settings');
        edit.type = 'button';
        edit.setAttribute('aria-haspopup', 'dialog');
        edit.onclick = () => {
          editor = settings(board, async (data) => {
            const next = await send({ action: 'setLeaderboardDisplay', ...data });
            if (active()) paint({ ...board, ...next });
          });
          editor.onclose = () => {
            editor.remove();
            load();
          };
          card.append(editor);
          editor.showModal();
        };
        panel.append(edit);
      }
    }
  }
  async function load() {
    if (!active() || waiting || document.hidden) return;
    waiting = true;
    try {
      const { leaderboard, updating } = await send({ action: 'leaderboard', period: chosen });
      if (!active()) return;
      if (updating) {
        hide();
        panel.prepend(el('p', 'contest-empty', 'Updating standings…'));
        card.hidden = false;
        return schedule(2000);
      }
      retries = 0;
      if (!leaderboard) {
        hide();
        return schedule(300000);
      }
      paint(leaderboard);
      schedule(
        !leaderboard.ended && leaderboard.endsAt
          ? Math.min(90000, Math.max(5000, leaderboard.endsAt - Date.now() + 100))
          : 90000,
      );
    } catch {
      if (!active()) return;
      hide();
      const retry = el('button', 'text', 'Reload leaderboard');
      retry.type = 'button';
      retry.onclick = load;
      panel.prepend(retry);
      card.hidden = false;
      if (retries++ < 2) schedule(12000);
    } finally {
      waiting = false;
    }
  }
  document.addEventListener(
    'visibilitychange',
    () => {
      if (!document.hidden) load();
    },
    { signal },
  );
  window.addEventListener('pagehide', hide, { signal });
  window.addEventListener(
    'pageshow',
    (e) => {
      if (e.persisted) load();
    },
    { signal },
  );
  if (admin) window.addEventListener('dermlab-eligibility', load, { signal });
  const stopWatch = watch?.((data) => {
    if (data?.status !== 'accepted' || data.revokedAt) stop();
  }, stop);
  load();
  return () => {
    stopWatch?.();
    stop();
  };
}
