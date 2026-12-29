import { manageCompetitions } from './competitions.mjs?v=1';
import { inviteFriend, inviteReport, pendingHelp } from './invites.mjs?v=3';
import { portrait } from './members.mjs?v=4';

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

function crown() {
  const icon = el('span', 'leader-crown');
  icon.setAttribute('role', 'img');
  icon.setAttribute('aria-label', 'First place');
  icon.innerHTML =
    '<svg aria-hidden="true" viewBox="0 0 24 24"><path fill="#ef9b22" stroke="none" d="M1.8 7.3 8 11l4-7 4 7 6.2-3.7L19 18H5Z"/><path fill="#ffdc72" stroke="none" d="m1.8 7 6 4.1L12 4l4.2 7.1 6-4.1-2.8 9H4.6Z"/><path fill="#fff0bd" stroke="none" d="M12 4v12H5l-3-9 5.8 4.1Z"/><path d="M5.5 20h13" stroke="#ffc94a" stroke-width="2.4" stroke-linecap="round"/><g fill="#ffda68" stroke="none"><circle cx="2" cy="7" r="1.7"/><circle cx="12" cy="3.6" r="1.8"/><circle cx="22" cy="7" r="1.7"/></g></svg>';
  return icon;
}

function gift() {
  const icon = el('span', 'ranking-gift');
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="none"><path d="M12 8C1 8 5-3 10 5l2 3c7-14 12 0 0 0Z" stroke="#ffd27a" stroke-width="2.1" stroke-linejoin="round"/><rect x="3" y="10" width="18" height="12" rx="2" fill="#ed6040"/><path d="M3 11h18v3H3Z" fill="#ac3924"/><rect x="1.4" y="7.6" width="21.2" height="5.4" rx="1.4" fill="#ff9061"/><path d="M10 7.6h4V22h-4Z" fill="#ffda82"/></svg>';
  return icon;
}

function prizeNotice() {
  const dialog = el('dialog', 'prize-dialog');
  dialog.setAttribute('aria-label', 'Prize disclaimer');
  const close = el('button', 'contest-close', 'Close');
  close.type = 'button';
  close.onclick = () => dialog.close();
  dialog.append(
    close,
    el('h2', '', 'Prize disclaimer'),
    el('p', '', 'The products in the gift box may differ from those shown in the photo.'),
    el('p', '', 'DermLab reserves the right to withhold a prize in extenuating circumstances.'),
    el(
      'p',
      '',
      'If shipping costs or other logistical challenges make it impractical to send the gift box, we may offer a gift card instead.',
    ),
  );
  return dialog;
}

function prizeTitle(prize, notice) {
  const title = el('strong', '', prize);
  const info = el('button', 'prize-info');
  info.type = 'button';
  info.setAttribute('aria-label', 'Prize disclaimer');
  info.setAttribute('aria-haspopup', 'dialog');
  info.innerHTML =
    '<span aria-hidden="true">*</span><svg aria-hidden="true" viewBox="0 0 20 20"><circle cx="10" cy="10" r="8.5"/><path d="M10 9v5M10 6v.2" stroke-width="2"/></svg>';
  info.onclick = () => notice.showModal();
  title.append(info);
  return title;
}

function heading(board, notice) {
  const box = el('div', 'contest-heading');
  const title = el('h2', '', 'Monthly Leaderboard');
  const period = el('div', 'contest-end', board.ended ? 'Ended on ' : 'Ends on ');
  const end = el('time', '', date.format(new Date(board.endDate + 'T00:00:00Z')));
  end.dateTime = board.endDate;
  period.append(end);
  const prize = el('div', 'contest-prize');
  const gift = el('img', 'contest-gift');
  gift.src = '/assets/dermatology-gift-box.webp';
  gift.alt = 'Example gift box with skincare products';
  gift.width = 1448;
  gift.height = 1086;
  gift.decoding = 'async';
  const copy = el('div', 'prize-copy');
  copy.append(
    el(
      'span',
      '',
      board.ended ? 'Contest prize' : board.prize === 'Dermatology Surprise Gift Box'
        ? 'Top winners gets a '
        : board.winners > 1 ? 'Top ' + board.winners + ' reviewers each get a ' : 'The winner gets a ',
    ),
    prizeTitle(board.prize, notice),
  );
  prize.append(copy, gift);
  box.append(title, period, prize);
  return box;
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

function publicPortrait(blurred) {
  const face = el('span', 'member-avatar guest-portrait');
  face.setAttribute('aria-hidden', 'true');
  if (blurred) {
    const image = new Image();
    image.alt = '';
    image.onerror = () => image.remove();
    image.src = 'data:image/webp;base64,' + blurred;
    face.append(image);
  }
  return face;
}

function ranking(board, openMember, help, expanded = false, guest = false) {
  const { leaders, trophyRanks = [1, 2] } = board;

  const box = el('div', 'ranking');
  const labels = el('div', 'ranking-labels');
  labels.setAttribute('aria-hidden', 'true');
  labels.append(el('span', '', 'Reviewer'), el('span', '', 'Validated points'));
  const list = el('ol', 'ranking-list');
  list.setAttribute('aria-label', 'Validated points');
  const top = leaders.slice(0, 25);
  const preview = top.slice(0, 3);
  const nearby = guest ? [] : (board.nearby || []).slice(0, 5);
  // The private comparison sits between real rows without taking one of
  // the 25 official places or changing the trophy and prize positions.
  const ownRow = !guest && board.comparison;
  if (ownRow?.you) {
    const { offset } = ownRow;
    if (offset < 25) top.splice(offset, 0, ownRow);
    else nearby.splice(offset - 25, 0, ownRow);
  }
  const displayed = top.concat(nearby);
  for (const [index, person] of displayed.entries()) {
    if (index === top.length) {
      const gap = el('li', 'ranking-gap', '…');
      gap.setAttribute('aria-label', 'Around your position');
      list.append(gap);
    }
    const name = guest ? '' : [person.firstName, person.lastName].filter(Boolean).join(' ');
    const row = el('li', 'ranking-row');
    const comparison = person === ownRow;
    if (comparison) {
      row.classList.add('ranking-comparison');
      row.title = 'Unranked · Visible only to you';
    } else {
      row.dataset.rank = person.rank;
      row.value = person.rank;
    }
    if (comparison ? index < 3 : preview.includes(person)) row.classList.add('ranking-preview');
    const label = el('div', 'ranking-name');
    if (guest) {
      const placeholder = el('span', 'guest-name');
      placeholder.setAttribute('aria-hidden', 'true');
      label.append(placeholder);
    } else label.append(el('span', '', name));
    if (!comparison && person.rank === 1) label.append(crown());
    const place = el('span', 'ranking-position');
    if (comparison) {
      place.setAttribute('role', 'img');
      place.setAttribute('aria-label', 'Unranked');
    } else {
      if (trophyRanks.includes(person.rank)) place.append(trophy(person.rank));
      place.append(el('span', 'rank-number', person.rank));
    }
    if (openMember && person.member) {
      const open = el('button', 'open-ranked-member', '');
      open.type = 'button';
      open.setAttribute('aria-label', 'Open profile for ' + name);
      open.onclick = () => openMember(person.member);
      label.append(open);
    }
    if (!guest && person.you) {
      row.classList.add('ranking-self');
      label.append(el('small', 'you-chip', 'You'));
    }
    const score = el('strong', 'ranking-score', person.score.toLocaleString());
    const group = el('div', 'score-pair');
    if (!comparison && person.rank >= 1 && person.rank <= 3) group.append(gift());
    group.append(score);
    if (!guest && person.you && board.personal && !openMember) group.append(pendingScore(board.personal, help));
    row.append(place, guest ? publicPortrait(person.blurred) : portrait(person), label, group);
    list.append(row);
  }
  if (displayed.length) box.append(labels, list);
  else
    box.append(el('p', 'contest-empty', 'The first scores will appear when photos reach a final decision.'));
  if (!guest && board.personal && !openMember) {
    const i = displayed.findIndex((item) => item.you);
    if (i < 0 || (i >= 3 && !expanded)) {
      const own = el('div', 'private-points' + (i >= 3 ? ' compact-own' : ''));
      const pair = el('div', 'score-pair');
      pair.append(
        el('strong', 'ranking-score', board.personal.score.toLocaleString()),
        pendingScore(board.personal, help),
      );
      own.append(el('small', 'you-chip', 'You'), pair);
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
  modal.setAttribute('aria-label', 'Top 25 reviewers');
  const close = el('button', 'contest-close', 'Close');
  close.type = 'button';
  close.onclick = () => modal.close();
  const body = el('div', 'contest-content');
  modal.append(close, body);
  const expand = el('button', 'contest-expand', 'View top 25');
  expand.type = 'button';
  expand.setAttribute('aria-haspopup', 'dialog');
  modal.onclose = () => {
    if (!modal.open) body.replaceChildren();
  };
  host.querySelector('.screening-panel').after(card);
  const panel = el('div', 'contest-content');
  const notice = prizeNotice();
  card.append(panel, modal, notice);
  let timer,
    waiting = false,
    retries = 0,
    chosen,
    editor;
  const admin = !!openMember;
  const invite = () => inviteFriend(host, send, target);

  const link = el('button', 'text project-invite', admin ? 'View invites' : 'Invite a friend');
  link.type = 'button';
  link.setAttribute('aria-haspopup', 'dialog');
  link.onclick = () => (admin ? inviteReport(host, send) : invite());
  host.querySelector('.screening-panel').append(link);
  let manage;
  function openManager(id) {
    if (!active() || editor?.open) return;
    editor = manageCompetitions(
      host,
      send,
      () => {
        chosen = undefined;
        load();
      },
      id,
    );
  }
  if (admin) {
    manage = el('button', 'text manager-link', 'Manage leaderboard');
    manage.type = 'button';
    manage.setAttribute('aria-haspopup', 'dialog');
    manage.onclick = () => openManager();
    host.querySelector('.project-actions').append(manage);
  }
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
    if (!response.ok) {
      const error = new Error();
      if ([400, 409].includes(response.status)) error.display = (await response.json()).error;
      throw error;
    }
    return response.json();
  }
  const controller = new AbortController();
  const { signal } = controller;
  const active = () => current() && !signal.aborted;
  function hide() {
    if (notice.open) notice.close();
    if (modal.open) modal.close();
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
    manage?.remove();
    editor?.close();
    editor?.remove();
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
    const help = (n) => pendingHelp(host, n, invite, board.pointsPerPhoto ?? 1);
    const more = board.leaders.length > 0 || !!board.comparison;
    expand.textContent = board.leaders.length >= 25 ? 'View top 25' : 'View leaderboard';
    panel.replaceChildren(heading(board, notice), ranking(board, openMember, help));
    if (!more && modal.open) modal.close();
    if (more) panel.append(expand);
    card.classList.toggle('expandable', more);
    card.hidden = false;
    if (modal.open) body.replaceChildren(heading(board, notice), ranking(board, openMember, help, true));
    expand.onclick = () => {
      if (!active() || modal.open) return;
      body.replaceChildren(heading(board, notice), ranking(board, openMember, help, true));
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
        edit.onclick = () => openManager(board.id);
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

// Public standings have their own unauthenticated, fixed-purpose endpoint.
// No profile or private leaderboard request is made from this view.
export function showGuestLeaderboard(box, target, current, signIn) {
  const card = el('aside', 'contest guest-board');
  card.setAttribute('aria-label', 'Leaderboard preview');
  card.hidden = true;
  box.after(card);
  const panel = el('div', 'contest-content');
  const modal = el('dialog', 'contest-modal');
  modal.setAttribute('aria-label', 'Leaderboard');
  const closer = el('button', 'contest-close', 'Close');
  closer.type = 'button';
  closer.onclick = () => modal.close();
  const body = el('div', 'contest-content');
  modal.append(closer, body);
  modal.onclose = () => body.replaceChildren();
  const notice = prizeNotice();
  const login = el('button', 'text guest-signin', 'Sign in to view reviewer names');
  login.type = 'button';
  login.onclick = signIn;
  const help = el('p', 'guest-note', 'Reviewer names are visible to approved members.');
  card.append(panel, help, login, modal, notice);
  const controller = new AbortController();
  const { signal } = controller;
  let timer,
    waiting = false,
    board;
  const expand = el('button', 'contest-expand', 'View leaderboard');
  expand.type = 'button';
  expand.setAttribute('aria-haspopup', 'dialog');
  function render(container, full = false) {
    container.replaceChildren(heading(board, notice), ranking(board, null, null, full, true));
  }
  expand.onclick = () => {
    if (!board || modal.open || !current()) return;
    render(body, true);
    modal.showModal();
    modal.scrollTop = 0;
  };
  function clear() {
    if (modal.open) modal.close();
    if (notice.open) notice.close();
    panel.replaceChildren();
    body.replaceChildren();
    board = null;
    card.hidden = true;
  }
  async function load() {
    if (waiting || !current() || signal.aborted || document.hidden) return;
    waiting = true;
    clearTimeout(timer);
    let delay = 60000;
    try {
      const response = await fetch(
        'https://dermlab-review-11533392174.us-central1.run.app/leaderboard-preview',
        {
          method: 'POST',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          cache: 'no-store',
          redirect: 'error',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ project: target.project, task: target.task }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        },
      );
      if (!response.ok) throw Error();
      const { leaderboard } = await response.json();
      if (!current() || signal.aborted) return;
      if (!leaderboard || leaderboard.endsAt <= Date.now()) return clear();
      board = leaderboard;
      render(panel);
      card.hidden = false;
      const more = board.leaders.length > 3;
      if (more) {
        expand.textContent = board.leaders.length === 25 ? 'View top 25' : 'View leaderboard';
        panel.append(expand);
      }
      card.classList.toggle('expandable', more);
      if (modal.open) render(body, true);
      delay = Math.max(1000, Math.min(delay, board.endsAt - Date.now() + 50));
    } catch {
      clear();
    } finally {
      waiting = false;
      if (current() && !signal.aborted) timer = setTimeout(load, delay);
    }
  }
  document.addEventListener(
    'visibilitychange',
    () => {
      if (!document.hidden) load();
    },
    { signal },
  );
  window.addEventListener('pagehide', clear, { signal });
  window.addEventListener(
    'pageshow',
    (e) => {
      if (e.persisted) load();
    },
    { signal },
  );
  load();
  return () => {
    clearTimeout(timer);
    controller.abort();
    clear();
    card.remove();
  };
}
