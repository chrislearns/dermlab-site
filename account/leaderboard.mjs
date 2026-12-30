import { manageCompetitions } from './competitions.mjs?v=5';
import { inviteFriend, inviteReport, pendingHelp } from './invites.mjs?v=5';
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

const chipOptions = [
  ['pending', 'Pending points'], ['accuracy', 'Accuracy'], ['online', 'Online status'],
  ['awards', 'Prize icons'], ['you', '“You” label'], ['earned', 'My points earned'], ['deducted', 'My deductions'],
];

// Presentation only. Never persist standings or put these preferences in
// the shared competition settings. Both sizes of the admin board share them.
function adminChips(user, target, card, signal) {
  const key = ['dermlab', 'chips', user.uid, target.project, target.task].join('.');
  const hidden = new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(saved)) for (const [id] of chipOptions) if (saved.includes(id)) hidden.add(id);
  } catch { /* Private browsing can disable storage. */ }
  const visible = id => !hidden.has(id);
  const closeOutside = event => {
    for (const menu of card.querySelectorAll('.chip-settings[open]')) {
      if (!menu.contains(event.target)) menu.open = false;
    }
  };
  document.addEventListener('pointerdown', closeOutside, {capture:true, signal});
  document.addEventListener('focusin', closeOutside, {signal});
  document.addEventListener('keydown', event => {
    const menu = card.querySelector('.chip-settings[open]');
    if (event.key !== 'Escape' || !menu) return;
    event.preventDefault();
    event.stopPropagation();
    menu.open = false;
    menu.querySelector('summary').focus({preventScroll:true});
  }, {capture:true, signal});
  function controls(refresh) {
    const menu = el('details', 'chip-settings');
    const toggle = el('summary', '', 'Chips');
    toggle.setAttribute('aria-label', 'Leaderboard chips');
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 18 18');
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = '<path d="M2 5h4m4 0h6M2 13h7m4 0h3"/><circle cx="8" cy="5" r="2"/><circle cx="11" cy="13" r="2"/>';
    toggle.prepend(icon);
    const options = el('div', 'chip-options');
    function change(ids, checked) {
      for (const id of ids) checked ? hidden.delete(id) : hidden.add(id);
      for (const input of card.querySelectorAll('.chip-options input')) input.checked = visible(input.value);
      try { localStorage.setItem(key, JSON.stringify([...hidden])); } catch { /* Keep the in-memory choice. */ }
      dismissExplanation?.();
      refresh();
    }
    const actions = el('div', 'chip-actions');
    for (const [text, checked] of [['Show all', true], ['Hide all', false]]) {
      const button = el('button', '', text);
      button.type = 'button';
      button.onclick = () => change(chipOptions.map(([id]) => id), checked);
      actions.append(button);
    }
    options.append(actions);
    for (const [id, text] of chipOptions) {
      const label = el('label', '', text);
      const input = el('input');
      input.type = 'checkbox';
      input.value = id;
      input.checked = visible(id);
      input.onchange = () => change([id], input.checked);
      label.append(input);
      options.append(label);
    }
    menu.append(toggle, options);
    return menu;
  }
  return {visible, controls};
}

function heading(board, notice, controls) {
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
  if (controls) {
    const line = el('div', 'contest-title');
    line.append(title, controls);
    box.append(line);
  } else box.append(title);
  box.append(period, prize);
  return box;
}

function pendingScore({ pending }, help) {
  const wrap = el('div', 'pending-wrap');
  const points = el('button', 'pending-chip');
  points.type = 'button';
  const label = pending.toLocaleString() + (pending === 1 ? ' pending point' : ' pending points');
  points.append(el('span', '', '+' + pending.toLocaleString()), el('span', 'help-icon', '?'));
  wrap.append(points);
  if (help) {
    const description = 'How do I get these (tap for info)';
    const hint = el('span', 'points-tooltip', description);
    hint.setAttribute('role', 'tooltip');
    points.setAttribute('aria-label', label + '. ' + description);
    points.setAttribute('aria-haspopup', 'dialog');
    points.onclick = () => help(pending);
    wrap.append(hint);
  } else {
    explain(points, label, 'Estimated points for this reviewer’s unfinished photos. Only validated points count toward rank.');
  }
  return wrap;
}

// A single floating explanation can cross the scrollable list boundary
// without affecting either the row height or the current scroll position.
let dismissExplanation;
function infoChip(style, label, explanation) {
  const button = el('button', style, label);
  button.type = 'button';
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('viewBox', '0 0 16 16');
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = '<circle cx="8" cy="8" r="6.5"/><path d="M8 7.25v4M8 4.7v.2"/>';
  button.append(icon);
  return explain(button, label, explanation);
}

function explain(button, label, explanation) {
  button.setAttribute('aria-label', label + '. ' + explanation);
  button.setAttribute('aria-expanded', 'false');
  let listeners;
  const hide = () => {
    if (!listeners) return;
    listeners.abort();
    listeners = null;
    dismissExplanation = null;
    button.setAttribute('aria-expanded', 'false');
  };
  const show = () => {
    if (listeners || !button.isConnected) return;
    dismissExplanation?.();
    dismissExplanation = hide;
    listeners = new AbortController();
    const { signal } = listeners;
    const note = el('div', 'point-explanation', explanation);
    note.setAttribute('role', 'tooltip');
    note.setAttribute('popover', 'manual');
    button.closest('.ranking-row, .private-points').append(note);
    note.showPopover?.();
    button.setAttribute('aria-expanded', 'true');
    function position() {
      const anchor = button.getBoundingClientRect();
      const { width, height } = note.getBoundingClientRect();
      const center = anchor.left + anchor.width / 2;
      const left = Math.max(10, Math.min(center - width / 2, document.documentElement.clientWidth - width - 10));
      const below = anchor.top < height + 20 && innerHeight - anchor.bottom > anchor.top;
      const top = below ? anchor.bottom + 9 : anchor.top - height - 9;
      note.classList.toggle('below', below);
      note.style.left = left + 'px';
      note.style.top = Math.max(6, Math.min(top, innerHeight - height - 6)) + 'px';
      note.style.setProperty('--tip', Math.max(12, Math.min(width - 12, center - left)) + 'px');
    }
    position();
    signal.addEventListener('abort', () => note.remove(), { once: true });
    document.addEventListener('pointerdown', event => {
      if (!button.contains(event.target)) hide();
    }, { capture: true, signal });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      hide();
    }, { capture: true, signal });
    // Ignore queued events from scrolling the chip into view. Track actual
    // offsets so opening animations and unrelated scrolling don't dismiss it.
    for (let parent = button.parentElement; parent; parent = parent.parentElement) {
      for (const animation of parent.getAnimations()) {
        if (animation.animationName === 'enter' && animation.playState === 'running')
          animation.addEventListener('finish', position, { once: true, signal });
      }
      const { scrollLeft, scrollTop } = parent;
      const target = parent === document.scrollingElement ? document : parent;
      target.addEventListener('scroll', () => {
        if (parent.scrollLeft !== scrollLeft || parent.scrollTop !== scrollTop) hide();
      }, { passive: true, signal });
    }
    window.addEventListener('resize', hide, { signal });
  };
  let collapse = false;
  button.onpointerdown = event => {
    collapse = event.pointerType === 'touch' && button.getAttribute('aria-expanded') === 'true';
  };
  button.onpointerenter = event => { if (event.pointerType === 'mouse') show(); };
  button.onpointerleave = event => { if (event.pointerType === 'mouse') hide(); };
  button.onfocus = () => { if (button.matches(':focus-visible')) show(); };
  button.onblur = hide;
  button.onclick = event => {
    if (event.pointerType === 'touch' && collapse) hide();
    else show();
    collapse = false;
  };
  return button;
}

function scoreDetails(board, visible = () => true) {
  const { earned, lost } = board.breakdown;
  const rate = board.pointsPerPhoto, penalty = board.sameTierPenalty;
  const details = el('div', 'point-details');
  const format = n => n.toLocaleString();
  const chip = (style, label, explanation) => {
    if (visible(style)) details.append(infoChip('point-change ' + style, label, explanation));
  };
  const credits = earned / rate, deductions = penalty ? lost / penalty : 0;
  const split = board.unsurePoints != null && board.unsurePoints !== rate;
  const explanation = split
    ? format(board.breakdown.regular) + ' regular × ' + format(rate) + ' + ' +
      format(board.breakdown.unsure) + ' Unsure × ' + format(board.unsurePoints) + ' points. Includes late votes.'
    : format(credits) + (credits === 1 ? ' finalized credit' : ' finalized credits') +
      ' × ' + format(rate) + (rate === 1 ? ' point.' : ' points.') + ' Unsure and late votes count.';
  chip('earned', '+' + format(earned), explanation);
  chip('deducted', '−' + format(lost), penalty
    ? format(deductions) + (deductions === 1 ? ' same-tier overturn' : ' same-tier overturns') +
      ' × ' + format(penalty) + ' points deducted. Only finalized photos count. Higher-tier changes carry no penalty.'
    : 'This contest has no point deductions. A same-tier overturn earns no credit.');
  return details;
}

function accuracyChip({ matches, total }) {
  const percent = total ? (matches / total).toLocaleString(undefined, {
    style: 'percent', maximumFractionDigits: 1,
  }) : '—';
  const explanation = total
    ? matches.toLocaleString() + ' of ' + total.toLocaleString() +
      ' counted Yes/No votes matched the final decision across all tiers.'
    : 'No counted Yes/No votes with a final Yes/No decision yet.';
  return infoChip('accuracy-chip', percent + ' accuracy', explanation);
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

function ranking(board, openMember, help, expanded = false, guest = false, loadMore, visible = () => true) {
  const { leaders, trophyRanks = [1, 2] } = board;

  const box = el('div', 'ranking');
  box.classList.toggle('plain-ranks', !visible('awards'));
  const labels = el('div', 'ranking-labels');
  labels.setAttribute('aria-hidden', 'true');
  labels.append(el('span', '', 'Reviewer'), el('span', '', 'Validated points'));
  const list = el('ol', 'ranking-list');
  list.setAttribute('aria-label', 'Validated points');
  const top = guest ? leaders.slice(0, 25) : leaders.slice();
  const preview = top.slice(0, 3);
  const nearby = guest ? [] : (board.nearby || []).slice(0, 5);
  // A private comparison never consumes a slot on any page.
  const ownRow = !guest && board.comparison;
  if (ownRow?.you) {
    const { offset } = ownRow;
    if (offset < top.length || !nearby.length) top.splice(offset, 0, ownRow);
    else nearby.splice(offset - top.length, 0, ownRow);
  }
  const displayed = top.concat(nearby);
  if (displayed.length > 3) list.tabIndex = 0;
  function continuation() {
    if (loadMore && board.next) {
      const item = el('li', 'ranking-more');
      const button = el('button', '', 'Load more');
      button.type = 'button';
      button.onclick = () => loadMore(button);
      item.append(button);
      list.append(item);
    } else if (nearby.length) {
      const gap = el('li', 'ranking-gap', '…');
      gap.setAttribute('aria-label', 'Around your position');
      list.append(gap);
    }
  }
  for (const [index, person] of displayed.entries()) {
    if (index === top.length) continuation();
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
    const extras = openMember && !guest ? el('div', 'ranking-extras') : null;
    if (extras) row.classList.add('admin-ranked');
    if (guest) {
      const placeholder = el('span', 'guest-name');
      placeholder.setAttribute('aria-hidden', 'true');
      label.append(placeholder);
    } else label.append(el('span', '', name));
    if (visible('awards') && !comparison && person.rank === 1) label.append(crown());
    const place = el('span', 'ranking-position');
    if (comparison) {
      place.setAttribute('role', 'img');
      place.setAttribute('aria-label', 'Unranked');
    } else {
      if (visible('awards') && trophyRanks.includes(person.rank)) place.append(trophy(person.rank));
      place.append(el('span', 'rank-number', person.rank));
    }
    if (openMember && person.member) {
      const open = el('button', 'open-ranked-member', '');
      open.type = 'button';
      open.setAttribute('aria-label', 'Open profile for ' + name);
      open.onclick = () => openMember(person.member);
      label.append(open);
    }
    if (!guest && person.you && visible('you')) {
      row.classList.add('ranking-self');
      (extras || label).append(el('small', 'you-chip', 'You'));
    }
    const score = el('strong', 'ranking-score', person.score.toLocaleString());
    const group = el('div', 'score-pair');
    if (visible('awards') && !comparison && person.rank >= 1 && person.rank <= 3) group.append(gift());
    group.append(score);
    if (!guest && person.you && board.personal && !openMember) group.append(pendingScore(board.personal, help));
    const face=guest ? publicPortrait(person.blurred) : portrait(person);
    if (!guest && person.online===true && visible('online')) {
      const wrap=el('span','ranking-online');
      wrap.title='Online · Active in the last 2 minutes';
      wrap.setAttribute('role','img');
      wrap.setAttribute('aria-label','Online');
      wrap.append(face);
      row.append(place,wrap,label,group);
    } else row.append(place,face,label,group);
    if (extras && person.member && person.accuracy && visible('accuracy')) extras.append(accuracyChip(person.accuracy));
    if (!guest && person.you && board.breakdown && (visible('earned') || visible('deducted')))
      (extras || row).append(scoreDetails(board, visible));
    if (extras && person.member && !board.ended && visible('pending') && Number.isFinite(person.pending))
      extras.append(pendingScore(person));
    if (extras?.childElementCount) row.append(extras);
    list.append(row);
  }
  if (!nearby.length) continuation();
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
      if (board.breakdown) own.append(scoreDetails(board));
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
    dismissExplanation?.();
    if (!modal.open) body.replaceChildren();
  };
  host.querySelector('.screening-panel').after(card);
  const panel = el('div', 'contest-content');
  const notice = prizeNotice();
  card.append(panel, modal, notice);
  let timer,
    shown,
    request = 0,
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
        hide();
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
      error.status = response.status;
      if ([400, 409].includes(response.status)) error.display = (await response.json()).error;
      throw error;
    }
    return response.json();
  }
  const controller = new AbortController();
  const { signal } = controller;
  const chips = admin ? adminChips(user, target, card, signal) : null;
  const active = () => current() && !signal.aborted;
  function hide() {
    dismissExplanation?.();
    request++;
    shown = undefined;
    expand.onclick = null;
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
  function paint(board, adding) {
    dismissExplanation?.();
    const same = shown && board.endsAt === shown.endsAt && board.id === shown.id;
    const previous = same ? shown.leaders.length : 0;
    shown = board;
    const help = (n) => pendingHelp(host, n, invite, board.pointsPerPhoto ?? 1, board.sameTierPenalty, board.unsurePoints);
    const more = board.leaders.length > 0 || !!board.comparison;
    const paged = board.next || board.leaders.length > 25;
    modal.setAttribute('aria-label', paged ? 'Leaderboard' : 'Top 25 reviewers');
    expand.textContent = !paged && board.leaders.length === 25 ? 'View top 25' : 'View leaderboard';
    const rows = full => ranking(board, openMember, help, full, false, loadMore, chips?.visible);
    function refreshChips() {
      for (const container of modal.open ? [panel, body] : [panel]) {
        const scroll = container.querySelector('.ranking-list')?.scrollTop || 0;
        container.querySelector('.ranking')?.replaceWith(rows(container === body));
        const list = container.querySelector('.ranking-list');
        if (list) list.scrollTop = scroll;
      }
    }
    function render(container, full = false) {
      const old = container.querySelector('.ranking-list');
      const scroll = same && old ? old.scrollTop : 0;
      const appendHere = adding && same && old?.contains(adding);
      const offset = appendHere ? (adding.parentElement.previousElementSibling?.offsetTop ?? scroll) : scroll;
      container.replaceChildren(heading(board, notice, chips?.controls(refreshChips)), rows(full));
      const list = container.querySelector('.ranking-list');
      if (list) list.scrollTop = Math.max(0, offset);
      if (appendHere && list && board.leaders.length > previous) {
        const first = list.querySelectorAll('.ranking-row[data-rank]')[previous];
        first.tabIndex = -1;
        first.focus({preventScroll:true});
      }
    }
    render(panel);
    if (!more && modal.open) modal.close();
    if (more) panel.append(expand);
    card.classList.toggle('expandable', more);
    card.hidden = false;
    if (modal.open) render(body, true);
    expand.onclick = () => {
      if (!active() || modal.open) return;
      render(body, true);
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
          hide();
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
  function loadMore(button) {
    if (!active() || !shown?.next || button.disabled || document.hidden) return;
    button.disabled = true;
    button.textContent = 'Loading…';
    load(button);
  }
  async function load(adding) {
    if (!active() || document.hidden) return;
    clearTimeout(timer);
    const id = ++request;
    const valid = () => active() && id === request;
    const depth = shown ? Math.ceil(shown.leaders.length / 25) : 1;
    const pages = Math.max(1, depth) + (adding ? 1 : 0);
    let board = adding ? shown : null;
    let restarted = false;
    try {
      // Only fetch new rows on demand. During a periodic refresh rebuild the
      // visible pages together so that a moved reviewer never appears twice.
      for (let page = board ? depth : 0; page < pages;) {
        let data;
        try {
          data = await send({ action:'leaderboard', period:admin ? (board?.id || chosen) : undefined, after:board?.next });
        } catch (error) {
          if (!valid()) return;
          if (board && !restarted && error.status === 409) {
            restarted = true;
            board = null;
            page = 0;
            continue;
          }
          throw error;
        }
        if (!valid()) return;
        if (data.updating) {
          hide();
          panel.prepend(el('p', 'contest-empty', 'Updating standings…'));
          card.hidden = false;
          return schedule(2000);
        }
        const part = data.leaderboard;
        if (!part) {
          hide();
          return schedule(300000);
        }
        if (board) {
          const before = board.leaders.length;
          if (part.comparison) part.comparison.offset += before;
          else if (board.comparison?.offset < before) part.comparison = board.comparison;
          part.leaders = board.leaders.concat(part.leaders);
        }
        board = part;
        page++;
        if (!board.next) break;
      }
      retries = 0;
      paint(board, adding);
      schedule(
        !board.ended && board.endsAt
          ? Math.min(90000, Math.max(5000, board.endsAt - Date.now() + 100))
          : 90000,
      );
    } catch (error) {
      if (!valid()) return;
      if (adding && !restarted && ![400,409].includes(error.status)) {
        adding.disabled = false;
        adding.textContent = 'Try again';
        return schedule(30000);
      }
      hide();
      const retry = el('button', 'text', 'Reload leaderboard');
      retry.type = 'button';
      retry.onclick = () => load();
      panel.prepend(retry);
      card.hidden = false;
      if (retries++ < 2) schedule(12000);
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
  if (admin) window.addEventListener('dermlab-eligibility', () => load(), { signal });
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
