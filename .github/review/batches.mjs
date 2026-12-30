import { evaluateRequirements } from './requirements.mjs';
import { needsSpecialty, specialtyName } from './specialties.mjs';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { FieldValue } from 'firebase-admin/firestore';
import { defaults, task, initial, revision, hash, screeningQuestion } from './policy.mjs';
import { counts, inventory, preview } from './images.mjs';
import { caption } from './captions.mjs';

export const catalog = { 'derm1m-review': [{ ...task, displayQuestion: screeningQuestion }] };
export const archive = { counts, inventory, preview, caption };
export class ReviewError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export function requireThat(ok, status = 403, message = 'Access denied') {
  if (!ok) throw new ReviewError(status, message);
}
export const conflict = (condition) =>
  requireThat(condition, 409, 'Refresh your review. The assignment or batch has changed.');
export const timestamp = FieldValue.serverTimestamp;
export const readyKey = (tier, when, id) => tier + '/' + String(when).padStart(13, '0') + '/' + id;
// Each private directory contains only routing hints. Field-level updates avoid
// rewriting a whole batch or locking other reviewers' photos.
export const queueWidth = 64;
export const queueRef = (ref, slot) => ref.collection('queue').doc(String(Math.floor(slot / queueWidth)));
export const queueField = (slot) => 'p' + (slot % queueWidth);
export const versionRef = (ref, version) => ref.collection('versions').doc(String(version));

export async function provision(db, projects = catalog) {
  for (const [project, definitions] of Object.entries(projects)) {
    const root = db.collection('projects').doc(project);
    for (const { displayQuestion, ...definition } of definitions) {
      const ref = root.collection('tasks').doc(definition.id);
      const version = versionRef(ref, definition.version);
      const data = { ...defaults, ...definition };
      await db.runTransaction(async (tx) => {
        const [parent, current, existing] = await tx.getAll(root, ref, version);
        if (!parent.exists) throw Error('Review project missing');
        if (existing.exists && !isDeepStrictEqual(existing.data(), data))
          throw Error('Publish a new task version');
        if (!existing.exists) tx.create(version, data);
        const changes = {};
        // Publish a wording change once for open and future batches. The pinned
        // policy, review tiers, prior votes and queue stay exactly as released.
        const previous = current.data()?.displayQuestion;
        if (displayQuestion) {
          if (
            previous?.revision === displayQuestion.revision &&
            !isDeepStrictEqual(previous, displayQuestion)
          )
            throw Error('Publish a new question revision');
          if (!previous || previous.revision < displayQuestion.revision) {
            changes.displayQuestion = displayQuestion;
            tx.create(ref.collection('operations').doc('question-' + displayQuestion.revision), {
              action: 'updateQuestion',
              previous: previous || data.question,
              question: displayQuestion,
              at: timestamp(),
            });
          }
        }
        if (!current.exists) {
          tx.create(ref, { activeVersion: data.version, current: null, staging: null, ...changes });
          return;
        }
        if (current.data().activeVersion < data.version) changes.activeVersion = data.version;
        if (Object.hasOwn(current.data(), 'preventRepeats')) changes.preventRepeats = FieldValue.delete();
        if (Object.keys(changes).length) tx.update(ref, changes);
      });
    }
  }
}

export function guardInput(value, pattern) {
  requireThat(typeof value === 'string' && pattern.test(value), 400, 'Invalid input');
  return value;
}
export function batchRef(ctx, id) {
  guardInput(id, /^[a-f0-9]{2}$/);
  requireThat(Object.hasOwn(ctx.store.counts, id), 400, 'Unknown batch');
  return ctx.ref.collection('batches').doc(id);
}
const countries = new Set('AD|AE|AF|AG|AI|AL|AM|AO|AQ|AR|AS|AT|AU|AW|AX|AZ|BA|BB|BD|BE|BF|BG|BH|BI|BJ|BL|BM|BN|BO|BQ|BR|BS|BT|BV|BW|BY|BZ|CA|CC|CD|CF|CG|CH|CI|CK|CL|CM|CN|CO|CR|CU|CV|CW|CX|CY|CZ|DE|DJ|DK|DM|DO|DZ|EC|EE|EG|EH|ER|ES|ET|FI|FJ|FK|FM|FO|FR|GA|GB|GD|GE|GF|GG|GH|GI|GL|GM|GN|GP|GQ|GR|GS|GT|GU|GW|GY|HK|HM|HN|HR|HT|HU|ID|IE|IL|IM|IN|IO|IQ|IR|IS|IT|JE|JM|JO|JP|KE|KG|KH|KI|KM|KN|KP|KR|KW|KY|KZ|LA|LB|LC|LI|LK|LR|LS|LT|LU|LV|LY|MA|MC|MD|ME|MF|MG|MH|MK|ML|MM|MN|MO|MP|MQ|MR|MS|MT|MU|MV|MW|MX|MY|MZ|NA|NC|NE|NF|NG|NI|NL|NO|NP|NR|NU|NZ|OM|PA|PE|PF|PG|PH|PK|PL|PM|PN|PR|PS|PT|PW|PY|QA|RE|RO|RS|RU|RW|SA|SB|SC|SD|SE|SG|SH|SI|SJ|SK|SL|SM|SN|SO|SR|SS|ST|SV|SX|SY|SZ|TC|TD|TF|TG|TH|TJ|TK|TL|TM|TN|TO|TR|TT|TV|TW|TZ|UA|UG|UM|US|UY|UZ|VA|VC|VE|VG|VI|VN|VU|WF|WS|XK|YE|YT|ZA|ZM|ZW'.split('|'));
const states = new Set('AK|AL|AR|AS|AZ|CA|CO|CT|DC|DE|FL|GA|GU|HI|IA|ID|IL|IN|KS|KY|LA|MA|MD|ME|MI|MN|MO|MP|MS|MT|NC|ND|NE|NH|NJ|NM|NV|NY|OH|OK|OR|PA|PR|RI|SC|SD|TN|TX|UT|VA|VI|VT|WA|WI|WV|WY'.split('|'));

export const inUS = country => countries.has(country) ? country === 'US' : null;

export function completeAccount(data) {
  return (!needsSpecialty(data?.qualification?.type) || !!specialtyName(data.qualification)) &&
    data?.agreement?.version === 2 && !!data.agreement.acceptedAt?.toMillis &&
    countries.has(data.country) && (data.country === 'US' ? states.has(data.state) : !Object.hasOwn(data, 'state')) &&
    typeof data.phone === 'string' && /^\+[1-9]\d{3,14}$/.test(data.phone);
}

// The application is readable by its owner. Keep review access in a
// separate server-only record, bound to this decision rather than the UID alone.
export const tierAccessRef = (root, uid) => root.collection('memberTierAccess').doc(uid);
export function checkedMemberTiers(value) {
  requireThat(Array.isArray(value) && value.length > 0 && value.length <= 3, 400, 'Choose review tiers.');
  const tiers = [3, 2, 1].filter(tier => value.includes(tier));
  requireThat(tiers.length === value.length, 400, 'Invalid review tiers.');
  return tiers;
}

export function currentTierAccess(record, application) {
  if (!record || !application.decidedAt?.isEqual?.(record.decidedAt) || record.tiers === null) return null;
  return { tiers: checkedMemberTiers(record.tiers), visible: record.visible === true };
}

export async function authorize(ctx, tx, admin = false, includeTiers = false) {
  const { db, user, root, ref } = ctx;
  const uid = user.uid;
  const permission = admin
    ? db.collection('projectAdmins').doc(uid)
    : root.collection('applications').doc(uid);
  const [project, profile, grant, current, access] = await tx.getAll(
    root,
    db.collection('profiles').doc(uid),
    permission,
    ref,
    ...(!admin && includeTiers ? [tierAccessRef(root, uid)] : []),
  );
  requireThat(
    project.data()?.status === 'active' &&
      completeAccount(profile.data()) &&
      grant.exists &&
      current.exists,
  );
  const data = grant.data();
  const role = admin ? 'admin' : data.qualification?.type;
  if (!admin)
    requireThat(
      data.status === 'accepted' &&
        !data.revokedAt &&
        data.decidedAt &&
        ['medical', 'resident', 'attending'].includes(role) &&
        (!needsSpecialty(role) || !!specialtyName(profile.data()?.qualification)) &&
        project.data().eligibleUserTypes?.includes(role),
    );
  return { task: current.data(), role, tierAccess: currentTierAccess(access?.data(), data),
    operator: admin && data.canBrowseSiteMembers === true, decidedAt: !admin && data.decidedAt };
}
// Optional coverage only extends a clinical role to earlier rounds.
// Adjudication always requires a separate admin grant.
const coverage = ['resident/1', 'attending/1', 'attending/2'];
function checkedCoverage(value) {
  requireThat(Array.isArray(value) && value.length <= coverage.length, 400, 'Invalid tier settings');
  const selected = coverage.filter((key) => value.includes(key));
  requireThat(selected.length === value.length, 400, 'Invalid tier settings');
  return selected;
}
export function eligibleTiers(definition, settings, role, tierAccess) {
  const primary = definition.tiers.indexOf(role) + 1;
  requireThat(primary > 0);
  if (role === 'admin') return [primary];
  if (tierAccess) {
    requireThat(tierAccess.tiers.every(tier => ['medical','resident','attending'].includes(definition.tiers[tier - 1])));
    return tierAccess.tiers;
  }
  const tiers = [primary];
  for (let tier = primary - 1; tier > 0; tier--)
    if (settings.extraTiers?.includes(role + '/' + tier)) tiers.push(tier);
  return tiers;
}

// Read the signed-in person's existing ledger counters only. This is task-wide
// across batches and includes late credits. Reversed votes are already removed.
export async function contributions(ctx, tx) {
  const totals = (await tx.get(ctx.ref.collection('totals').doc(ctx.user.uid))).data() || {};
  const { count = 0, yes = 0, no = 0, unsure = 0, exclude = 0 } = totals;
  return { count, yes, no, unsure, exclude };
}

// Older tasks have one current batch. New releases keep a task-local list
// containing only batches still serving work, in release order.
export function openBatches(task) {
  return task.openBatches ?? (task.current ? [task.current] : []);
}

export async function scope(ctx, tx, admin = false, onboarding = false, selected) {
  const { task, role, tierAccess } = await authorize(ctx, tx, admin, true);
  const id = selected ?? openBatches(task).at(-1) ?? task.current;
  const ref = id && batchRef(ctx, id);
  const batch = ref && (await tx.get(ref)).data();
  if (selected !== undefined) {
    conflict(batch?.id === selected && !!batch.openedAt &&
      (batch.status === 'complete' || selected === task.current || openBatches(task).includes(selected)));
  }
  const version = batch?.version ?? task.activeVersion;
  const receipt = ctx.ref.collection('acknowledgements').doc(ctx.user.uid);
  const [pinned, ack] = await tx.getAll(versionRef(ctx.ref, version), receipt);
  const definition = pinned.data();
  const tiers = eligibleTiers(definition, batch || task, role, tierAccess);
  const acknowledged = ack.data();
  const requirements = evaluateRequirements(ctx, task, acknowledged);
  if (!onboarding) requireThat(requirements.ready, 409, 'Complete the current tutorial before reviewing.');
  return {
    task,
    batch,
    ref,
    definition,
    role,
    tiers,
    tierAccess,
    receipt,
    receiptData: acknowledged,
    requirements,
    acknowledged:
      requirements.ready &&
      acknowledged?.version === version &&
      acknowledged.revision === definition.onboarding.revision,
  };
}

export async function complete(ctx, id) {
  const ref = batchRef(ctx, id);
  await ctx.db.runTransaction(async (tx) => {
    const batch = (await tx.get(ref)).data();
    if (batch?.status !== 'open') return;
    const remaining = await tx.get(ref.collection('items').where('tier', '>', 0).limit(1));
    if (remaining.empty && batch.staged === batch.size) {
      tx.update(ref, { status: 'complete', completedAt: timestamp() });
      tx.update(ctx.ref, { openBatches: FieldValue.arrayRemove(id) });
    }
  });
}

const log = (ctx, tx, action, fields = {}) =>
  tx.create(ctx.ref.collection('operations').doc(), {
    uid: ctx.user.uid,
    action,
    at: timestamp(),
    ...fields,
  });

async function release(ctx, id, extraTiers, alongside) {
  const ref = batchRef(ctx, id);
  const size = ctx.store.counts[id];
  const start = await ctx.db.runTransaction(async (tx) => {
    const { task } = await authorize(ctx, tx, true);
    const current = task.current && (await tx.get(batchRef(ctx, task.current))).data();
    const previous = (await tx.get(ref)).data();
    if (previous?.status === 'open') return previous;
    // A second admin must see the latest release before adding another.
    // A partially staged inventory is safe to resume with its pinned settings.
    if (!previous && current && (current.status !== 'complete' || task.openBatches?.length)) {
      requireThat(alongside === task.current, 409, 'Refresh to confirm the next release.');
    }
    if (alongside !== undefined) conflict(alongside === task.current);
    conflict(!task.staging || task.staging === id);
    conflict(isDeepStrictEqual(extraTiers, (previous || task).extraTiers || []));
    if (previous) {
      conflict(previous.status === 'staging');
      return previous;
    }
    const definition = (await tx.get(versionRef(ctx.ref, task.activeVersion))).data();
    const batch = {
      id,
      size,
      revision,
      seed: randomUUID(),
      status: 'staging',
      version: definition.version,
      initialStep: definition.first.initial,
      samplePercent: definition.samplePercent,
      extraTiers,
      staged: 0,
      requestedBy: ctx.user.uid,
    };
    tx.create(ref, batch);
    tx.update(ctx.ref, { staging: id });
    log(ctx, tx, 'stage', { batch: id, version: definition.version, extraTiers });
    return batch;
  });
  if (start.status === 'open') return;
  const items = await ctx.store.inventory(ctx.bucket, id);
  conflict(items.length === size && size > 0);
  const digest = hash(JSON.stringify(items));
  // Each checkpoint commits with its items. Concurrent retries resume at the same
  // cursor and must see the exact same pinned object generations.
  let offset = start.staged;
  while (offset < size) {
    offset = await ctx.db.runTransaction(async (tx) => {
      const { task } = await authorize(ctx, tx, true);
      const batch = (await tx.get(ref)).data();
      if (batch.status === 'open') return size;
      conflict(
        task.staging === id && batch.status === 'staging' && (!batch.digest || batch.digest === digest),
      );
      const end = Math.min(batch.staged + 3 * queueWidth, size);
      const pages = new Map();
      for (let i = batch.staged; i < end; i++) {
        const photo = items[i];
        const page = i - (i % queueWidth);
        if (!pages.has(page)) pages.set(page, {});
        const ready = readyKey(1, 0, photo.id);
        pages.get(page)[queueField(i)] = ready;
        tx.create(ref.collection('items').doc(photo.id), {
          ...photo,
          slot: i,
          tier: 1,
          state: { ...initial, step: batch.initialStep },
          ready,
          votes: [],
          sequence: 0,
          leases: [],
          epoch: 0,
          latest: null,
        });
      }
      for (const [slot, fields] of pages) tx.create(queueRef(ref, slot), fields);
      tx.update(ref, { staged: end, digest });
      return end;
    });
  }
  await ctx.db.runTransaction(async (tx) => {
    const { task } = await authorize(ctx, tx, true);
    const batch = (await tx.get(ref)).data();
    if (batch.status === 'open') return;
    conflict(
      task.staging === id && batch.status === 'staging' && batch.staged === size && batch.digest === digest,
    );
    const ids = openBatches(task);
    const live = ids.length ? await tx.getAll(...ids.map(key => batchRef(ctx, key))) : [];
    const open = live.filter(doc => doc.get('status') === 'open');
    conflict(open.every(doc => doc.get('version') === batch.version));
    tx.update(ref, { status: 'open', openedAt: timestamp() });
    tx.update(ctx.ref, { current: id, staging: null, openBatches: [...open.map(doc => doc.id), id] });
    log(ctx, tx, 'release', { batch: id });
  });
}

export async function manage(ctx, input) {
  const { action, batch } = input;
  if (action === 'release') {
    requireThat(input.confirm === batch, 400, 'Confirm the batch');
    requireThat(!Object.hasOwn(input, 'preventRepeats'), 400, 'Refresh before confirming this batch.');
    await release(ctx, batch, checkedCoverage(input.extraTiers ?? []), input.alongside);
  } else {
    await ctx.db.runTransaction(async (tx) => {
      const { task } = await authorize(ctx, tx, true);
      if (action === 'configure') {
        conflict(!task.staging);
        requireThat(!Object.hasOwn(input, 'preventRepeats'), 400, 'Refresh before saving review tiers.');
        const changes = { extraTiers: checkedCoverage(input.extraTiers) };
        conflict(isDeepStrictEqual(input.previousTiers, task.extraTiers || []));
        tx.update(ctx.ref, changes);
        log(ctx, tx, action, changes);
        return;
      }
      const ref = batchRef(ctx, batch);
      const current = (await tx.get(ref)).data();
      const pause = action === 'pause';
      conflict(current?.openedAt && current.status === (pause ? 'open' : 'paused'));
      if (!pause) conflict(current.version === task.activeVersion);
      tx.update(ref, { status: pause ? 'paused' : 'open' });
      tx.update(ctx.ref, { openBatches: pause ? FieldValue.arrayRemove(batch) : FieldValue.arrayUnion(batch) });
      log(ctx, tx, action, { batch });
    });
  }
  const focus = !input.allReleased && ['pause', 'resume'].includes(action) ? batch : undefined;
  return dashboard(ctx, focus, input.allReleased);
}

// Count distinct photos in one consistent snapshot. Undo restores the original
// step, so neither a reverted vote nor an extra credit inflates these totals.
export async function releaseProgress(tx, ref, batch, includeQueues = false) {
  const items = ref.collection('items');
  const count = async (field, value) => (await tx.get(items.where(field, '==', value).count())).data().count;
  // Index 0 is complete, 1–3 are reviewer tiers, and 4 is admin review.
  const tiers = includeQueues ? [0, 1, 2, 3, 4] : [0, 1];
  const [untouched, ...queues] = await Promise.all([
    count('state.step', batch.initialStep || 'start'),
    ...tiers.map(tier => count('tier', tier)),
  ]);
  if (includeQueues) conflict(queues.reduce((sum, n) => sum + n, 0) === batch.size);
  const reviewed = batch.size - untouched;
  const throughFirst = batch.size - queues[1];
  const alerts = progressAlerts(batch.size, reviewed, throughFirst, batch.status);
  return { resolved: queues[0], reviewed, throughFirst, alerts, ...(includeQueues ? { queues } : {}) };
}

export function progressAlerts(size, reviewed, throughFirst, status) {
  const threshold = Math.ceil(size * 0.90);
  const alerts = [];
  if (size && ['open', 'complete'].includes(status)) {
    if (reviewed >= threshold) alerts.push('firstReview');
    if (throughFirst >= threshold) alerts.push('firstStage');
    if (status === 'complete') alerts.push('ready');
  }
  return alerts;
}

export async function eachBatch(docs, read) {
  for (let i = 0; i < docs.length; i += 8) {
    await Promise.all(docs.slice(i, i + 8).map(read));
  }
}

function inventoryTotals(counts) {
  const sizes = Object.values(counts);
  return { count: sizes.length, size: sizes.reduce((sum, size) => sum + size, 0) };
}

export const releasedBatches = (ctx, tx) => tx.get(ctx.ref.collection('batches')
  .where('status', 'in', ['open', 'paused', 'complete'])
  .select('size', 'status', 'initialStep', 'version'));

// Members only need the completed share of the full inventory. Count finalized
// photos in each unfinished release by index, without reading photos or votes.
export async function completionPercent(ctx, tx) {
  const { size } = inventoryTotals(ctx.store.counts);
  if (!size) return 0;
  const releases = await releasedBatches(ctx, tx);
  let resolved = 0;
  await eachBatch(releases.docs, async doc => {
    if (doc.get('status') === 'complete') resolved += doc.get('size');
    else {
      const totals = await tx.get(doc.ref.collection('items').where('tier', '==', 0).count());
      resolved += totals.data().count;
    }
  });
  conflict(resolved <= size);
  // Never round a nearly complete project to 100%. Keep the first photo visible.
  let units = 100000;
  while (resolved && resolved * units < size) units *= 10;
  return Math.floor(resolved * units / size) / (units / 100);
}

// The two bars share one snapshot. Staged photos stay in the unreleased
// portion of the inventory until the release transaction commits.
export async function projectProgress(tx, task, counts, releases) {
  const all = inventoryTotals(counts);
  const released = { count: releases.length, size: 0 };
  const queues = [0, 0, 0, 0, 0];
  const live = { size: 0, reviewed: 0, throughFirst: 0 };
  const unfinished = [];
  let openAdmin = 0;
  for (const doc of releases) {
    const { size, status } = doc.data();
    released.size += size;
    if (status === 'complete') queues[0] += size;
    else unfinished.push(doc);
  }
  await eachBatch(unfinished, async doc => {
    const batch = doc.data();
    const totals = await releaseProgress(tx, doc.ref, batch, true);
    totals.queues.forEach((count, tier) => { queues[tier] += count; });
    // Paused photos are still released but can't affect the live queue alert.
    if (batch.status === 'paused') return;
    openAdmin += totals.queues[4];
    live.size += batch.size;
    live.reviewed += totals.reviewed;
    live.throughFirst += totals.throughFirst;
  });
  live.alerts = released.size && !unfinished.length ? ['ready']
    : progressAlerts(live.size, live.reviewed, live.throughFirst, 'open');
  const canRelease = !task.staging && released.count < all.count;
  conflict(released.size <= all.size);
  return { released, all, queues, live, canRelease, openAdmin };
}

const inventoryQuery = ctx => ctx.ref.collection('batches')
  .select('status', 'version', 'size', 'staged', 'extraTiers', 'initialStep', 'announcementQueued');

function batchList(ctx, docs) {
  const states = new Map(docs.map(doc => {
    const { initialStep, ...metadata } = doc.data();
    return [doc.id, metadata];
  }));
  return Object.entries(ctx.store.counts).sort()
    .map(([id, size]) => ({ id, size, status: 'unreleased', ...states.get(id) }));
}

// Read inventory, controls and all counters at the same point in time.
// Only administrative changes target a particular release.
async function activity(ctx) {
  return ctx.db.runTransaction(async tx => {
    const { task } = await authorize(ctx, tx, true);
    // Each accepted submission has one permanent receipt, including late,
    // undone and invalidated votes. Retries reuse the original receipt.
    const [personal, inventory, mail, submissions] = await Promise.all([
      contributions(ctx, tx), tx.get(inventoryQuery(ctx)), tx.get(ctx.db.doc('approvalMail/settings')),
      tx.get(ctx.ref.collection('votes').count()),
    ]);
    const released = inventory.docs.filter(doc => ['open', 'paused', 'complete'].includes(doc.get('status')));
    const summary = await projectProgress(tx, task, ctx.store.counts, released);
    const { activeVersion, current, staging, extraTiers = [] } = task;
    return {
      ...summary, allTimeReviews: submissions.data().count, personal,
      batches: batchList(ctx, inventory.docs), tasks: ctx.tasks,
      ...(mail.get('enabled')===true && mail.get('batchAnnouncementsEnabled')===true ? {batchEmail:true} : {}),
      activeVersion, current, staging, extraTiers, browseEnabled: true, parallelReleases: true, processMap: true,
    };
  }, { readOnly: true });
}

export async function dashboard(ctx, focus, allReleased) {
  if (allReleased === true) {
    requireThat(focus === undefined, 400, 'Select one progress view.');
    return activity(ctx);
  }
  // Older clients still request a particular release.
  const { task, personal } = await ctx.db.runTransaction(async (tx) => {
    const { task } = await authorize(ctx, tx, true);
    return { task, personal: await contributions(ctx, tx) };
  });
  let queues = [0, 0, 0, 0, 0];
  let releaseStatus;
  const viewed = focus ?? task.current;
  if (viewed) {
    const currentRef = batchRef(ctx, viewed);
    if (focus) requireThat((await currentRef.get()).get('openedAt'), 400, 'Choose a released batch.');
    await complete(ctx, viewed);
    ({ queues, ...releaseStatus } = await ctx.db.runTransaction(async tx => {
      const batch = (await tx.get(currentRef)).data();
      return releaseProgress(tx, currentRef, batch, true);
    }, { readOnly: true }));
  }
  const batches = batchList(ctx, (await inventoryQuery(ctx).get()).docs);
  const { activeVersion, current, staging, extraTiers = [] } = task;
  return {
    batches,
    ...(releaseStatus?{releaseStatus}:{}),
    personal,
    queues,
    tasks: ctx.tasks,
    activeVersion,
    current,
    staging,
    extraTiers,
    browseEnabled: true,
    parallelReleases: true,
    viewed,
  };
}
