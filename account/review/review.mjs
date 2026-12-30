import { answerButton, answerOptions, keyBoxes, shortcut, showQuestion, swipeAnswer } from './choices.mjs?v=1';
import { trackTutorial } from './tutorial.mjs?v=1';
import { previewBuffer } from './buffer.mjs?v=3';
import { accuracyDialog, rowCards } from './three.mjs?v=1';

const get = (id) => document.getElementById(id);
const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function review(call, adjudicate, openTutorial = false) {
  const photo = get('photo');
  const stage = get('stage');
  const controls = document.querySelector('.choices');
  const tools = document.querySelector('.tools');
  const progress = get('status');
  const feedback = get('feedback');
  const comment = get('reviewComment');
  const earlier = get('earlierComments');
  const lowerNotes = get('lowerNotes');
  const caption = get('photoCaption');
  const captionText = get('captionText');
  function resetNotes() {
    caption.hidden = true;
    captionText.textContent = '';
    comment.value = '';
    earlier.open = false;
    earlier.hidden = true;
    lowerNotes.replaceChildren();
  }
  function showNotes(notes = []) {
    resetNotes();
    get('photoNotes').hidden = !task.commentsEnabled;
    comment.placeholder = adjudicate ? 'Optional admin comment' : 'Add a comment about this photo';
    if (!notes.length) return;
    earlier.hidden = false;
    earlier.querySelector('summary').textContent =
      notes.length + (notes.length === 1 ? ' earlier comment' : ' earlier comments');
    for (const note of notes) {
      const line = el('p');
      if (adjudicate) line.append(el('strong', 'Tier ' + note.tier), ' ');
      line.append(note.text);
      lowerNotes.append(line);
    }
  }
  const hints = Array.from(feedback.children);
  const undoButtons = [get('undo'), get('undoFinal')];
  const queueControl = get('queueControl');
  const queuePicker = get('reviewQueue');
  const queueNames = { tier1: 'Tier 1 · All', fresh: 'Tier 1 · Fresh', confirmation: 'Tier 1 · Confirmation',
    tier2: 'Tier 2', tier3: 'Tier 3' };
  let queue = '';
  function configureQueue() {
    const options = (task.adminQueues || []).filter(key => Object.hasOwn(queueNames, key));
    if (!options.includes(queue)) queue = '';
    queuePicker.replaceChildren(new Option('Auto · Highest first', ''),
      ...options.map(key => new Option(queueNames[key], key)));
    queuePicker.value = queue;
  }
  queuePicker.onchange = () => {
    if (busy || paused || retry || !task?.adminQueues ||
        !discard()) {
      queuePicker.value = queue;
      return;
    }
    queue = queuePicker.value;
    queuePicker.blur();
    buffer.stop(true);
    clear();
    run(next);
  };
  const dialogOpen = () => !!document.querySelector('dialog[open]');
  let task, options, assignment, objectURL, stagedURL, expiry, loading, drag, retry;
  let busy = false;
  let paused = false;
  let lastClick = -Infinity;
  const desktop = matchMedia('(min-width: 1000px) and (hover: hover) and (pointer: fine)');
  const canUseRows = () => !adjudicate && task?.threePhoto === true && desktop.matches &&
    !(/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1);
  const row = rowCards();
  let three = false, historyIndex = -1, showing;
  const hasPriorRow = () => three && !!task?.rows?.[historyIndex + 1];
  const canUndo = () => three && task?.rows?.length ? hasPriorRow() : !!task?.lastVote;
  const discard = () => !(comment.value.trim() || row.dirty()) || confirm('Discard unsaved answers and comments?');
  accuracyDialog(call);
  function updateMode() {
    if (!canUseRows()) three = false;
    get('viewBar').hidden = !canUseRows() || !['workspace','finished'].includes(showing) ||
      !!retry || !task.acknowledged || locked() || !['open','complete'].includes(task.status);
    get('singleView').setAttribute('aria-pressed',String(!three));
    get('threeView').setAttribute('aria-pressed',String(three));
    get('workspace').toggleAttribute('data-three',three);
    get('rowReview').hidden = !three;
    get('answerHelp').hidden = three;
    get('answerHelp').nextElementSibling.hidden = three;
    get('rowHelp').hidden = !three;
  }
  function switchView(selected) {
    if (busy || paused || retry || three === selected || !canUseRows() || !discard()) return;
    three = selected;
    buffer.stop(true);
    clear();
    updateMode();
    run(load);
  }
  get('singleView').onclick = () => switchView(false);
  get('threeView').onclick = () => switchView(true);
  function resized() {
    if (!get('workspace')) return;
    if (three && !canUseRows()) pause();
    updateMode();
  }
  desktop.addEventListener('change', resized);
  const active = () => !paused && three && canUseRows() && photo.isConnected;
  async function showRow(lead, index = -1, draft) {
    const editing = index >= 0;
    const prior = task.rows?.[index];
    clear();
    historyIndex = index;
    screen('workspace');
    totals();
    position.textContent = editing ? 'Previous row' : '';
    progress.textContent = '';
    if (!active() || document.hidden) return pause();
    const fresh = async lease => {
      const blob = (enabled() && await buffer.take(lease)) || (active() &&
        await request('image', {token:lease.token, rowToken:lease.rowToken}));
      return blob;
    };
    let cards, until;
    if (editing) {
      buffer.stop(true);
      const result = await request('reopenRow',prior);
      if (!active()) return;
      until = result.until;
      cards = await Promise.all(result.cards.map(async (source,i) => {
        const blob = source.available === false ? null : await request('image',{...prior,column:source.column});
        const kept = !source.locked && draft?.find(c => c.column === source.column);
        return active() && row.prepare(source,i,blob,task.commentsEnabled,kept);
      }));
    } else {
      const [first, result] = await Promise.all([
        fresh(lead), request('openRow',{token:lead.token,...ready()}),
      ]);
      if (!active()) return;
      const slots = [lead,...result.extras];
      until = Math.min(...slots.map(slot => slot.until));
      cards = await Promise.all(slots.map(async (source,i) => {
        const blob = i === 0 ? first : await fresh(source);
        return active() && row.prepare(source,i,blob,task.commentsEnabled);
      }));
    }
    if (!active()) return;
    if (until <= Date.now() || document.hidden) return pause();
    row.mount(cards, editing, !!draft);
    assignment = { token: lead?.token, until };
    if (!editing) {
      showPosition(lead.reviewTier,true);
      if (enabled()) buffer.start({ token:lead.token, until, three:true });
    } else if (cards[0]?.source.reviewTier) position.textContent += ' · Tier ' + cards[0].source.reviewTier;
    expiry = setTimeout(pause,until - Date.now());
  }
  async function backToReview() {
    clear();
    return load();
  }
  function submitRow() {
    if (busy || !active() || !assignment || dialogOpen() || retry) return;
    if (assignment.until <= Date.now() || document.hidden) return pause();
    const index = historyIndex, editing = index >= 0;
    const cards = row.values(editing);
    if (!cards.length) return run(backToReview);
    const fields = { requestId:crypto.randomUUID(), questionRevision:task.question.revision || 1,
      ...(editing ? task.rows[index] : {}), cards };
    const send = async () => {
      progress.textContent = 'Saving answers…';
      const result = await request(editing ? 'editRow' : 'voteRow',fields);
      retry = null;
      if (paused || !photo.isConnected) return;
      if (!active()) return backToReview();
      if (result.refreshLocks) return showRow(null,index,cards);
      if (editing) return backToReview();
      task.rows = result.rows;
      task.totals.count = (task.totals.count || 0) + cards.length;
      clear();
      return next();
    };
    retry = send;
    run(send);
  }
  get('rowSubmit').onclick = submitRow;
  get('rowCancel').onclick = () => { if (!busy) run(backToReview); };

  const intro = get('onboard');
  const video = get('tutorialVideo');
  let filmRequest, filmURL, playWhenReady;
  function introPage(rewards) {
    get('rewardsIntro').hidden = !rewards;
    get('introLesson').hidden = rewards;
    const title = rewards ? 'rewardsTitle' : 'introTitle';
    intro.setAttribute('aria-labelledby', title);
    if (!intro.open) intro.showModal();
    get(title).focus({ preventScroll: true });
    intro.scrollTop = 0;
  }
  function playLesson() {
    // Keep native play controls available if the browser requires a fresh tap.
    if (!document.hidden && intro.open && !get('messages')?.open) video.play().catch(() => {});
  }
  get('watchLesson').onclick = () => {
    introPage(false);
    if (filmURL) playLesson();
    else playWhenReady = !!filmRequest;
  };
  const locked = () => (task?.requirements ? !task.requirements.ready : !!task?.tutorialAvailable);
  function paintTutorial(point, duration, verifying = false) {
    const completed = !locked();
    const percent = completed ? 100 : Math.min(99, Math.floor((100 * point) / duration));
    get('watchProgress').toggleAttribute('data-complete', completed);
    get('tutorialProgress').value = percent;
    get('watchStatus').textContent = completed
      ? 'Tutorial complete'
      : verifying
        ? 'Saving completion…'
        : percent
          ? percent + '% watched · Finish the tutorial to start reviewing.'
          : 'Watch the full tutorial to start reviewing. Your progress saves automatically.';
  }
  function stopTutorial() {
    filmRequest?.abort();
    filmRequest = null;
    playWhenReady = false;
    video.onerror = null;
    video.pause();
    if (filmURL) {
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(filmURL);
      filmURL = null;
    }
    video.hidden = true;
  }
  function tutorialFailed() {
    stopTutorial();
    get('tutorialMessage').textContent = locked()
      ? 'Playback interrupted. Retry to resume from your last save.'
      : 'Video unavailable. You can still read the instructions below.';
    if (locked()) get('watchStatus').textContent = 'Finish the tutorial to start reviewing.';
    get('retryTutorial').hidden = false;
    get('tutorialNotice').hidden = false;
    get('introNotes').open = true;
  }
  async function showTutorial() {
    stopTutorial();
    const request = new AbortController();
    filmRequest = request;
    get('tutorialNotice').hidden = false;
    get('tutorialMessage').textContent = 'Loading tutorial…';
    get('watchProgress').hidden = false;
    paintTutorial(0, 1);
    get('retryTutorial').hidden = true;
    try {
      const { blob, playback } = await call('tutorial', {}, request.signal);
      if (request.signal.aborted || !intro.open) return;
      if (!blob.size || blob.type !== 'video/mp4') throw Error();
      async function confirmCompletion() {
        const latest = await call('info', {}, request.signal);
        if (request.signal.aborted || !intro.open) return;
        if (!latest.requirements?.ready) throw Error();
        task.requirements = latest.requirements;
        paintTutorial(1, 1);
        refresh();
      }
      if (playback?.complete) {
        if (locked()) await confirmCompletion();
      } else {
        if (!playback) throw Error();
        if (!locked()) {
          // Policy may have changed between opening the modal and fetching the video.
          task.requirements = { ready: false };
          task.acknowledged = false;
          refresh();
        }
        trackTutorial(video, playback, {
          signal: request.signal,
          save: (fields) => call('tutorialProgress', fields, request.signal),
          paint: paintTutorial,
          complete: confirmCompletion,
          fail: tutorialFailed,
        });
      }
      if (request.signal.aborted || !intro.open) return;
      filmURL = URL.createObjectURL(blob);
      video.onerror = tutorialFailed;
      video.src = filmURL;
      video.hidden = false;
      get('tutorialNotice').hidden = true;
      if (playWhenReady) playLesson();
    } catch {
      if (!request.signal.aborted && intro.open) tutorialFailed();
    }
  }
  get('retryTutorial').onclick = showTutorial;
  intro.oncancel = (event) => {
    event.preventDefault();
    get('exitIntro').click();
  };

  function screen(id) {
    if (id !== 'onboard' && intro.open) {
      stopTutorial();
      intro.close();
    }
    for (const name of ['onboard', 'workspace', 'finished']) get(name).hidden = name !== id;
    showing = id;
    updateMode();
    tools.hidden = id === 'onboard' || !task || !!retry;
    get('pause').hidden = id !== 'workspace';
    queueControl.hidden = tools.hidden || adjudicate || !task?.adminQueues?.length ||
      !task.acknowledged || task.status !== 'open' || locked();
  }
  function refresh() {
    for (const button of controls.children) button.disabled = busy || !objectURL || paused;
    for (const button of [...undoButtons,get('rowUndo')]) button.disabled = busy || !canUndo() || paused || !!retry;
    for (const id of ['singleView','threeView','compareViews']) get(id).disabled = busy || paused || !!retry;
    row.refresh(busy || paused || !assignment || !three);
    comment.disabled = busy || !objectURL || paused;
    queuePicker.disabled = busy || paused || !!retry || historyIndex >= 0;
    get('resume').disabled = busy;
    get('begin').disabled = busy || locked();
    get('reset').disabled = get('help').disabled = busy;
  }
  function hidePhoto() {
    resetNotes();
    photo.hidden = true;
    photo.removeAttribute('src');
    if (objectURL) URL.revokeObjectURL(objectURL);
    objectURL = null;
  }
  const position = get('position');
  let tally;
  function stopTally() {
    clearTimeout(tally?.timer);
    tally?.request?.abort();
    tally = undefined;
    position.removeAttribute('title');
  }
  function drawTally() {
    const { tier, left } = tally;
    const label = 'Tier ' + tier + (left ? ' · ' + left.toLocaleString('en-US') + ' left' : '');
    if (position.textContent !== label) position.textContent = label;
  }
  // Never wait on the count to show a photo or record an answer. If a new
  // photo arrives during a request, account for votes after that snapshot.
  async function refreshTally() {
    const snapshot = tally;
    if (!snapshot || !assignment || paused || !photo.isConnected || snapshot.request) return;
    const atStart = snapshot.advances;
    const controller = new AbortController();
    snapshot.request = controller;
    let delay = 20000;
    try {
      const result = await request('tierRemaining', { token: assignment.token }, controller.signal);
      if (tally !== snapshot || result.tier !== snapshot.tier ||
          !Number.isSafeInteger(result.remaining) || result.remaining < 1) return;
      const left = result.remaining - (snapshot.advances - atStart);
      snapshot.left = left > 0 ? left : null;
      if (!snapshot.left) delay = 500;
      drawTally();
    } catch (error) {
      // A vote can replace the assignment before the count request arrives.
      delay = error.status === 409 && snapshot.advances !== atStart ? 500 : 5000;
    } finally {
      snapshot.request = null;
      if (tally === snapshot) snapshot.timer = setTimeout(refreshTally, delay);
    }
  }
  function showPosition(tier, undoing) {
    if (!tier || adjudicate || !task.personalTierCounts) {
      stopTally();
      position.textContent = adjudicate ? 'Batch ' + task.batch.toUpperCase() + ' · Adjudication'
        : tier ? 'Tier ' + tier : 'Your reviews';
      return;
    }
    if (tally?.tier !== tier || undoing) {
      stopTally();
      tally = { tier, advances: 0, left: null };
      position.title = 'Photos available to you in this tier, including this one. The count can change as others review.';
    } else {
      tally.advances++;
      if (tally.left) tally.left--;
    }
    drawTally();
    if (!tally.left && !tally.request) {
      clearTimeout(tally.timer);
      void refreshTally();
    }
  }
  function clear(advancing = false) {
    row.clear();
    historyIndex = -1;
    if (!advancing) stopTally();
    clearTimeout(expiry);
    clearTimeout(loading);
    hidePhoto();
    if (stagedURL) URL.revokeObjectURL(stagedURL);
    stagedURL = null;
    assignment = null;
    drag = null;
    delete stage.dataset.drag;
    if (get('cue')) get('cue').hidden = true;
  }
  function totals() {
    const t = task?.totals || {};
    get('reviewed').textContent = (t.count || 0) + ' reviewed';
    get('totalYes').textContent = t.yes || 0;
    get('totalNo').textContent = t.no || 0;
    get('totalUnsure').textContent = (adjudicate ? t.exclude : t.unsure) || 0;
    get('totalUnsure').parentNode.lastChild.textContent = adjudicate ? 'Unreviewable' : 'Unsure';
  }
  function finish(title, message, keepHistory = false) {
    buffer.stop(keepHistory);
    clear();
    screen('finished');
    get('finishedTitle').textContent = title;
    get('doneMessage').textContent = message;
    get('reset').textContent = retry ? 'Retry' : 'Refresh';
    document.querySelector('.totals').hidden = !task;
    get('undoFinal').hidden = !canUndo() || !!retry;
    totals();
    get('finishedTitle').focus();
  }
  async function run(work) {
    if (busy) return;
    busy = true;
    refresh();
    try {
      await work();
    } catch (error) {
      if (paused || !get('review')?.childElementCount) return;
      if (error.status === 409) {
        retry = null;
        if (task) task.lastVote = null;
      }
      finish(
        error.status === 409 ? 'Review updated' : 'Review interrupted',
        error.status === 409 ? (!adjudicate && /batch|tier|queue|assignment/i.test(error.message) ? 'Refresh to continue reviewing photos.' : error.message) : 'Check your connection and try again.',
      );
      progress.textContent = '';
    } finally {
      busy = false;
      if (get('photo')) refresh();
    }
  }
  const request = (action, fields = {}, signal) =>
    call(action, { batch: task.batch, version: task.version, acrossBatches: true,
      ...(queue && ['next', 'prefetch', 'vote','openRow','voteRow'].includes(action) ? { queue } : {}), ...fields }, signal);
  const buffer = previewBuffer(request);
  const enabled = () => task.bufferSize === 5 && !!crypto.subtle;
  const ready = () => (enabled() ? { ready: buffer.ready() } : {});
  function controlsForTask() {
    const q = task.question;
    showQuestion(get('question'),q);
    get('instructions').textContent = [q.lead, q.emphasis, q.end].join(' ');
    get('introTask').textContent = task.name;
    get('introBody').textContent = task.onboarding.body;
    const reminder = get('lessonReminder');
    reminder.textContent = task.onboarding.reminder || '';
    reminder.hidden = !reminder.textContent;
    get('reopen').textContent = task.tutorialAvailable ? 'Tutorial and instructions' : 'View instructions';
    controls.replaceChildren();
    get('introChoices').replaceChildren();
    const undoHelp = get('undoHelp');
    get('answerHelp').replaceChildren();
    options = answerOptions(task.presentation.choices,adjudicate);
    for (const choice of options) {
      controls.append(answerButton(choice,choose));
      const term = el('dt', choice.label);
      term.dataset.tone = choice.tone;
      const row = el('div', '', 'row');
      const explanation = task.onboarding.examples[choice.id] || 'Set aside a photo that cannot be reviewed.';
      row.append(term, el('dd', explanation));
      get('introChoices').append(row);
      const shortcut = el('div', '', 'row');
      const keys = el('dd');
      keys.append(keyBoxes(choice));
      shortcut.append(term.cloneNode(true), keys);
      get('answerHelp').append(shortcut);
    }
    get('answerHelp').append(undoHelp);
    if (adjudicate)
      get('answerHelp').nextElementSibling.textContent =
        'Make a final decision or set aside an unreviewable photo.';
    if (/Mac|iPhone|iPad/.test(navigator.platform)) {
      for (const key of document.querySelectorAll('.undo-key')) key.textContent = '⌘ Z';
    }
  }

  function onboarding() {
    buffer.stop();
    clear();
    screen('onboard');
    const available = task.tutorialAvailable || locked();
    get('tutorialPanel').hidden = !available;
    get('introNotes').open = !available;
    const count = task.totals.count || 0;
    get('introTotal').textContent = count.toLocaleString() + ' reviewed';
    get('begin').textContent =
      task.status !== 'open'
        ? 'View review status'
        : task.acknowledged
          ? 'Continue reviewing'
          : 'Start Reviewing';
    introPage(!adjudicate && locked() && task.firstTutorial === true);
    if (available) showTutorial();
  }
  async function show(lease, feedbackDone, undoVote) {
    if (paused) return;
    if (lease.batch && lease.batch !== task.batch) {
      buffer.stop(true);
      task.batch = lease.batch;
    }
    if (three) return showRow(lease);
    screen('workspace');
    if (document.hidden || lease.until <= Date.now()) return pause();
    if (!assignment) get('photoMessage').hidden = false;
    totals();
    const buffered = enabled();
    const pending = buffered && buffer.take(lease, undoVote, assignment);
    const refill = () => buffer.start({ token: lease.token, until: lease.until });
    // A server-unlocked photo is already marked served. Refill the two
    // upcoming slots while decrypting and decoding the current photo.
    if (buffered && lease.preview) refill();
    const cached = await pending;
    if (paused) return;
    const blob = cached || (await request('image', { token: lease.token }));
    if (paused || !photo.isConnected) return;
    if (buffered && !lease.preview) refill();
    const image = new Image();
    stagedURL = URL.createObjectURL(blob);
    image.src = stagedURL;
    await Promise.all([image.decode(), feedbackDone]);
    if (paused || !photo.isConnected) return;
    if (lease.until <= Date.now() || document.hidden) return pause();
    // The previous photo may already be gone if the server or decoder was slow.
    const url = stagedURL;
    stagedURL = null;
    clear(true);
    objectURL = url;
    photo.src = url;
    showNotes(lease.comments);
    if (Object.hasOwn(lease, 'caption')) {
      captionText.textContent = lease.caption === null
        ? 'Caption temporarily unavailable.' : lease.caption || 'No caption available.';
      caption.hidden = false;
      captionText.scrollTop = 0;
    }
    assignment = { token: lease.token, until: lease.until, blob };
    // Change the label only when its own photo has finished decoding.
    showPosition(lease.reviewTier, undoVote);
    photo.hidden = false;
    get('photoMessage').hidden = true;
    progress.textContent = '';
    expiry = setTimeout(pause, lease.until - Date.now());
  }
  async function next(result, feedbackDone) {
    if (!assignment) progress.textContent = 'Finding your next photo…';
    let cursor;
    do {
      if (paused) return;
      result ??= await request('next', { cursor, ...ready() });
      if (result.token) return show(result, feedbackDone);
      cursor = result.cursor;
      result = null;
    } while (cursor);
    const [updated] = await Promise.all([call('info', { acrossBatches: true }), feedbackDone]);
    if (paused) return;
    const keep = !!updated.lastVote && updated.batch === task.batch && updated.version === task.version;
    task = updated;
    configureQueue();
    progress.textContent = '';
    if (task.status === 'complete') return finish('All caught up', 'Thank you for reviewing. Check back for more photos.', keep);
    if (queue) return finish('No photos in this queue', 'Choose another queue or switch to Auto.', keep);
    finish('All caught up', 'There are no photos waiting for you right now.', keep && task.status === 'open');
  }
  async function load() {
    buffer.stop();
    progress.textContent = 'Checking access…';
    task = await call('info', { acrossBatches: true });
    controlsForTask();
    configureQueue();
    progress.textContent = '';
    if (openTutorial) {
      openTutorial = false;
      return onboarding();
    }
    if (task.status === 'unreleased')
      return finish('No photos available', 'Check back soon for new photos.');
    if (task.status === 'paused') {
      task.lastVote = null;
      return finish('Review paused', 'The project team has paused photo review.');
    }
    if (task.status === 'complete') return finish('All caught up', 'Thank you for reviewing. Check back for more photos.');
    if (!task.acknowledged || locked()) return onboarding();
    return next();
  }
  async function commit(action, fields, feedbackDone) {
    const requestId = crypto.randomUUID();
    const send = async () => {
      const extra = action === 'vote' ? ready() : {};
      const result = await request(action, { ...fields, ...extra, requestId });
      retry = null;
      if (paused || !photo.isConnected) return;
      if (action === 'undo') {
        // Corrections can cross queues. Return to automatic routing for replay.
        queue = queuePicker.value = '';
        task.status = 'open';
        task.lastVote = result.lastVote || null;
        task.lastVoteBatch = result.lastVoteBatch || fields.batch;
        task.totals.count = Math.max(0, (task.totals.count || 0) - 1);
        return show({ ...result, batch: fields.batch }, feedbackDone, fields.vote);
      }
      if (enabled()) buffer.remember(result.vote, assignment);
      task.lastVote = result.vote || result.lastVote || null;
      task.lastVoteBatch = result.lastVoteBatch || task.batch;
      task.totals.count = (task.totals.count || 0) + 1;
      return next(result.next, feedbackDone);
    };
    retry = send;
    return send();
  }
  function choose(choice) {
    if (three || busy || paused || !assignment || dialogOpen() || performance.now() - lastClick < 240) return;
    lastClick = performance.now();
    run(async () => {
      const token = assignment.token;
      const panel = get('review');
      // Cap older task timings without changing the batch's pinned definition.
      const flashMs = Math.min(task.presentation.flashMs, 300);
      panel.style.setProperty('--flash-ms', flashMs + 'ms');
      panel.dataset.answer = choice.tone;
      feedback.replaceChildren(el('span', choice.label, 'confirmation'));
      const endFeedback = () => {
        delete panel.dataset.answer;
        feedback.replaceChildren(...hints);
      };
      const outgoing = objectURL;
      const feedbackDone = wait(flashMs).then(() => {
        if (paused || objectURL !== outgoing) return;
        // Retire only the displayed image. The assignment is still needed for
        // the vote receipt, and the next image may already be decoding.
        endFeedback();
        hidePhoto();
        loading = setTimeout(() => {
          get('photoMessage').hidden = false;
        }, 150);
      });
      try {
        const text = task.commentsEnabled && comment.value.trim();
        await commit(
          'vote',
          {
            token,
            answer: choice.id,
            questionRevision: task.question.revision || 1,
            ...(text ? { comment: text } : {}),
          },
          feedbackDone,
        );
      } finally {
        if (panel.hasAttribute('data-answer')) endFeedback();
      }
    });
  }
  function undo() {
    if (!busy && !paused && !retry && !dialogOpen() && canUndo() && get('onboard').hidden) {
      if (hasPriorRow()) {
        if (active() && discard()) run(() => showRow(null,historyIndex + 1));
        return;
      }
      if (three) {
        if (!discard()) return;
        three = false;
        clear();
        updateMode();
      }
      run(() => commit('undo', { batch: task.lastVoteBatch || task.batch, vote: task.lastVote, token: buffer.token(task.lastVote) }));
    }
  }
  function pause() {
    if (paused || !get('workspace') || get('workspace').hidden || !get('onboard')?.hidden) return;
    paused = true;
    buffer.stop();
    clear();
    refresh();
    get('guide').close();
    get('viewScores').close();
    get('paused').showModal();
  }
  get('pause').onclick = pause;
  get('resume').onclick = () => {
    if (busy) return;
    paused = false;
    get('paused').close();
    run(retry || load);
  };
  get('paused').oncancel = (event) => event.preventDefault();
  get('help').onclick = () => {
    if (task) get('guide').showModal();
  };
  get('close').onclick = () => get('guide').close();
  get('reopen').onclick = () => {
    get('guide').close();
    onboarding();
  };
  get('begin').onclick = () =>
    run(async () => {
      if (locked()) return;
      stopTutorial();
      const url = new URL(location.href);
      if (url.searchParams.get('mode') === 'tutorial') {
        url.searchParams.delete('mode');
        history.replaceState(null, '', url);
      }
      if (!task.acknowledged && task.status === 'open')
        await request('acknowledge', { revision: task.onboarding.revision });
      await load();
    });
  get('reset').onclick = () => run(retry || load);
  for (const button of [...undoButtons,get('rowUndo')]) button.onclick = undo;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      video.pause();
      buffer.stop();
      pause();
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.target?.closest?.('textarea, input, select, [contenteditable]') || event.isComposing) return;
    if (event.repeat || event.altKey || event.shiftKey || dialogOpen() || !get('workspace')) return;
    if (event.ctrlKey || event.metaKey) {
      if (event.key.toLowerCase() === 'z') {
        event.preventDefault();
        undo();
      }
      return;
    }
    if (three) {
      if (event.key.startsWith('Arrow') || ['1','2','3'].includes(event.key)) event.preventDefault();
      if (busy || !active() || !assignment) return;
      if (event.key === 'ArrowRight') submitRow();
      else if (['1','2','3'].includes(event.key)) row.cycle(Number(event.key) - 1);
      return;
    }
    const choice = shortcut(options,event.key);
    if (choice && assignment) {
      event.preventDefault();
      choose(choice);
    }
  });
  stage.onpointerdown = (event) => {
    if (!event.isPrimary || busy || !assignment || event.pointerType === 'mouse') return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    if (event.isTrusted) stage.setPointerCapture(event.pointerId);
  };
  stage.onpointermove = (event) => {
    if (drag?.id !== event.pointerId) return;
    const x = event.clientX - drag.x;
    const horizontal = Math.abs(x) > 22 && Math.abs(x) > Math.abs(event.clientY - drag.y) * 1.4;
    get('cue').hidden = !horizontal;
    if (!horizontal) {
      delete stage.dataset.drag;
      return;
    }
    stage.dataset.drag = x > 0 ? 'yes' : 'no';
    get('cue').textContent = x > 0 ? 'Yes' : 'No';
  };
  stage.onpointerup = stage.onpointercancel = (event) => {
    if (drag?.id !== event.pointerId) return;
    const x = event.clientX - drag.x;
    const y = event.clientY - drag.y;
    drag = null;
    delete stage.dataset.drag;
    if (get('cue')) get('cue').hidden = true;
    const choice=event.type==='pointerup' && swipeAnswer(options,x,y);
    if (choice) choose(choice);
  };
  run(load);
  return () => {
    desktop.removeEventListener('change', resized);
    stopTutorial();
    paused = true;
    buffer.stop();
    clear();
  };
}
