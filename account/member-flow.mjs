// Each approved person contributes one unit of width. The two milestones
// are independent so an earlier reviewer can still need the current tutorial.
const svg = (tag, attributes = {}) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
};
// Keep the selected milestones and the chart's predicate together.
const milestone = group => Object.assign(
  member => Object.entries(group).every(([key, value]) => member[key] === value), {group},
);
const all = milestone({});
const done = milestone({onboarded:true});
const started = milestone({reviewed:true});
const pending = milestone({onboarded:false});
const waiting = milestone({reviewed:false});

export function memberFlow(host, members, filter, current) {
  host.replaceChildren();
  host.classList.remove('flow-filtered');
  host.hidden = !members.length;
  if (!members.length) return;
  const count = test => members.filter(test).length;
  const total = members.length;
  const finished = count(done);
  const reviewing = count(started);
  const chart = svg('svg', {
    viewBox: '0 0 480 116', preserveAspectRatio: 'none', role: 'group',
    'aria-label': 'Approved members by onboarding and review activity',
  });
  const top = document.createElement('div');
  const bottom = document.createElement('div');
  top.className = 'flow-steps';
  bottom.className = 'flow-steps flow-lower';
  const selected = document.createElement('div');
  selected.className = 'flow-selected';
  selected.setAttribute('role', 'status');
  const controls = [];
  // Keep the chosen stage across changes to the user type, even when
  // its ribbon has no members and disappears from the current chart.
  function markSelection() {
    for (const {node, title} of controls) {
      node.setAttribute('aria-pressed', String(current ? title === current.title : node === reset));
    }
    host.classList.toggle('flow-filtered', !!current);
    selected.textContent = current ? current.title + ' · ' + count(current.test).toLocaleString() : '';
  }
  function choose(title, test) {
    current = title === current?.title || test === all ? null : { title, test, group:test.group };
    markSelection();
    filter(current);
  }
  function wire(node, title, test, n) {
    node.setAttribute('aria-label', title + ' (' + n.toLocaleString() + ')');
    node.addEventListener('click', () => choose(title, test));
    controls.push({node, title});
  }
  function step(parent, label, title, test, tone) {
    const n = count(test);
    const control = document.createElement('button');
    control.type = 'button';
    control.className = 'flow-' + tone;
    const number = document.createElement('b');
    number.textContent = n.toLocaleString();
    control.append(label, number);
    control.disabled = !n;
    wire(control, title, test, n);
    parent.append(control);
    return control;
  }
  const reset = step(top, 'Approved', 'All approved members', all, 'all');
  step(top, 'Onboarded', 'Onboarding complete', done, 'done');
  step(top, 'Reviewed', 'Started reviewing', started, 'started');
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'flow-reset';
  clear.textContent = 'Show all';
  clear.onclick = () => choose('', all);
  const hint = document.createElement('span');
  hint.className = 'flow-hint';
  hint.textContent = 'Select a flow';
  bottom.append(hint, clear);
  step(bottom, 'Pending', 'Onboarding incomplete', pending, 'pending');
  step(bottom, 'No reviews', 'No reviews yet', waiting, 'waiting');

  const unit = 86 / total;
  // Order both ends independently, preserving the width of each ribbon.
  const split = n => n > 0 && n < total ? [4, 26 + unit * n] : [15, 15 + unit * n];
  const mid = split(finished);
  const end = split(reviewing);
  function ribbon(x1, y1, x2, y2, n, tone, title, test) {
    if (!n) return;
    const center = (x1 + x2) / 2;
    const h = unit * n;
    const d = 'M' + x1 + ' ' + y1 + ' C' + center + ' ' + y1 + ' ' + center + ' ' + y2 + ' ' + x2 + ' ' + y2 +
      ' v' + h + ' C' + center + ' ' + (y2 + h) + ' ' + center + ' ' + (y1 + h) + ' ' + x1 + ' ' + (y1 + h) + ' Z';
    const band = svg('path', { d, class: 'flow-' + tone, role: 'button', tabindex: 0 });
    const hint = svg('title');
    hint.textContent = title + ' · ' + n.toLocaleString();
    band.append(hint);
    wire(band, title, test, n);
    band.onkeydown = event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        choose(title, test);
      }
    };
    chart.append(band);
  }
  ribbon(14, 15, 240, mid[0], finished, 'done', 'Onboarding complete', done);
  ribbon(14, 15 + finished * unit, 240, mid[1], total - finished, 'pending', 'Onboarding incomplete', pending);
  const source = [...mid], target = [...end];
  for (const [i, left] of [done, pending].entries()) {
    for (const [j, right] of [started, waiting].entries()) {
      const match = milestone({...left.group, ...right.group});
      const n = count(match);
      const title = (i ? 'Onboarding incomplete' : 'Onboarded') + (j ? ' · No reviews' : ' · Started reviewing');
      ribbon(240, source[i], 466, target[j], n, j ? 'waiting' : 'started', title, match);
      source[i] += unit * n;
      target[j] += unit * n;
    }
  }
  function node(x, y, n, tone) {
    if (!n) return;
    const bar = svg('rect', { x, y, width: 10, height: unit * n, rx: 3, class: 'flow-' + tone });
    const control = controls.find(({node}) => node.tagName === 'BUTTON' && node.classList.contains('flow-' + tone)).node;
    bar.addEventListener('click', () => control.click());
    chart.append(bar);
  }
  node(9, 15, total, 'all');
  node(235, mid[0], finished, 'done');
  node(235, mid[1], total - finished, 'pending');
  node(461, end[0], reviewing, 'started');
  node(461, end[1], total - reviewing, 'waiting');
  markSelection();
  host.append(top, chart, bottom, selected);
}
