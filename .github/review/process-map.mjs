import { authorize, conflict, eachBatch, queueWidth, requireThat } from './batches.mjs';

// The ordered votes on the item are exactly the current decision path.
// Credit-only arrivals are separate receipts. Undo and moderation rewrite
// this list atomically with the routing directory. Never load comments,
// identities outside the votes, captions or photo files into the graph.
function routeOf({ votes, state, tier }) {
  const stages = [{ tier: 1, via: 'initial', answers: [] }];
  const enter = (level, route) => {
    const prior = stages.at(-1);
    if (prior.tier === level) return prior;
    conflict(level === prior.tier + 1 && level <= 4 && ['escalation', 'sample'].includes(route));
    const stage = { tier: level, via: route, answers: [] };
    stages.push(stage);
    return stage;
  };
  for (const vote of votes) {
    conflict((vote.tier === 4 ? ['yes', 'no', 'exclude'] : ['yes', 'no', 'unsure']).includes(vote.answer));
    enter(vote.tier, vote.route).answers.push(vote.answer);
  }
  if (tier) enter(tier, state.route);
  else conflict(['yes', 'no', 'exclude'].includes(state.final) && votes.length);
  return JSON.stringify({ stages, final: tier ? null : state.final });
}
const untouched = routeOf({ votes: [], tier: 1, state: { route: 'initial' } });
const add = (map, key, n) => {
  if (n) map.set(key, (map.get(key) || 0) + n);
};
const merge = (map, values) => {
  for (const [key, n] of values) add(map, key, n);
};
const caches = new WeakMap();

// Store counts by route per directory page in memory, never an individual
// review or user ID. Check closed batches too, since a correction can change the final answer.
// Changed active pages include votes, corrections, invalidations and reopens.
async function summarize(tx, doc, cache) {
  const key = doc.ref.path;
  const size = doc.get('size');
  const previous = cache.get(key);
  const prior = previous?.pages && previous.size === size ? previous : null;
  const pages = new Map(prior?.pages);
  const items = doc.ref.collection('items');
  const pageCount = Math.ceil(size / queueWidth);
  const pageSize = (page) => Math.min(queueWidth, size - page * queueWidth);
  const reset = (page) => pages.set(page, { remaining: pageSize(page), counts: new Map() });
  const collect = (snap) => {
    for (const item of snap.docs) {
      const data = item.data();
      const row = pages.get(Math.floor(data.slot / queueWidth));
      conflict(row && row.remaining > 0);
      row.remaining--;
      add(row.counts, routeOf(data), 1);
    }
  };
  const fields = ['slot', 'votes', 'state', 'tier'];
  if (!prior) {
    for (let page = 0; page < pageCount; page++) reset(page);
    // An untouched photo is still in the denominator. Use the index to
    // avoid a document read for each newly released, unreviewed photo.
    collect(await tx.get(items.where('sequence', '>', 0).select(...fields)));
  } else {
    const changed = await tx.get(
      doc.ref.collection('queue').where('changedAt', '>=', prior.readTime).select(),
    );
    const dirty = changed.docs.map((row) => Number(row.id)).sort((a, b) => a - b);
    // Merge consecutive ranges so a busy batch needs just one query.
    for (let i = 0; i < dirty.length; i++) {
      const from = dirty[i];
      reset(from);
      while (dirty[i + 1] === dirty[i] + 1) reset(dirty[++i]);
      const end = Math.min(size, (dirty[i] + 1) * queueWidth);
      const slice = await tx.get(
        items
          .where('slot', '>=', from * queueWidth)
          .where('slot', '<', end)
          .select(...fields),
      );
      conflict(slice.size === end - from * queueWidth);
      collect(slice);
    }
  }
  const totals = new Map();
  for (const page of pages.values()) {
    add(totals, untouched, page.remaining);
    merge(totals, page.counts);
  }
  conflict([...totals.values()].reduce((sum, n) => sum + n, 0) === size);
  const latest = cache.get(key);
  if (!latest || latest.readTime < doc.readTime) {
    cache.delete(key);
    cache.set(key, { size, readTime: doc.readTime, pages });
    if (cache.size > 1024) cache.delete(cache.keys().next().value);
  }
  return totals;
}

export async function processMap(ctx, input) {
  requireThat(input.admin === true);
  requireThat(
    Object.keys(input).every((key) => ['action', 'task', 'project', 'admin'].includes(key)),
    400,
    'Use the project-wide process map.',
  );
  if (!caches.has(ctx.db)) caches.set(ctx.db, new Map());
  return ctx.db.runTransaction(
    async (tx) => {
      await authorize(ctx, tx, true);
      const releases = await tx.get(
        ctx.ref
          .collection('batches')
          .where('status', 'in', ['open', 'paused', 'complete'])
          .select('size', 'status'),
      );
      const groups = new Map();
      await eachBatch(releases.docs, async (doc) =>
        merge(groups, await summarize(tx, doc, caches.get(ctx.db))),
      );
      const routes = [...groups]
        .map(([path, count]) => ({ ...JSON.parse(path), count }))
        .sort((a, b) => b.count - a.count);
      return {
        batches: releases.size,
        total: releases.docs.reduce((n, doc) => n + doc.get('size'), 0),
        asOf: releases.readTime.toMillis(),
        routes,
      };
    },
    { readOnly: true },
  );
}
