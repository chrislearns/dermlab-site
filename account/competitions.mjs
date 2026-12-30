const display = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', dateStyle: 'medium' });
const date = (day) => display.format(new Date(day + 'T00:00:00Z'));
const range = (p) => date(p.startDate) + ' – ' + date(p.endDate);
const winners = (n) => (n === 1 ? '1 winner' : n + ' winners');
const summary = (p) =>
  [
    winners(p.winners),
    (p.pointsPerPhoto ?? 1).toLocaleString() + (p.pointsPerPhoto === 1 ? ' point' : ' points') + ' per photo',
    p.sameTierPenalty ? '−' + p.sameTierPenalty.toLocaleString() + ' per same-tier overturn' : 'No deduction',
    (p.unsurePoints ?? p.pointsPerPhoto ?? 1).toLocaleString() + ' for Unsure',
    p.prize,
  ].join(' · ');
const after = (day) => new Date(Date.parse(day + 'T00:00Z') + 86400000).toISOString().slice(0, 10);

function el(tag, text = '', style = '') {
  const n = document.createElement(tag);
  n.className = style;
  n.textContent = text;
  return n;
}
function button(label, fn, style = 'text') {
  const b = el('button', label, style);
  b.type = 'button';
  b.onclick = fn;
  return b;
}
function field(label, type, value) {
  const wrap = el('label', label);
  const input = el('input');
  input.type = type;
  input.value = value;
  input.required = true;
  wrap.append(input);
  return [wrap, input];
}

export function manageCompetitions(host, send, refresh, initialId) {
  const dialog = el('dialog', '', 'contest-settings competitions');
  dialog.setAttribute('aria-label', 'Manage leaderboard');
  const top = el('div', '', 'competition-top');
  const back = button('← Competitions', () => show());
  top.append(
    back,
    button('Close', () => dialog.close(), 'contest-close'),
  );
  const title = el('h2', 'Manage leaderboard');
  title.tabIndex = -1;
  const body = el('div', '', 'competition-body');
  const notice = el('p', '', 'competition-message');
  notice.setAttribute('role', 'status');
  dialog.append(top, title, notice, body);
  let version = 0,
    calendar,
    dirty = false;
  const active = (run) => run === version && dialog.open;
  dialog.onclose = () => {
    version++;
    dialog.remove();
    if (dirty) refresh();
  };
  host.append(dialog);
  dialog.showModal();

  function page(name, root = false) {
    back.hidden = root;
    title.textContent = name;
    notice.textContent = '';
    body.replaceChildren();
    dialog.scrollTop = 0;
    title.focus({ preventScroll: true });
    return ++version;
  }
  function error(e, run) {
    if (active(run))
      notice.textContent = e.display || 'Could not load the latest settings. Please try again.';
  }

  async function show(id, confirmation = '') {
    const run = page('Manage leaderboard', true);
    notice.textContent = 'Loading competitions…';
    try {
      calendar = await send({ action: 'contestCalendar' });
      if (!active(run)) return;
      if (calendar.preparingUnsure) {
        notice.textContent='Preparing historical Unsure credits…';
        setTimeout(()=>{ if (active(run)) show(id,confirmation); },700);
        return;
      }
      const chosen = calendar.periods.find((p) => p.id === id);
      if (chosen && chosen.status !== 'past') return edit(chosen);
      notice.textContent = confirmation;
      body.append(button('New competition', () => edit(null), 'primary new-competition'));
      for (const [phase, label] of [
        ['current', 'Current'],
        ['upcoming', 'Upcoming'],
        ['past', 'History'],
      ]) {
        const items = calendar.periods.filter((p) => p.status === phase);
        if (phase === 'upcoming') items.reverse();
        const group = el('section', '', 'competition-group');
        group.append(el('h3', label));
        if (!items.length)
          group.append(
            el(
              'p',
              phase === 'current'
                ? 'No active competition.'
                : phase === 'past'
                  ? 'No completed competitions yet.'
                  : 'Nothing scheduled.',
            ),
          );
        for (const p of items) {
          const entry = el('article', '', 'competition-item');
          const tools = el('div', '', 'competition-actions');
          entry.append(el('strong', range(p)), el('p', summary(p)));
          if (phase === 'past') tools.append(button('View results', () => results(p)));
          else
            tools.append(
              button('Edit settings', () => edit(p)),
              button('Eligibility', () => eligibility(p)),
            );
          entry.append(tools);
          group.append(entry);
        }
        body.append(group);
      }
    } catch (e) {
      error(e, run);
      if (active(run)) body.append(button('Try again', () => show()));
    }
  }

  function edit(p) {
    const run = page(p ? 'Leaderboard settings' : 'New competition');
    const live = p?.status === 'current';
    const form = el('form');
    const dates = el('div', '', 'competition-dates');
    const [start, startField] = field('Start date', 'date', p?.startDate || '');
    const [end, endField] = field('End date', 'date', p?.endDate || '');
    startField.disabled = live;
    if (!live) startField.min = after(calendar.today);
    function limit() {
      endField.min = live ? calendar.today : startField.value || after(calendar.today);
    }
    limit();
    startField.onchange = limit;
    dates.append(start, end);
    const [number, count] = field('Number of winners', 'number', p?.winners || 1);
    count.min = '1';
    count.max = '10';
    count.step = '1';
    const [unit, points] = field('Points per photo', 'number', p?.pointsPerPhoto ?? 1);
    points.min = '1';
    points.max = '1000000';
    points.step = '1';
    const [uncertain, unsure] = field('Points for Unsure','number',p?.unsurePoints ?? points.value);
    unsure.min='0';
    unsure.max='1000000';
    unsure.step='1';
    let linked = unsure.value === points.value;
    points.oninput=()=>{ if (linked) unsure.value=points.value; };
    unsure.oninput=()=>{ linked=false; };
    unsure.setAttribute('aria-describedby','deduction-rule');
    const scoring = el('div', '', 'competition-dates scoring-fields');
    const [deduction, penalty] = field('Same-tier deduction', 'number', p?.sameTierPenalty ?? 0);
    penalty.min = '0';
    penalty.max = '1000000';
    penalty.step = '1';
    penalty.setAttribute('aria-describedby', 'deduction-rule');
    const rule = el('p', 'Use 0 to give Unsure no points. The deduction applies only to finalized same-tier overturns.');
    rule.id = 'deduction-rule';
    scoring.append(unit, uncertain, deduction, number);
    const [reward, prize] = field('Prize per winner', 'text', p?.prize || 'Dermatology Surprise Gift Box');
    prize.maxLength = 68;
    const medals = el('fieldset');
    medals.append(el('legend', 'Show trophies beside these places'));
    const ranks = el('div', '', 'trophy-options');
    for (let i = 1; i <= 10; i++) {
      const label = el('label');
      const box = el('input');
      box.type = 'checkbox';
      box.value = i;
      box.checked = (p?.trophyRanks || [1, 2]).includes(i);
      label.append(box, el('span', i));
      ranks.append(label);
    }
    medals.append(ranks);
    const visibility=el('label','','competition-presence');
    const online=el('input');
    online.type='checkbox';
    online.checked=p?.showOnline===true;
    visibility.append(online,el('span','Show online status to project members'));
    const status = el('p');
    status.setAttribute('role', 'alert');
    const actions = el('div', '', 'competition-actions');
    const save = button(p ? 'Save settings' : 'Schedule competition', null, 'primary');
    save.type = 'submit';
    actions.append(
      save,
      button('Cancel', () => show()),
    );
    form.append(
      dates,
      el(
        'p',
        live
          ? 'Ends at midnight after the last day, Eastern time. Scoring has already started.'
          : 'Dates include both days in Eastern time. Start tomorrow or later.',
      ),
      scoring,
      rule,
      ...(live ? [el('p', 'Scoring changes recalculate this entire competition.')] : []),
      reward,
      visibility,
      el('p','Applies to the leaderboard and project messages during this competition. Admins always see status.'),
      medals,
      el('p', 'Trophies recognize places independently of prizes. Review any ties before awarding gifts.'),
      status,
      actions,
    );
    body.append(form);
    async function submit(cancel = false) {
      const data = {
        action: 'saveCompetition',
        revision: calendar.revision,
        period: p?.id,
        appearanceRevision: p?.appearanceRevision || 0,
      };
      if (cancel) data.cancel = true;
      else {
        if (!prize.value.trim()) {
          status.textContent = 'Enter a prize.';
          prize.focus();
          return;
        }
        const datesOk =
          startField.value <= endField.value &&
          !calendar.periods.some(
            (other) =>
              other.id !== p?.id && other.startDate <= endField.value && other.endDate >= startField.value,
          );
        if (!datesOk) {
          status.textContent = 'Choose dates that don’t overlap another competition.';
          endField.focus();
          return;
        }
        Object.assign(data, {
          startDate: startField.value,
          endDate: endField.value,
          winners: Number(count.value),
          pointsPerPhoto: Number(points.value),
          unsurePoints: Number(unsure.value),
          showOnline: online.checked,
          sameTierPenalty: Number(penalty.value),
          prize: prize.value.trim(),
          trophyRanks: Array.from(ranks.querySelectorAll(':checked'), (n) => Number(n.value)),
        });
      }
      body.inert = true;
      back.disabled = true;
      status.textContent = 'Saving…';
      try {
        if (!cancel && calendar.periods.some((period) =>
          period.pointsPerPhoto === undefined || period.sameTierPenalty === undefined ||
          (data.unsurePoints !== data.pointsPerPhoto && period.unsurePoints === undefined) ||
          (data.showOnline && period.showOnline === undefined))) {
          throw Object.assign(new Error(), {
            display: 'The scoring update is being published. Reopen the manager in a few minutes.',
          });
        }
        await send(data);
        dirty = true;
        if (!active(run)) {
          refresh();
          return;
        }
        refresh();
        await show(
          null,
          cancel ? 'Competition cancelled.' : p ? 'Settings saved.' : 'Competition scheduled.',
        );
      } catch (e) {
        if (active(run))
          status.textContent = e.display || 'Could not save. Reopen settings to check for changes.';
      } finally {
        body.inert = false;
        back.disabled = false;
      }
    }
    form.onsubmit = (event) => {
      event.preventDefault();
      submit();
    };
    if (p) {
      const links = el('div', '', 'competition-actions separated');
      links.append(button('Manage eligibility', () => eligibility(p)));
      if (!live)
        links.append(
          button('Cancel competition', () => {
            links.replaceChildren(
              el('p', 'Cancel the competition scheduled for ' + range(p) + '?'),
              button('Confirm cancellation', () => submit(true)),
              button('Keep competition', () => edit(p)),
            );
          }),
        );
      body.append(links);
    }
  }

  async function eligibility(p) {
    const run = page('Eligibility');
    body.append(
      el('strong', range(p)),
      el(
        'p',
        'Excluded members can still review. They won’t appear on this leaderboard or receive its prize.',
      ),
    );
    const lookup = el('input');
    lookup.type = 'search';
    lookup.placeholder = 'Search members';
    lookup.setAttribute('aria-label', 'Search members');
    const filter = el('select');
    filter.setAttribute('aria-label', 'Eligibility filter');
    for (const [label, value] of [
      ['All members', 'all'],
      ['Included', 'yes'],
      ['Excluded', 'no'],
    ])
      filter.add(new Option(label, value));
    const tools = el('div', '', 'competition-search');
    tools.append(lookup, filter);
    const list = el('div');
    const more = button('Load more members', load);
    const empty = el('p');
    body.append(tools, list, empty, more);
    const people = [];
    let cursor;
    function draw() {
      const query = lookup.value.trim().toLowerCase();
      let visible = 0;
      for (const { member, card } of people) {
        const included = !member.excluded;
        card.hidden =
          !member.name.toLowerCase().includes(query) ||
          (filter.value !== 'all' && included !== (filter.value === 'yes'));
        if (!card.hidden) visible++;
      }
      empty.textContent = visible
        ? ''
        : cursor
          ? 'No matches on these pages. Load more members.'
          : 'No matching members.';
    }
    lookup.oninput = filter.onchange = draw;
    function row(member) {
      const card = el('div', '', 'competition-member');
      people.push({ member, card });
      const name = el('strong', member.name);
      const ctrls = el('div', '', 'competition-actions');
      const state = el('span');
      function reset() {
        state.textContent = member.excluded ? 'Excluded' : 'Included';
        state.className = member.excluded ? 'out' : 'in';
        ctrls.replaceChildren(button(member.excluded ? 'Include' : 'Exclude', confirm));
      }
      function confirm() {
        const save = button(member.excluded ? 'Confirm inclusion' : 'Confirm exclusion', async () => {
          ctrls.inert = true;
          try {
            const result = await send({
              action: 'setLeaderboardExclusion',
              member: member.id,
              period: p.id,
              excluded: !member.excluded,
              revision: member.revision,
            });
            dirty = true;
            refresh();
            if (!active(run)) return;
            Object.assign(member, result);
            reset();
            draw();
            notice.textContent = member.name + (member.excluded ? ' excluded.' : ' included.');
          } catch (e) {
            error(e, run);
            reset();
          } finally {
            ctrls.inert = false;
          }
        });
        ctrls.replaceChildren(save, button('Cancel', reset));
        save.focus({ preventScroll: true });
      }
      reset();
      card.append(name);
      if (p.status === 'current' && Number.isFinite(member.pending))
        card.append(el('span', '+' + member.pending.toLocaleString() + ' pending', 'pending-chip'));
      card.append(state, ctrls);
      list.append(card);
    }
    async function load() {
      more.hidden = true;
      empty.textContent = 'Loading members…';
      try {
        const data = await send({ action: 'competitionMembers', period: p.id, after: cursor });
        if (!active(run)) return;
        data.members.forEach(row);
        cursor = data.next;
        more.hidden = !cursor;
        draw();
      } catch (e) {
        error(e, run);
        empty.textContent = '';
        more.textContent = 'Try again';
        more.hidden = false;
      }
    }
    await load();
  }

  async function results(p) {
    const run = page('Past competition');
    body.append(el('strong', range(p)), el('p', summary(p)));
    async function load() {
      notice.textContent = 'Loading final standings…';
      try {
        const result = await send({ action: 'leaderboard', period: p.id });
        if (!active(run)) return;
        if (result.updating) {
          setTimeout(() => {
            if (active(run)) load();
          }, 2000);
          return;
        }
        const leaders = result.leaderboard.leaders;
        notice.textContent = leaders.length ? '' : 'No validated points for this competition.';
        for (const row of leaders) {
          const line = el('div', '', 'competition-member');
          line.append(
            el('strong', row.rank + '. ' + [row.firstName, row.lastName].join(' ')),
            el('span', row.score.toLocaleString() + ' points'),
          );
          body.append(line);
        }
        if (leaders.length)
          body.append(el('p', 'Equal scores share a place. Check ties before awarding gifts.'));
      } catch (e) {
        error(e, run);
      }
    }
    await load();
  }
  show(initialId);
  return dialog;
}
