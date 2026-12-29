const count = (n) => n.toLocaleString('en-US');
const percent = (n, base) => {
  if (!n || !base) return '0%';
  const p = (100 * n) / base;
  if (p < 0.1) return '<0.1%';
  if (p > 99.9 && n < base) return '>99.9%';
  return Number(p.toFixed(1)) + '%';
};
const tier = (n) => (n === 4 ? 'Admin' : 'Tier ' + n);
const answers = { yes: 'Yes', no: 'No', unsure: 'Unsure', exclude: 'Excluded' };
const types = {
  start: 'Released',
  next: 'Next vote',
  sample: 'Sampled',
  escalation: 'Escalated',
  complete: 'Complete',
  waiting: 'Waiting',
};
const palette = {
  start: '#f5efe8',
  step: '#ffc09f',
  next: '#d3bcae',
  complete: '#93e1c0',
  waiting: '#efca7b',
  escalation: '#ff9775',
  sample: '#9fbfff',
};
const sums = (paths) => paths.reduce((n, p) => n + p.count, 0);

// Each row is one observed event sequence with its case frequency. Count
// consecutive activities only. The overview collapses votes into tier visits.
// A tier drill-down expands the same paths into ordered vote activities.
export function directlyFollows(routes, scope = 0) {
  const nodes = new Map(),
    links = new Map(),
    spine = [];
  const add = (id, name, kind, level = 0, ordinal = 0) => {
    if (!nodes.has(id)) {
      const node = { id, name, kind, level, ordinal, paths: [], count: 0, out: [], votes: {} };
      nodes.set(id, node);
      if (kind === 'step' || kind === 'start') spine.push(node);
    }
    return nodes.get(id);
  };
  for (const path of routes) {
    const stage = scope && path.stages.find((s) => s.tier === scope);
    if (scope && !stage) continue;
    let prior;
    function visit(node, kind) {
      node.count += path.count;
      node.paths.push(path);
      if (prior) {
        const key = [prior.id, node.id, kind].join('/');
        if (!links.has(key)) {
          const link = { id: key, from: prior, to: node, kind, count: 0, paths: [] };
          links.set(key, link);
          prior.out.push(link);
        }
        const link = links.get(key);
        link.count += path.count;
        link.paths.push(path);
      }
      prior = node;
    }
    visit(add('start', scope ? tier(scope) + ' entry' : 'Released', 'start', scope));
    if (scope) {
      stage.answers.forEach((answer, i) => {
        const vote = add('v' + i, 'Vote ' + (i + 1), 'step', scope, i + 1);
        vote.votes[answer] = (vote.votes[answer] || 0) + path.count;
        visit(vote, 'next');
      });
    } else {
      for (const s of path.stages)
        visit(add('t' + s.tier, tier(s.tier), 'step', s.tier), s.tier === 1 ? 'start' : s.via);
    }
    const next = scope && path.stages.find((s) => s.tier === scope + 1);
    const end = next ? next.via : path.final ? 'complete' : 'waiting';
    const endName = next
      ? (end === 'sample' ? 'Sampled' : 'Escalated') + ' → ' + tier(next.tier)
      : types[end];
    const terminal = add(prior.id + '-' + end, endName, end, prior.level);
    if (end === 'complete') terminal.votes[path.final] = (terminal.votes[path.final] || 0) + path.count;
    visit(terminal, end);
  }
  spine.sort(
    (a, b) =>
      Number(a.kind !== 'start') - Number(b.kind !== 'start') || a.level - b.level || a.ordinal - b.ordinal,
  );
  return { spine, nodes, links, total: spine[0]?.count || 0 };
}

function element(tag, cls, text) {
  const el = document.createElement(tag);
  el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}
function svg(tag, attrs, text) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, v] of Object.entries(attrs)) el.setAttribute(key, v);
  if (text !== undefined) el.textContent = text;
  return el;
}
const caption = (x, y, text, size, color, weight = 500) =>
  svg('text', { x, y, 'text-anchor': 'middle', 'font-size': size, fill: color, 'font-weight': weight }, text);
const short = { sample: 'Sample', escalation: 'Escalate', waiting: 'Waiting', complete: 'Complete' };

function draw(graph, small, select) {
  const w = small ? 362 : 740,
    mid = w / 2,
    height = small ? 138 : 131,
    top = 59;
  const box = small ? 108 : 186,
    outer = small ? 92 : 150,
    h = small ? 60 : 64;
  // A vote can have simultaneous waiting, sampling and escalation exits.
  const half = graph.spine.map((node) => {
    const exits = node.out.filter((link) => link.to.kind !== 'step' && link.kind !== 'complete').length;
    return (h + Math.max(0, exits - 1) * (h + 6)) / 2;
  });
  const centers = [];
  half.forEach((size, i) => {
    centers.push(i ? centers[i - 1] + Math.max(height, size + half[i - 1] + 14) : Math.max(top, size + 12));
  });
  const root = svg('svg', {
    viewBox: '0 0 ' + w + ' ' + (centers.at(-1) + Math.max(66, half.at(-1) + 14)),
    role: 'group',
    'aria-label': 'Directly-follows graph of review activities',
  });
  const lineLayer = svg('g', {}),
    nodeLayer = svg('g', {});
  root.append(lineLayer, nodeLayer);
  function interactive(item, description) {
    const button = svg('g', {
      'data-key': item.id,
      role: 'button',
      tabindex: 0,
      'aria-label': description,
      'aria-pressed': 'false',
    });
    button.addEventListener('click', () => select(item));
    button.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        select(item);
      }
    });
    const tip = svg('title', {}, description);
    button.append(tip);
    return button;
  }
  function card(node, x, y, width) {
    const color = palette[node.kind];
    const metrics = count(node.count) + ' · ' + percent(node.count, graph.total);
    const group = interactive(node, node.name + ', ' + metrics);
    const name = small && ['sample', 'escalation'].includes(node.kind) ? short[node.kind] : node.name;
    group.append(
      svg('rect', {
        x: x - width / 2,
        y: y - h / 2,
        width,
        height: h,
        rx: small ? 10 : 14,
        stroke: color,
        'stroke-opacity': 0.52,
        fill: '#181716',
      }),
      svg('rect', {
        x: x - width / 2 + 1,
        y: y - h / 2 + 1,
        width: width - 2,
        height: h - 2,
        rx: small ? 9 : 13,
        fill: color,
        'fill-opacity': 0.075,
      }),
      caption(x, y - 5, name, small ? 12 : name.length > 15 ? 14 : 16, color, 610),
      caption(x, y + 15, metrics, small ? (metrics.length > 13 ? 9 : 10.75) : 14, '#f4f0eb'),
    );
    nodeLayer.append(group);
  }
  function arrow(d, x, y, deg, link) {
    const color = palette[link.kind];
    const width = 1.3 + (small ? 3.1 : 6) * Math.sqrt(link.count / graph.total);
    lineLayer.append(
      svg('path', { d, fill: 'none', stroke: color, 'stroke-width': width, 'stroke-opacity': 0.75 }),
      svg('path', {
        d: 'M-5 -8 L0 0 L5 -8Z',
        fill: color,
        transform: 'translate(' + x + ' ' + y + ') rotate(' + deg + ')',
      }),
    );
  }
  graph.spine.forEach((node, i) => {
    const y = centers[i];
    card(node, mid, y, box);
    const down = node.out.filter((link) => link.to.kind === 'step');
    const left = node.out
      .filter((link) => link.to.kind !== 'step' && link.kind !== 'complete')
      .sort((a, b) => a.kind.localeCompare(b.kind));
    const right = node.out.filter((link) => link.kind === 'complete');
    for (const [links, sign] of [
      [left, -1],
      [right, 1],
    ]) {
      links.forEach((link, j) => {
        const dy = (j - (links.length - 1) / 2) * (h + 6);
        const x = sign === -1 ? outer / 2 + 3 : w - outer / 2 - 3;
        const x1 = mid + (sign * box) / 2,
          x2 = x - sign * (outer / 2 + 2);
        const startY = y + Math.max(-h * 0.3, Math.min(h * 0.3, dy * 0.45));
        arrow(
          'M' +
            x1 +
            ' ' +
            startY +
            ' C' +
            (x1 + sign * 13) +
            ' ' +
            startY +
            ' ' +
            (x2 - sign * 18) +
            ' ' +
            (y + dy) +
            ' ' +
            (x2 - sign * 7) +
            ' ' +
            (y + dy),
          x2,
          y + dy,
          -90 * sign,
          link,
        );
        card(link.to, x, y + dy, outer);
      });
    }
    down
      .sort((a, b) => a.kind.localeCompare(b.kind))
      .forEach((link, j) => {
        const dx = (j - (down.length - 1) / 2) * (small ? 62 : 110);
        const x = mid + dx,
          start = y + h / 2,
          end = centers[i + 1] - h / 2 - 2;
        arrow('M' + x + ' ' + start + ' V' + (end - 7), x, end, 0, link);
        if (link.kind === 'start') return;
        const label = link.kind === 'next' ? 'Next vote' : types[link.kind];
        const metrics = count(link.count) + ' · ' + percent(link.count, graph.total);
        const lx = mid + dx * (small ? 1.62 : 1.34),
          ly = (centers[i + 1] + y) / 2;
        const width = small ? 96 : 138;
        const group = interactive(link, label + ' to ' + link.to.name + ', ' + metrics);
        group.append(
          svg('rect', {
            x: lx - width / 2,
            y: ly - 18,
            width,
            height: 36,
            rx: 9,
            fill: '#151413',
            stroke: '#46413f',
          }),
          caption(lx, ly - 3, label, small ? 10 : 12, palette[link.kind], 600),
          caption(lx, ly + 11, metrics, small ? 10 : 12, '#f5f2ed'),
        );
        nodeLayer.append(group);
      });
  });
  return root;
}

export function processMap(call) {
  const get = (id) => document.getElementById(id);
  const modal = get('processMap'),
    chart = get('flowGraph'),
    panel = get('flowDetail');
  const note = get('flowStatus'),
    filters = get('flowFilters');
  let snapshot,
    controller,
    scope = 0,
    selected,
    graph,
    small;
  function choose(item, scroll = true) {
    panel.scrollTop = 0;
    selected = item.id;
    for (const button of chart.querySelectorAll('[data-key]'))
      button.setAttribute('aria-pressed', String(button.dataset.key === selected));
    const heading = item.from ? types[item.kind] + ' → ' + item.to.name : item.name;
    panel.replaceChildren(
      element('div', 'flow-sub', heading),
      element('strong', 'flow-big', count(item.count) + (item.count === 1 ? ' photo' : ' photos')),
      element(
        'div',
        'flow-note',
        percent(item.count, graph.total) +
          ' of ' +
          (scope ? 'photos entering ' + tier(scope) : 'released photos'),
      ),
    );
    const breakdown = (title, rows) => {
      panel.append(element('h3', '', title));
      for (const [name, n, color] of rows) {
        const line = element('div', 'flow-row');
        line.append(
          element('span', '', name),
          element('strong', '', count(n) + ' · ' + percent(n, item.count)),
        );
        const bar = svg('svg', { width: '100%', height: 4, 'aria-hidden': true });
        bar.append(
          svg('rect', { width: '100%', height: 4, rx: 2, fill: '#393633' }),
          svg('rect', { width: (100 * n) / item.count + '%', height: 4, rx: 2, fill: color }),
        );
        panel.append(line, bar);
      }
    };
    if (item.votes && Object.keys(item.votes).length)
      breakdown(
        item.kind === 'complete' ? 'Final decisions' : 'Answers for this vote',
        Object.entries(item.votes).map(([a, n]) => [
          answers[a],
          n,
          { yes: '#93e1c0', no: '#ff9775', unsure: '#efca7b', exclude: '#c2b6dd' }[a],
        ]),
      );
    if (item.out?.length)
      breakdown(
        'Next step from here',
        item.out.map((link) => [
          ['sample', 'escalation'].includes(link.kind)
            ? types[link.kind] + ' → ' + tier((link.from.level || 0) + 1)
            : link.to.name,
          link.count,
          palette[link.kind],
        ]),
      );
    if (!scope && item.level) {
      const enter = element('button', 'pill', 'View ' + tier(item.level) + ' votes →');
      enter.onclick = () => switchScope(item.level);
      panel.append(enter);
    }
    panel.append(element('h3', '', 'Observed paths'));
    const paths = element('div', 'flow-paths');
    panel.append(paths);
    let shown = 0;
    const more = element('button', 'pill', 'More paths');
    function append() {
      for (const route of item.paths.slice(shown, shown + 6)) {
        const row = element('div', 'flow-path');
        row.append(element('strong', '', count(route.count) + ' · ' + percent(route.count, item.count)));
        for (const stage of route.stages) {
          const step = element('div', '');
          const via = stage.via === 'initial' ? '' : stage.via === 'sample' ? ' · Sampled' : ' · Escalated';
          step.append(element('span', '', tier(stage.tier) + via + '  '));
          step.append(document.createTextNode(stage.answers.map((a) => answers[a]).join(' → ') || 'Waiting'));
          row.append(step);
        }
        row.append(
          element(
            'div',
            route.final ? 'flow-finished' : 'flow-open',
            route.final ? 'Complete · ' + answers[route.final] : 'In review',
          ),
        );
        paths.append(row);
      }
      shown += 6;
      more.hidden = shown >= item.paths.length;
    }
    more.onclick = append;
    panel.append(more);
    append();
    if (scroll && window.innerWidth < 850) panel.scrollIntoView({ block: 'start' });
  }
  function update() {
    if (!modal.open || !snapshot?.total) return;
    graph = directlyFollows(snapshot.routes, scope);
    small = chart.clientWidth < 530;
    chart.replaceChildren(draw(graph, small, choose));
    choose(graph.nodes.get(selected) || graph.links.get(selected) || graph.spine[scope ? 0 : 1], false);
    get('flowBase').textContent =
      'Percentages use ' +
      count(graph.total) +
      ' ' +
      (scope ? 'photos entering ' + tier(scope) : 'released photos') +
      '. Select a node or arrow label for details.';
  }
  function switchScope(value) {
    scope = value;
    selected = undefined;
    for (const button of filters.children)
      button.setAttribute('aria-pressed', String(Number(button.value) === scope));
    update();
    get('flowContent').scrollIntoView({ block: 'start' });
  }
  async function load() {
    clear();
    const request = (controller = new AbortController());
    get('flowRefresh').disabled = true;
    get('flowContent').hidden = true;
    note.hidden = false;
    note.textContent = 'Reading review paths…';
    try {
      const result = await call('processMap', {}, request.signal);
      if (request.signal.aborted || !modal.open) return;
      if (!Array.isArray(result.routes) || sums(result.routes) !== result.total) throw Error();
      snapshot = result;
      if (!snapshot.total) {
        note.textContent = 'The graph will appear after the first batch is released.';
        return;
      }
      const done = sums(result.routes.filter((p) => p.final));
      get('flowTotal').textContent =
        count(done) + ' of ' + count(result.total) + ' complete · ' + percent(done, result.total);
      get('flowTime').textContent =
        'All released batches · ' +
        new Date(result.asOf).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      filters.replaceChildren();
      for (let i = 0; i <= 4; i++) {
        const b = element('button', '', i ? tier(i) : 'All tiers');
        b.value = String(i);
        b.disabled = !!i && !result.routes.some((p) => p.stages.some((s) => s.tier === i));
        if (scope === i && b.disabled) scope = 0;
        b.onclick = () => switchScope(i);
        filters.append(b);
      }
      note.hidden = true;
      get('flowContent').hidden = false;
      switchScope(scope);
      modal.scrollTop = 0;
    } catch {
      if (!request.signal.aborted) note.textContent = 'Couldn’t load the process map. Refresh to try again.';
    } finally {
      if (controller === request) get('flowRefresh').disabled = false;
    }
  }
  const size = new ResizeObserver(() => {
    if (modal.open && small !== chart.clientWidth < 530) update();
  });
  size.observe(chart);
  get('viewProcess').onclick = () => {
    scope = 0;
    modal.showModal();
    load();
  };
  get('flowRefresh').onclick = load;
  get('flowClose').onclick = () => modal.close();
  function clear() {
    controller?.abort();
    snapshot = graph = selected = undefined;
    chart.replaceChildren();
    panel.replaceChildren();
    filters.replaceChildren();
    get('flowContent').hidden = true;
    get('flowTotal').textContent = '';
    get('flowTime').textContent = '';
    get('flowBase').textContent = '';
  }
  modal.onclose = () => {
    if (!modal.open) clear();
  };
  return () => {
    size.disconnect();
    clear();
    if (modal.open) modal.close();
  };
}
