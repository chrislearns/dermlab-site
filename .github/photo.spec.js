const { test, expect, checkLayout } = require('./browser');
const { firebasePage } = require('./firebase-page');
const path = require('node:path');
const { createCipheriv, randomBytes, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');

test.beforeEach(firebasePage);

async function visit(page, mode = '', status = 'open', hash = '', guidance = false) {
  const { task, defaults, screeningQuestion } = await import('./review/policy.mjs');
  const { batchNotice } = await import('./review/mail-template.mjs');
  const state = {
    status,
    allTimeReviews: status === 'unreleased' ? 0 : 2485,
    votes: [],
    events: [],
    acknowledged: mode === 'tutorial',
    watched: mode === 'tutorial',
    saved: 0,
    admin: mode === 'admin',
    extraTiers: [],
  };
  await page.addInitScript(
    (admin) => {
      Object.assign(window.fakeFirebase, {
        initialSession: true,
        admin,
        profile: {
          firstName: 'Alex',
          country: 'US', state: 'MD', phone: '+12025550123',
          lastName: 'Lee',
          institution: 'Lab',
          qualification: { type: 'attending', specialty: 'Dermatology', email: 'a@hospital.org' },
          agreement: { version: 2, acceptedAt: 'server-time' },
        },
        records: { 'projects/derm1m-review/applications/sample': { status: 'accepted' } },
      });
    },
    mode === 'admin' || mode === 'adjudicate',
  );
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/review', async (route) => {
    const request = route.request();
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization,content-type',
      'Cache-Control': 'private, no-store',
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    expect(request.headers().authorization).toBe('Bearer synthetic-test-only');
    const input = request.postDataJSON();
    expect(input.project).toBe('derm1m-review');
    expect(input.task).toBe('relevance');
    const json = (value) => route.fulfill({ headers, json: value });
    const lease = { token: 'abc', until: Date.now() + 900000 };
    if (state.tiers) lease.reviewTier = state.tiers[state.votes.length];
    if (!state.votes.length && state.prior) lease.comments = state.prior;
    if (state.captions && Object.hasOwn(state.captions,state.votes.length))
      lease.caption = state.captions[state.votes.length];
    state.events.push(input);
    switch (input.action) {
      case 'acknowledge':
        state.acknowledged = true;
        return json({});
      case 'tutorial':
        expect(input.admin).toBe(false);
        return route.fulfill({
          headers: {
            ...headers,
            'Access-Control-Expose-Headers': 'X-Tutorial-Playback',
            'X-Tutorial-Playback': JSON.stringify(
              state.watched
                ? { complete: true }
                : {
                    token: 'fixture',
                    durationMs: 3000,
                    intervalMs: 700,
                    watchedMs: state.saved,
                    maxRate: 2,
                  },
            ),
          },
          contentType: 'video/mp4',
          // Three seconds of a solid color, no clinical images.
          body:
            ['#watch', '#first'].includes(hash)
              ? readFileSync(path.join(__dirname, 'tutorial-test.mp4'))
              : Buffer.from('invalid video'),
        });
      case 'tutorialProgress':
        expect(input.token).toBe('fixture');
        expect(input.watchedMs).toBeGreaterThan(state.saved);
        state.saved = input.watchedMs;
        if (input.ended) {
          expect(input.watchedMs).toBe(3000);
          await state.holdCompletion;
          state.watched = true;
        }
        return json({ complete: state.watched, watchedMs: state.saved });
      case 'tierRemaining': {
        const tier=state.tiers?.[state.votes.length];
        const remaining=state.remaining?.[state.votes.length];
        if(state.countGate && !state.votes.length) await state.countGate;
        if (!remaining) return route.abort('failed');
        return json({tier,remaining});
      }
      case 'info':
        return json({
          personalTierCounts: hash === '#tier-counts',
          ...task,
          ...defaults,
          ...(guidance && {onboarding: {
            ...defaults.onboarding,
            examples: {...defaults.onboarding.examples,no:'Exclude dermatopathology slides.'},
            reminder:'Choose No for dermatopathology slides. Dermoscopy counts as Yes.',
          }}),
          question: screeningQuestion,
          firstTutorial: hash === '#first' && !state.events.some((e) => e.action === 'tutorial'),
          tutorialAvailable: mode === 'tutorial' || hash === '#intro' || ['#watch', '#first'].includes(hash),
          requirements: { ready: state.watched || (hash !== '#intro' && !['#watch', '#first'].includes(hash)) },
          commentsEnabled: true,
          ...(state.beta ? { threePhoto:true, rows:state.recentRows || [],
            accuracy:{singleJudged:20,singleMatches:18,threeJudged:5,threeMatches:4} } : {}),
          adminQueues:state.adminQueues,
          bufferSize: state.preview ? 5 : undefined,
          acknowledged: state.acknowledged,
          status: state.status,
          batch: '00',
          totals: { count: state.votes.length },
          lastVote: state.votes.at(-1)?.requestId,
        });
      case 'prefetch':
        return json({
          previews: state.preview
            .slice(state.votes.length + Number(input.token === 'corrected'), state.votes.length + (input.limit || 5))
            .map(({ id }) => ({ id, until: lease.until })),
        });
      case 'preview': {
        const ticket = state.preview.find((p) => p.id === input.id);
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', ticket.key, iv);
        cipher.setAAD(Buffer.from(input.id));
        const body = Buffer.concat([
          iv,
          cipher.update(ticket.photo),
          cipher.final(),
          cipher.getAuthTag(),
          Buffer.from(ticket.receipt),
        ]);
        return route.fulfill({ headers, contentType: 'application/octet-stream', body });
      }
      case 'next':
        if (state.adminQueues) {
          if (input.queue==='tier2') return json({cursor:null});
          return json({...lease,reviewTier:input.queue==='tier3'?3:1});
        }
        if (state.switchBatch && state.votes.length === 1) return json({...lease,batch:'01'});
        return json(state.votes.length === 3 ? { cursor: null } : lease);
      case 'browse':
        if (input.allReleased) {
          const id = input.after ? '01' : '00';
          return json({ photos: [{ batch:id, slot:5, tier:2, sequence:1 }], more: !input.after });
        }
        return json({
          photos:
            input.filter === 'no'
              ? []
              : [
                  { slot: 5, tier: 2, sequence: 1 },
                  { slot: 7, tier: 2, sequence: 2 },
                ],
          more: false,
        });
      case 'adminComment':
        state.saved = input;
        return json({ saved: true });
      case 'comments': {
        const rows =
          input.slot === 5 ? [{ tier: 1, kind: 'vote', at: 1, text: 'Check <em>the edges</em>' }] : [];
        if (state.saved?.slot === input.slot && state.saved.batch === input.batch)
          rows.unshift({ tier: 4, kind: 'admin', at: 2, text: state.saved.comment });
        return json({ rows, after: null });
      }
      case 'openRow':
        return json({extras:['def','ghi'].map(token=>({...lease,token,rowToken:lease.token}))});
      case 'voteRow':
        state.submission = input.cards;
        state.recentRows = [{historyRow:'row',batch:'00'}];
        return json({rows:state.recentRows});
      case 'reopenRow':
        return json({until:lease.until,cards:state.submission.map((card,i)=>({
          answer:card.answer,comment:card.comment,column:i+1,available:true,locked:i===1,
        }))});
      case 'editRow':
        state.changed = input.cards;
        return json({});
      case 'browseImage':
      case 'image': {
        const asset = state.beta ? input.column - 1 || ({def:1,ghi:2})[input.token] || 0 : 0;
        return route.fulfill({
          headers,
          contentType: 'image/webp',
          path: path.join(__dirname, '../assets/' + asset + '.webp'),
        });
      }
      case 'vote':
        if (state.voteGate) await state.voteGate;
        state.votes.push(input);
        if (state.preview) {
          const { id, receipt, key } = state.preview[state.votes.length - 1];
          if (input.token === 'corrected')
            return json({ vote: input.requestId, next: { ...lease, token: id } });
          expect(input.ready).toContain(receipt);
          const next = {
            ...lease,
            token: id,
            preview: { id, key: (state.corrupt ? randomBytes(32) : key).toString('base64') },
          };
          return json({ vote: input.requestId, next });
        }
        if (state.votes.length === 3) state.status = 'complete';
        return json({ vote: input.requestId });
      case 'undo':
        expect(input.vote).toBe(state.votes.pop().requestId);
        state.status = 'open';
        lease.lastVote = state.votes.at(-1)?.requestId;
        if (state.tiers) lease.reviewTier = state.tiers[state.votes.length];
        if (state.preview) return json({ ...lease, token: 'corrected', reuse: true });
        return json(lease);
      case 'report':
        return json({
          rows: [
            {
              id: 'event1',
              uid: 'test-reviewer',
              name: 'Test reviewer',
              active: true,
              at: 1,
              batch: '00',
              tier: 1,
              photo: 'fixture',
              answer: 'no',
              outcome: 'overturned',
              sameTier: true,
              overturns: [
                {
                  kind: 'same-tier',
                  tier: 1,
                  by: 'event4',
                  actionIds: ['event1', 'event2', 'event3', 'event4'],
                  decision: 'yes',
                },
              ],
            },
          ],
          totals: { count: 1, sameTier: 1 },
        });
      case 'history':
        return json({
          verified: true,
          version: 1,
          actions: [1, 2, 3, 4].map((i) => ({
            sequence: i,
            uid: 'reviewer' + i,
            id: 'event' + i,
            at: i,
            tier: 1,
            answer: i === 1 ? 'no' : 'yes',
            before: { tier: 1, route: 'initial' },
            after: i === 4 ? { final: 'yes' } : { tier: 1, route: 'initial' },
          })),
        });
      case 'reconcile':
        return json({ matches: true });
      case 'previewBatchEmail':
      case 'sendBatchEmail': {
        expect(input.admin).toBe(true);
        const selected=state.multiple?.find(b=>b.id===input.batch);
        const {model}=batchNotice(input.project,{name:'Derm1M Review',privacy:'public'},selected?.size||1626);
        if(input.action==='sendBatchEmail') {
          expect(input.confirm).toBe('preview-'+input.batch);
          expect(Object.keys(input).sort()).toEqual(['action','admin','batch','confirm','project','task']);
          if(state.lostReply) {
            state.lostReply=false;
            state.announced=input.batch;
            return route.abort('connectionreset');
          }
          state.announced=input.batch;
          if(selected)selected.announcementQueued=true;
        }
        const queued=state.announced===input.batch;
        return json(queued?{model,queued,total:65,submitted:12,suppressed:1,failed:0,uncertain:0}:
          {model,queued,total:65,available:34,preview:'preview-'+input.batch});
      }
      case 'processMap':
        expect(input.admin).toBe(true);
        expect(Object.keys(input).sort()).toEqual(['action','admin','project','task']);
        if(state.flowFailure){state.flowFailure=false;return route.abort('failed');}
        return json(state.flow);
      case 'configure':
      case 'pause':
      case 'resume':
      case 'release':
      case 'dashboard':
        expect(input.allReleased).toBe(true);
        expect(input.focus).toBeUndefined();
        if (state.multiple) {
          const batches = state.multiple;
          if (input.action === 'release') {
            batches.find(b => b.id === input.batch).status = 'open';
            state.latest = input.batch;
          }
          if (['pause','resume'].includes(input.action))
            batches.find(b => b.id === input.batch).status = input.action === 'pause' ? 'paused' : 'open';
          const released = batches.filter(b => ['open','complete','paused'].includes(b.status));
          const size = released.reduce((sum,b)=>sum+b.size,0);
          return json({batches, batchEmail:true, parallelReleases:true, browseEnabled:true, activeVersion:1, current:state.latest || '00',
            released:{count:released.length,size}, all:{count:3,size:4782}, openAdmin:0, canRelease:true,
            queues:[700,size-784,81,3,0], extraTiers:[], allTimeReviews:state.allTimeReviews,
            live:{size,reviewed:1526,throughFirst:784,alerts:released.length===1 ? ['firstReview'] : []}});
        }
        if (input.action === 'configure') {
          if (input.extraTiers) state.extraTiers = input.extraTiers;
        }
        if (input.action === 'pause') state.status = 'paused';
        if (['resume', 'release'].includes(input.action)) state.status = 'open';
        return json({
          batchEmail: true,
          batches: [{ id: '00', status: state.status, size: 1626, announcementQueued:state.announced==='00' }],
          browseEnabled: true, processMap:true,
          allTimeReviews: state.allTimeReviews,
          personal: { count: 10, yes: 5, no: 2, unsure: 2, exclude: 1 },
          activeVersion: 1,
          current: state.status === 'unreleased' ? null : '00',
          released: state.status === 'unreleased' ? {count:0,size:0} : {count:1,size:1626},
          all: {count:1,size:1626},
          openAdmin: state.status === 'open' ? 1 : 0,
          live: {alerts:[]},
          queues: state.status === 'unreleased' ? [0,0,0,0,0] : [1, 1619, 2, 3, 1],
          extraTiers: state.extraTiers,
        });
      default:
        throw Error('Unexpected request');
    }
  });
  await page.goto('/account/review/' + (mode ? '?mode=' + mode : '') + hash);
  return state;
}

test('a returning member can watch the task tutorial without leasing a photo or casting a vote', async ({
  page,
}) => {
  const state = await visit(page, 'tutorial');
  const intro = page.locator('#onboard');
  await expect(intro).toBeVisible();
  await expect(page.locator('#rewardsIntro')).toBeHidden();
  await expect(page.locator('dialog[open] #tutorialPanel')).toBeVisible();
  await expect(page.locator('#retryTutorial')).toBeVisible();
  await expect(page.locator('#introBody')).toBeVisible();
  expect(state.events.map((x) => x.action)).toEqual(['info', 'tutorial']);
  await checkLayout(page);
  await page.locator('#begin').click();
  await expect(page.locator('#yes')).toBeEnabled();
  await expect(intro).toBeHidden();
  expect(await page.locator('video').getAttribute('src')).toBeNull();
  await expect(page).toHaveURL('/projects/derm1m-review/review/?task=relevance');
  expect(state.events.some((x) => x.action === 'acknowledge')).toBe(false);
  await page.locator('#help').click();
  await page.locator('#reopen').click();
  await expect(intro).toBeVisible();
  await expect.poll(() => state.events.filter((x) => x.action === 'tutorial').length).toBe(2);
  expect(state.votes).toHaveLength(0);
});

test('unavailable required video keeps the queue closed even if the start control is edited', async ({
  page,
}) => {
  const state = await visit(page, '', 'open', '#intro');
  await expect(page.locator('dialog[open] #tutorialPanel')).toBeVisible();
  await expect.poll(() => state.events.filter((x) => x.action === 'tutorial').length).toBe(1);
  await expect(page.locator('#retryTutorial')).toBeVisible();
  await expect(page.locator('#begin')).toBeDisabled();
  await page.locator('#begin').evaluate((button) => {
    button.disabled = false;
    button.click();
  });
  await expect(page.locator('#begin')).toBeDisabled();
  expect(state.events.map((e) => e.action)).toEqual(['info', 'tutorial']);
  await checkLayout(page);
});

test('rewards precede the first video play and stay out of the way on return', async ({ page }) => {
  const state = await visit(page, '', 'open', '#first');
  const video = page.locator('#tutorialVideo');
  const start = page.locator('#begin');
  await expect(page.getByRole('dialog', { name: 'What you can earn.' })).toBeVisible();
  await expect(page.locator('#rewardsTitle')).toBeFocused();
  await expect(page.locator('#rewardsIntro')).toContainText('Monthly prizes');
  await expect(page.locator('#rewardsIntro')).toContainText('Quarterly DermLab Award');
  await expect(page.locator('#rewardsIntro')).toContainText('the top contributor across all DermLab projects');
  await expect(start).toBeHidden();
  await expect(video).toBeHidden();
  await expect(start).toBeDisabled();
  await checkLayout(page);
  expect(state.events.some((e) => ['next', 'image', 'acknowledge', 'tutorialProgress'].includes(e.action))).toBe(false);
  await video.evaluate((v) => { v.muted = true; });
  await page.getByRole('button', { name: 'Watch tutorial' }).click();
  await expect(page.locator('#rewardsIntro')).toBeHidden();
  await expect(page.locator('#introTitle')).toBeFocused();
  await expect(video).toBeVisible();
  await expect(start).toHaveText('Start Reviewing');
  await expect(start).toBeDisabled();
  await page.waitForFunction(() => document.querySelector('video').readyState >= 2, {}, { timeout: 4400 });
  await expect.poll(() => video.evaluate((v) => v.paused)).toBe(false);
  await page.reload();
  await expect(video).toBeVisible();
  await expect(page.locator('#rewardsIntro')).toBeHidden();
  await expect(start).toBeDisabled();
  expect(state.events.some((e) => ['next', 'image', 'acknowledge'].includes(e.action))).toBe(false);
});

test('review requires continuous playback, server confirmation and an explicit start', async ({ page }) => {
  const state = await visit(page, '', 'open', '#watch');
  const video = page.locator('#tutorialVideo');
  const start = page.locator('#begin');
  let confirm;
  state.holdCompletion = new Promise((resolve) => {
    confirm = resolve;
  });
  await expect(start).toBeDisabled();
  await expect(video).toBeVisible();
  await page.waitForFunction(() => document.querySelector('video').readyState >= 2, {}, { timeout: 4400 });
  await video.evaluate((v) => {
    v.currentTime = v.duration;
  });
  await expect.poll(() => video.evaluate((v) => v.currentTime)).toBeLessThan(0.1);
  expect(state.saved).toBe(0);
  await video.evaluate(async (v) => {
    v.muted = true;
    await v.play();
  });
  await expect.poll(() => state.saved).toBeGreaterThan(0);
  await expect(page.locator('#watchStatus')).toHaveText('Saving completion…', { timeout: 8500 });
  await expect(start).toBeDisabled();
  confirm();
  await expect(start).toBeEnabled();
  await expect(start).toHaveCSS('background-color', 'rgb(166, 235, 202)');
  await expect(page.locator('#watchStatus')).toHaveText('Tutorial complete');
  expect(state.events.some((e) => ['next', 'image', 'acknowledge'].includes(e.action))).toBe(false);
  await start.click();
  await expect(page.locator('#yes')).toBeEnabled();
  expect(state.events.filter((x) => x.action === 'acknowledge')).toHaveLength(1);
  expect(state.votes).toHaveLength(0);
});

test('a member sees the unreleased message without asking for a photo', async ({ page }) => {
  const state = await visit(page, '', 'unreleased');
  await expect(page.locator('#finishedTitle')).toHaveText('No photos available');
  await expect(page).toHaveURL('/projects/derm1m-review/review/?task=relevance');
  expect(state.events.map((x) => x.action)).toEqual(['info']);
  await checkLayout(page);
});

test('instructions, independent answers, visible flashes, pause, last-photo undo and revocation', async ({
  page,
  isMobile,
}) => {
  const state = await visit(page);
  await expect(page.locator('#introBody')).toContainText('Work independently');
  await checkLayout(page);
  await page.locator('#begin').click();
  const answer = page.locator('#yes');
  await expect(answer).toBeEnabled();
  const question = 'Does this photo represent either a dermatologic condition or normal skin?';
  await expect(page.locator('#question')).toHaveText(question);
  await expect(page.locator('#photo')).toHaveCSS('object-fit', 'contain');
  await checkLayout(page);
  await page.reload();
  await expect(answer).toBeEnabled();
  await expect(page.locator('#onboard')).toBeHidden();
  await page.locator('#help').click();
  await expect(page.locator('#instructions')).toHaveText(question);
  await expect(page.locator('#lessonReminder')).toBeHidden();
  await page.locator('#reopen').click();
  await page.locator('#begin').click();
  await expect(answer).toBeEnabled();
  expect(state.events.filter((x) => x.action === 'acknowledge')).toHaveLength(1);
  await page.locator('#pause').click();
  await expect(page.locator('#photo')).toBeHidden();
  await page.locator('#resume').click();
  const swipe = async (direction) => {
    const stage = page.locator('#stage');
    const props = { pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: 180, clientY: 150 };
    await stage.dispatchEvent('pointerdown', props);
    await stage.dispatchEvent('pointerup', { ...props, clientX: 180 + direction * 120 });
  };
  for (const [key, choice, dir] of [
    ['ArrowRight', 'yes', 1],
    ['ArrowLeft', 'no', -1],
    ['u', 'unsure', 0],
  ]) {
    await expect(answer).toBeEnabled();
    if (isMobile && dir) await swipe(dir);
    else if (isMobile) await page.locator('#unsure').click();
    else await page.keyboard.press(key);
    await expect(page.locator('#review')).toHaveAttribute('data-answer', choice);
    await expect(page.locator('.confirmation')).toHaveText(new RegExp(choice, 'i'));
    await page.keyboard.press('y');
  }
  await expect(page.locator('#finishedTitle')).toHaveText('All caught up');
  await expect(page.locator('#undoFinal')).toBeVisible();
  expect(state.votes.map((v) => v.answer)).toEqual(['yes', 'no', 'unsure']);
  if (isMobile) await page.locator('#undoFinal').click();
  else await page.keyboard.press('Control+z');
  await expect(answer).toBeEnabled();
  expect(state.votes).toHaveLength(2);
  await page.evaluate(() => {
    window.fakeFirebase.records = {};
    window.refreshAssignment();
  });
  await expect(page.locator('#review')).toBeEmpty();
});

test('the review flash and transition finish together at 300 ms for existing batches', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.clock.install();
  const state = await visit(page);
  await page.locator('#begin').click();
  const yes = page.locator('#yes');
  await expect(yes).toBeEnabled();
  await page.clock.pauseAt(new Date(Date.now() + 3000));
  await page.keyboard.press('y');
  await expect(page.locator('#stage')).toHaveCSS('animation-duration', '0.3s');
  await expect(page.locator('.confirmation')).toHaveCSS('animation-duration', '0.3s');
  await page.clock.fastForward(299);
  await expect(yes).toBeDisabled();
  await page.keyboard.press('n');
  await page.clock.fastForward(1);
  await expect(yes).toBeEnabled();
  await expect(page.locator('.confirmation')).toHaveCount(0);
  expect(state.votes.map((vote) => vote.answer)).toEqual(['yes']);
});

test('a slow vote clears the old photo at 300 ms and never accepts another answer while waiting', async ({
  page,
}) => {
  await page.clock.install();
  const state = await visit(page);
  let release;
  state.voteGate = new Promise((resolve) => {
    release = resolve;
  });
  const photo = page.locator('#photo');
  const yes = page.locator('#yes');
  await page.locator('#begin').click();
  await expect(yes).toBeEnabled();
  const old = await photo.getAttribute('src');
  await page.clock.pauseAt(new Date(Date.now() + 3000));
  await page.keyboard.press('y');
  await page.clock.fastForward(299);
  await expect(photo).toHaveAttribute('src', old);
  await page.clock.fastForward(1);
  await expect(photo).toBeHidden();
  await expect(photo).not.toHaveAttribute('src', /.+/);
  await expect(page.locator('.confirmation')).toHaveCount(0);
  await page.clock.fastForward(500);
  await expect(page.locator('#photoMessage')).toBeVisible();
  await expect(yes).toBeDisabled();
  await page.keyboard.press('n');
  release();
  await expect(yes).toBeEnabled();
  await expect(photo).toBeVisible();
  await expect(photo).not.toHaveAttribute('src', old);
  await expect(page.locator('#photoMessage')).toBeHidden();
  expect(state.votes.map((vote) => vote.answer)).toEqual(['yes']);
});

test('batch release requires confirmation, controls work and admins can verify overturn references', async ({
  page,
}) => {
  const state = await visit(page, 'admin', 'unreleased');
  await expect(page.locator('#batchTitle')).toHaveText('No batch released');
  await expect(page.locator('#reviewCount')).toHaveText('0');
  await expect(page.locator('#prevent')).toHaveCount(0);
  await expect(page.locator('#admin')).not.toContainText(/prevent repeat|repeat prevention/i);
  await checkLayout(page);
  await expect(page.locator('#adminContributions strong')).toHaveText(['10', '5', '2', '2', '1']);
  await page.locator('#release').click();
  await expect(page.locator('#releaseDetails')).not.toContainText(/repeat prevention/i);
  await expect(page.locator('#confirm')).toBeDisabled();
  await page.locator('#cancel').click();
  expect(state.events.some((x) => x.action === 'release')).toBe(false);
  await page.locator('#release').click();
  await page.locator('#confirmId').fill('00');
  await page.locator('#confirm').click();
  await page.locator('#coverage summary').click();
  await page.getByRole('button', { name: 'Pause batch' }).click();
  expect(state.events.find((event) => event.action === 'release')).not.toHaveProperty('preventRepeats');
  await expect(page.getByRole('link', { name: 'Resolve cases' })).toBeHidden();
  await page.getByRole('button', { name: 'Resume batch' }).click();
  await expect(page.getByRole('link', { name: 'Resolve cases' })).toBeVisible();
  await expect(page.locator('#resolveCases .review-badge')).toHaveText('1');
  await page.locator('[name=outcome]').selectOption('sameTier');
  await page.getByRole('button', { name: 'Filter' }).click();
  await page.getByRole('button', { name: 'test-reviewer' }).click();
  await page.getByRole('button', { name: 'Verify totals' }).click();
  await expect(page.locator('#personal')).toContainText('Totals verified');
  await page.getByRole('button', { name: 'View history' }).click();
  await expect(page.locator('#timeline article')).toHaveCount(4);
  await expect(page.locator('#timeline')).toContainText('Deciding action event4');
  await checkLayout(page);
});

const memberPath = '/projects/derm1m-review/review/?task=relevance';
test('admins can copy a safe member link and confirm overlapping tiers', async ({ page, baseURL }) => {
  const state = await visit(page, 'admin', 'unreleased');
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value) => {
          window.copied = value;
        },
      },
    }),
  );
  await page.locator('#copyReview').click();
  await expect(page.locator('#adminMessage')).toContainText('Review link copied');
  expect(await page.evaluate(() => window.copied)).toBe(baseURL + memberPath);
  await page.locator('#tierPanel summary').click();
  await page.getByLabel('Residents in Tier 1').check();
  await expect(page.locator('#release')).toBeDisabled();
  await page.getByLabel('Attendings in Tier 2').check();
  await page.locator('#saveTiers').click();
  await expect(page.locator('#tierStatus')).toContainText('Saved');
  expect(state.extraTiers).toEqual(['resident/1', 'attending/2']);
  expect(state.events.find((event) => event.action === 'configure')).not.toHaveProperty('preventRepeats');
  await checkLayout(page);
  await page.locator('#release').click();
  await expect(page.locator('#releaseDetails')).toContainText('medical students and residents');
  await expect(page.locator('#releaseDetails')).toContainText('residents and attendings');
  await page.locator('#cancel').click();
  expect(state.events.some((e) => e.action === 'release')).toBe(false);
});

test('the shared link carries only the task through sign-in and profile completion', async ({ page }) => {
  await page.goto(memberPath + '&token=ignore&return=https://example.org');
  await expect(page).toHaveURL(memberPath);
  const login = page.getByRole('link', { name: 'Sign in to DermLab' });
  await expect(login).toHaveAttribute(
    'href',
    '/account/?review=1&project=derm1m-review&task=relevance#signin',
  );
  await checkLayout(page);
  await login.click();
  await expect(page.locator('#sign-in')).toBeVisible();
  const old = {
    firstName: 'Test',
    lastName: 'User',
    institution: 'Hospital',
    qualification: { type: 'resident', email: 'test@hospital.org', year: 2090 },
    agreement: { version: 1, acceptedAt: 'earlier' },
  };
  await page.evaluate((profile) => {
    window.fakeFirebase.profile = profile;
  }, old);
  await page.locator('#sign-in').click();
  await expect(page).toHaveURL(/#update-profile$/);
  await page.locator('#graduationMonth').selectOption('5');
  await page.selectOption('#specialty','Dermatology');
  await page.locator('#phone').fill('+44 20 7946 0123');
  await page.selectOption('#country','US');
  await page.selectOption('#state','MD');
  await page.locator('#agree').check();
  await page.locator('#save-profile').click();
  await expect(page).toHaveURL(memberPath);
});

test('a tutorial link survives sign-in without switching to a review assignment', async ({ page }) => {
  await page.goto(memberPath + '&mode=tutorial');
  await expect(page.locator('#continue')).toHaveAttribute(
    'href',
    '/account/?review=1&project=derm1m-review&task=relevance&mode=tutorial#signin',
  );
});

test('unknown projects and duplicate task parameters fail closed', async ({ page }) => {
  for (const link of [
    '/account/review/?project=unlisted&task=relevance',
    memberPath + '&task=other',
    memberPath + '&mode=promote',
  ]) {
    await page.goto(link);
    await expect(page.locator('#gateNote')).toContainText('invalid');
    await expect(page.locator('#review')).toBeEmpty();
  }
});

test('the queue refills one at a time, reuses an approved undo and recovers from a damaged preview', async ({
  page,
}) => {
  const state = await visit(page);
  await expect(page.locator('#begin')).toBeVisible();
  const actions = (name) => state.events.filter((event) => event.action === name);
  const photo = readFileSync(path.join(__dirname, '../assets/1.webp'));
  state.preview = Array.from({ length: 9 }, () => ({
    id: randomUUID(),
    receipt: randomUUID(),
    key: randomBytes(32),
    photo,
  }));
  await page.evaluate(() => {
    const read = Response.prototype.arrayBuffer;
    window.downloaded = 0;
    Response.prototype.arrayBuffer = async function () {
      const bytes = await read.call(this);
      if (this.headers.get('content-type')?.includes('application/octet-stream')) window.downloaded++;
      return bytes;
    };
  });
  const done = (count) => expect.poll(() => page.evaluate(() => window.downloaded)).toBe(count);
  await page.locator('#begin').click();
  await done(2);
  expect(actions('prefetch')[0].limit).toBe(2);
  expect(actions('image')).toHaveLength(1);
  const answer = page.locator('#yes');
  for (let n = 1; n <= 2; n++) {
    await answer.click();
    await expect(page.locator('.confirmation')).toBeVisible();
    await expect(answer).toBeEnabled();
    await done(n + 2);
    expect(actions('vote').at(-1).ready).toHaveLength(2);
    expect(actions('image')).toHaveLength(1);
    expect(actions('next')).toHaveLength(1);
  }
  await page.keyboard.press('Control+z');
  await expect(answer).toBeEnabled();
  expect(actions('undo')[0].token).toBe(state.preview[0].id);
  expect(actions('image')).toHaveLength(1);
  await page.locator('#no').click();
  await expect(answer).toBeEnabled();
  expect(actions('image')).toHaveLength(1);
  await done(5);
  state.corrupt = true;
  await answer.click();
  await expect(answer).toBeEnabled();
  expect(actions('image')).toHaveLength(2);
  expect(actions('image').at(-1).token).toBe(state.preview[2].id);
  await page.locator('#pause').click();
  await expect(page.locator('#photo')).not.toHaveAttribute('src', /.+/);
  await page.evaluate(() => {
    window.fakeFirebase.records = {};
    window.refreshAssignment();
  });
  await expect(page.locator('#review')).toBeEmpty();
});

test('the browser retains only five previous photos and drops background work on stop', async ({ page }) => {
  await visit(page, '', 'unreleased');
  const result = await page.evaluate(async () => {
    const { previewBuffer } = await import('/account/review/buffer.mjs?v=2');
    const until = Date.now() + 10000;
    const pending = [];
    const buffer = previewBuffer(async (action, data, signal) => {
      if (action === 'prefetch') return { previews: Array.from({ length: 8 }, (_, id) => ({ id, until })) };
      pending.push(signal);
      return new Promise((resolve) => signal.addEventListener('abort', () => resolve(new ArrayBuffer(80))));
    });
    const votes = Array.from({ length: 7 }, (_, index) => 'v' + index);
    for (const token of votes) buffer.remember(token, { token, until, blob: new Blob(['fixture']) });
    const retained = votes.filter(buffer.token);
    await buffer.start({ token: 'current', until });
    buffer.stop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return {
      retained,
      after: votes.filter(buffer.token),
      aborted: pending.map((signal) => signal.aborted),
      ready: buffer.ready(),
    };
  });
  expect(result).toEqual({
    retained: ['v2', 'v3', 'v4', 'v5', 'v6'],
    after: [],
    aborted: [true, true],
    ready: [],
  });
});

test('photo comments follow the submitted vote and typing never triggers shortcuts', async ({ page }) => {
  const state = await visit(page);
  state.prior = [{ tier: 1, text: 'Check <b>the edges</b>' }];
  await page.locator('#begin').click();
  const field = page.locator('#reviewComment');
  await expect(field).toBeEnabled();
  await page.locator('#earlierComments summary').click();
  await expect(page.locator('#lowerNotes')).toHaveText('Check <b>the edges</b>');
  await expect(page.locator('#workspace')).not.toContainText(/batch|tier|queue/i);
  await expect(page.locator('#lowerNotes b')).toHaveCount(0);
  await field.pressSequentially('Unsure why');
  await field.press('ArrowLeft');
  await field.press('ArrowRight');
  expect(state.votes).toHaveLength(0);
  await checkLayout(page);
  await page.locator('#yes').click();
  await expect(page.locator('#yes')).toBeEnabled();
  expect(state.votes[0]).toMatchObject({ answer: 'yes', comment: 'Unsure why', questionRevision: 3 });
  await expect(field).toHaveValue('');
  await expect(page.locator('#earlierComments')).toBeHidden();
  await expect(page.locator('#lowerNotes')).toBeEmpty();
  await field.pressSequentially('New');
  await field.press('Control+z');
  await page.locator('#pause').click();
  await expect(field).toHaveValue('');
  expect(state.events.filter((e) => e.action === 'undo')).toHaveLength(0);
});
test('admins browse by status, save notes and lose access without triggering a review', async ({ page }) => {
  const state = await visit(page, 'admin');
  await expect(page.locator('footer a')).toHaveAttribute(
    'href',
    '/projects/derm1m-review/?view=admin',
  );
  await expect(page.locator('#resolvedProgress')).toHaveAttribute('max', '1626');
  await page.locator('#queues button').filter({ hasText: 'Tier 2' }).click();
  const filter = page.locator('#photoFilter');
  const notes = page.locator('#photoComments');
  const input = page.locator('#adminComment');
  await expect(filter).toHaveValue('tier2');
  await expect(page.locator('#inspected')).toBeVisible();
  await expect(notes).toContainText('Check <em>the edges</em>');
  await expect(notes.locator('em')).toHaveCount(0);
  await input.fill('Flag for follow-up');
  await page.locator('#addAdminComment button').click();
  await expect(notes).toContainText('Flag for follow-up');
  await expect(input).toHaveValue('');
  expect(state.saved).toMatchObject({ batch: '00', slot: 5, sequence: 1, filter: 'tier2', admin: true });
  await checkLayout(page);
  await page.locator('#nextPhoto').click();
  await expect(page.locator('#photoNumber')).toHaveText('Photo 8');
  await expect(notes).toHaveText('No comments yet.');
  await page.locator('#priorPhoto').click();
  await expect(notes).toContainText('Flag for follow-up');
  await filter.selectOption('no');
  await expect(page.locator('#browseMessage')).toContainText('No photos match');
  await expect(page.locator('#inspected')).not.toHaveAttribute('src', /.+/);
  await filter.selectOption('comments');
  await expect(page.locator('#inspected')).toBeVisible();
  await page.evaluate(() => {
    window.fakeFirebase.admin = false;
    window.refreshRole();
  });
  await expect(page.locator('#review')).toBeEmpty();
  expect(
    state.events.some((e) => ['next', 'image', 'vote', 'undo', 'acknowledge', 'prefetch'].includes(e.action)),
  ).toBe(false);
});

test('the project browse link opens the viewer directly and closing drops its photo and comments', async ({
  page,
}) => {
  const state = await visit(page, 'admin', 'open', '#photos');
  await expect(page.locator('#inspected')).toBeVisible();
  await expect(page.locator('#photoFilter')).toHaveValue('all');
  expect(state.events.filter((e) => e.action === 'browse')).toHaveLength(1);
  await page.locator('#closeBrowser').click();
  await expect(page.locator('#photoBrowser')).toBeHidden();
  await expect(page.locator('#inspected')).not.toHaveAttribute('src', /.+/);
  await expect(page.locator('#photoComments')).toBeEmpty();
  await expect(page).toHaveURL(memberPath + '&mode=admin');
});

test('Manage photo reviews changes the contribution order immediately and keeps the filters', async ({ page }) => {
  const state = await visit(page, 'admin');
  const sort = page.getByRole('combobox', { name: 'Sort by' });
  const reports = () => state.events.filter(event => event.action === 'report');
  await expect(page.locator('#results article')).toHaveCount(1);
  await expect(sort).toHaveValue('newest');
  expect(reports().at(-1).sort).toBe('newest');
  await page.locator('#filters [name=uid]').fill('test-reviewer');
  await page.locator('#filterBatch').selectOption('00');
  await page.locator('#filters [name=outcome]').selectOption('sameTier');
  await page.locator('#filters [name=from]').fill('2026-12-01');
  await page.locator('#filters [name=to]').fill('2026-12-28');
  await sort.selectOption('oldest');
  await expect.poll(() => reports().at(-1).sort).toBe('oldest');
  const current = reports().at(-1);
  expect(current).toMatchObject({ uid:'test-reviewer', batch:'00', outcome:'sameTier',
    cursor:null, from:expect.any(Number), to:expect.any(Number) });
  await expect(page.locator('#results article')).toHaveCount(1);
  await checkLayout(page);
  await page.locator('#refresh').click();
  await expect.poll(() => reports().length).toBe(3);
  expect(reports().at(-1)).toEqual(current);
  await expect(page.locator('#results article')).toHaveCount(1);
  await sort.selectOption('newest');
  await expect.poll(() => reports().at(-1)).toEqual({ ...current, sort:'newest' });
  await expect(page.locator('#results article')).toHaveCount(1);
  await expect(page.locator('#adminMessage')).toBeEmpty();
});

for (const mode of ['admin', '']) {
  test('the review header returns to the correct ' + (mode || 'member') + ' project view', async ({ page }) => {
    const state = await visit(page, mode);
    if (mode === 'admin') await expect(page.locator('#results article')).toHaveCount(1);
    else {
      await page.locator('#begin').click();
      await expect(page.locator('#yes')).toBeEnabled();
    }
    const link = page.locator('header').getByRole('link', { name:'Derm1M Review', exact:true });
    const project = '/projects/derm1m-review/' + (mode === 'admin' ? '?view=admin' : '');
    await expect(link).toHaveAttribute('href', project);
    await expect(page.locator('footer a')).toHaveAttribute('href', project);
    expect((await link.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await checkLayout(page);
    await link.click();
    await expect(page).toHaveURL(project);
    expect(state.events.some(e => e.action === 'vote' || e.action === 'release')).toBe(false);
  });
}

test('review choices show separate key boxes and Down votes Unsure outside text fields', async ({page, isMobile}) => {
  const state = await visit(page);
  await page.locator('#begin').click();
  await expect(page.locator('#yes')).toBeEnabled();
  for (const [id, key, symbol, arrow] of [['no','N','←','ArrowLeft'],['yes','Y','→','ArrowRight'],['unsure','U','↓','ArrowDown']]) {
    const control = page.locator('#'+id);
    await expect(control).toHaveAttribute('aria-keyshortcuts', key+' '+arrow);
    await expect(control.locator('kbd')).toHaveText([key, symbol]);
    await expect(control.locator('.shortcut-keys')).toHaveText(key+' or '+symbol);
    if (!isMobile) await expect(control.locator('.shortcut-keys')).toBeVisible();
  }
  if (!isMobile) {
    for (const width of [1366,1251,1024,768]) {
      await page.setViewportSize({ width, height:900 });
      await checkLayout(page);
      expect(await page.locator('.choice').evaluateAll(buttons=>buttons.every(b=>b.scrollWidth<=b.clientWidth+1))).toBe(true);
    }
  }
  await page.locator('#help').click();
  await expect(page.locator('#answerHelp')).toContainText('U or ↓');
  await page.keyboard.press('ArrowDown');
  expect(state.votes.length).toBe(0);
  await page.locator('#close').click();
  await page.locator('#reviewComment').fill('A note');
  await page.keyboard.press('ArrowDown');
  expect(state.votes.length).toBe(0);
  await page.locator('#question').click();
  await page.keyboard.press('ArrowDown');
  await expect.poll(()=>state.votes.map(v=>v.answer)).toEqual(['unsure']);
});

test('current task guidance appears in review instructions and controls', async ({page}) => {
  await visit(page, '', 'open', '', true);
  await expect(page.locator('#introChoices')).toContainText('Exclude dermatopathology slides.');
  await page.locator('#begin').click();
  await expect(page.locator('#yes')).toBeEnabled();
  await page.locator('#help').click();
  await expect(page.locator('#lessonReminder')).toHaveText('Choose No for dermatopathology slides. Dermoscopy counts as Yes.');
  await checkLayout(page);
});

test('source captions follow the displayed photo and clear on pause or return to tier one',async({page})=>{
  const state=await visit(page);
  state.captions={0:'<strong>Example</strong> '+ 'An example of a long caption. '.repeat(40),2:''};
  const caption=page.locator('#photoCaption');
  await page.locator('#begin').click();
  await expect(caption).toBeVisible();
  await expect(caption).toContainText('<strong>Example</strong>');
  await expect(page.locator('#captionText strong')).toHaveCount(0);
  await checkLayout(page);
  await page.locator('#pause').click();
  await expect(caption).toBeHidden();
  await expect(page.locator('#captionText')).toBeEmpty();
  await page.locator('#resume').click();
  await expect(caption).toBeVisible();
  await page.locator('#yes').click();
  await expect(caption).toBeHidden();
  await expect(page.locator('#captionText')).toBeEmpty();
  await expect(page.locator('#no')).toBeEnabled();
  await page.locator('#no').click();
  await expect(caption).toContainText('No caption available.');
  await expect(caption).toBeVisible();
});

test('all-time reviews refresh independently of personal counts and hide during an older API rollout', async ({ page }) => {
  const state = await visit(page, 'admin');
  const total = page.locator('#reviewCount');
  await expect(total).toHaveText('2,485');
  await page.getByRole('button', { name: 'All-time reviews' }).click();
  await expect(page.locator('#reviewCountHelp')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#reviewCountHelp')).toContainText('undone or invalidated');
  await page.keyboard.press('Escape');
  await expect(page.locator('#reviewCountHelp')).toBeHidden();
  state.allTimeReviews = 1234567;
  await page.locator('#refresh').click();
  await expect(total).toHaveText('1,234,567');
  await expect(page.locator('#adminContributions strong').first()).toHaveText('10');
  await checkLayout(page);
  delete state.allTimeReviews;
  await page.locator('#refresh').click();
  await expect(page.locator('#allTimeReviews')).toBeHidden();
  await expect(total).toBeEmpty();
});

test('Review activity combines every release while pause and resume still target one batch',async({page})=>{
  const state=await visit(page,'admin');
  await expect(page.locator('#batchTitle')).toContainText('resolved');
  state.multiple = [{ id:'00',size:1626,status:'open' },{ id:'01',size:1614,status:'unreleased' },{ id:'02',size:1542,status:'unreleased' }];
  await page.locator('#refresh').click();
  const release=page.locator('#release');
  await expect(release).toBeEnabled();
  await expect(release).toBeInViewport();
  await expect(page.locator('#batch')).toHaveValue('01');
  await expect(page.locator('#releaseAlerts')).toContainText('Unfinished photos will stay in review');
  await release.click();
  await expect(page.locator('#releaseTitle')).toHaveText('Release batch 01?');
  await expect(page.locator('#releaseDetails')).toContainText('1,614 photos');
  await expect(page.locator('#releaseDetails')).toContainText('Unfinished photos');
  await page.locator('#confirmId').fill('00');
  await expect(page.locator('#confirm')).toBeDisabled();
  await page.locator('#cancel').click();
  expect(state.events.filter(e=>e.action==='release')).toEqual([]);
  await release.click();
  await page.locator('#confirmId').fill('01');
  await page.locator('#confirm').click();
  await expect(page.locator('#adminMessage')).toContainText('Batch 01 released');
  expect(state.events.filter(e=>e.action==='release')).toMatchObject([{batch:'01',confirm:'01',alongside:'00'}]);
  await expect(page.locator('#batch')).toHaveValue('02');
  await expect(page.locator('#currentBatch')).toHaveText('All released batches');
  await expect(page.locator('#batchTitle')).toHaveText('700 of 3,240 resolved');
  await expect(page.locator('#inventory')).toHaveText('2,540 left · 2 batches released · 4,782 total photos');
  await expect(page.locator('#queues strong')).toHaveText(['700', '2,456', '81', '3', '0']);
  await expect(page.locator('#resolvedProgress')).toHaveAttribute('max','3240');
  await expect(page.locator('#releaseAlerts')).toBeHidden();
  await expect(page.locator('#viewBatch')).toBeHidden();
  await page.locator('#coverage summary').click();
  await expect(page.locator('#viewBatch')).toHaveValue('01');
  await page.locator('#viewBatch').selectOption('00');
  await expect(page.locator('#viewBatch option:checked')).toHaveText('Batch 00 · open');
  await page.getByRole('button',{name:'Pause batch'}).click();
  await expect(page.locator('#viewBatch option:checked')).toHaveText('Batch 00 · paused');
  await expect(page.locator('#batchTitle')).toHaveText('700 of 3,240 resolved');
  await expect(page.locator('#reviewCount')).toHaveText('2,485');
  expect(state.events.some(e => e.focus)).toBe(false);
  expect(state.events.filter(e => e.action==='report').every(e=>!e.batch)).toBe(true);
  expect(state.multiple.map(b=>b.status)).toEqual(['paused','open','unreleased']);
  await checkLayout(page);
});

test('admin reviewers can change tiers, choose fresh or confirmation work and leave an empty queue',async({page})=>{
  const state=await visit(page);
  state.adminQueues=['tier1','fresh','confirmation','tier2','tier3'];
  await page.locator('#begin').click();
  const picker=page.getByLabel('Review queue');
  await expect(picker).toBeVisible();
  await expect(page.locator('#yes')).toBeEnabled();
  await expect(page.locator('#undo')).toBeInViewport({ratio:1});
  for(const queue of ['tier3','fresh','confirmation','tier2','']) {
    await picker.selectOption(queue);
    if(queue==='tier2') {
      await expect(page.locator('#finishedTitle')).toHaveText('No photos in this queue');
    } else {
      await expect(page.locator('#yes')).toBeEnabled();
      await expect(page.locator('#position')).toHaveText(queue==='tier3'?'Tier 3':'Tier 1');
    }
    await expect(picker).toHaveValue(queue);
    await expect(picker).toBeEnabled();
    expect(state.events.filter(e=>e.action==='next').at(-1).queue || '').toBe(queue);
    expect(state.votes).toHaveLength(0);
  }
  await checkLayout(page);
});

test('personal tier totals decrement across releases and refresh on tier change and undo', async ({page})=>{
  const state=await visit(page,'','open','#tier-counts');
  state.tiers=[2,2,1];
  state.remaining=[2,1,10032];
  state.switchBatch=true;
  const position=page.locator('#position');
  await page.locator('#begin').click();
  await expect(position).toHaveText('Tier 2 · 2 left');
  await expect(position).toHaveAttribute('title',/including this one/);
  await page.locator('#yes').click();
  await expect(position).toHaveText('Tier 2 · 1 left');
  expect(state.events.filter(e=>e.action==='tierRemaining')).toHaveLength(1);
  await page.locator('#yes').click();
  await expect(position).toHaveText('Tier 1 · 10,032 left');
  await expect(page.locator('#workspace')).not.toContainText(/batch/i);
  await checkLayout(page);
  await page.locator('#undo').click();
  await expect(position).toHaveText('Tier 2 · 1 left');
  await page.locator('#undo').click();
  await expect(position).toHaveText('Tier 2 · 2 left');
  await page.locator('#pause').click();
  await page.locator('#resume').click();
  await expect(position).toHaveText('Tier 2 · 2 left');
  await expect(page.locator('#photo')).toBeVisible();
});

test('personal tier totals never delay a photo or overwrite a different tier with a late count', async ({page})=>{
  const state=await visit(page,'','open','#tier-counts');
  state.tiers=[3,2,1];
  state.remaining=[10,4,0];
  let release;
  state.countGate=new Promise(resolve=>{release=resolve;});
  const position=page.locator('#position');
  await page.locator('#begin').click();
  await expect(position).toHaveText('Tier 3');
  await expect(page.locator('#yes')).toBeEnabled();
  await page.locator('#yes').click();
  await expect(position).toHaveText('Tier 2 · 4 left');
  release();
  await page.locator('#yes').click();
  await expect(position).toHaveText('Tier 1');
  await expect(page.locator('#photo')).toBeVisible();
  await expect(page.locator('#yes')).toBeEnabled();
});

test('multi-tier review shows the assigned tier while advancing, undoing and resuming',async({page,isMobile})=>{
  const state=await visit(page);
  state.tiers=[3,2,1];
  await page.locator('#begin').click();
  await expect(page.locator('#queueControl')).toBeHidden();
  const position=page.locator('#position');
  for (const tier of [3,2,1]) {
    await expect(position).toHaveText('Tier '+tier);
    await expect(page.locator('#workspace')).not.toContainText(/batch/i);
    await page.locator('#yes').click();
  }
  await expect(page.locator('#finishedTitle')).toHaveText('All caught up');
  await page.locator('#undoFinal').click();
  await expect(position).toHaveText('Tier 1');
  await page.reload();
  await expect(position).toHaveText('Tier 1');
  for (const tier of [2,3]) {
    await expect(page.locator('#undo')).toBeEnabled();
    if (isMobile || tier===2) await page.locator('#undo').click();
    else await page.keyboard.press('Meta+z');
    await expect(position).toHaveText('Tier '+tier);
  }
  await expect(page.locator('#undo')).toBeDisabled();
  await expect(page.locator('#reviewed')).toHaveText('0 reviewed');
  expect(state.votes).toHaveLength(0);
  await checkLayout(page);
});

test('a reviewer switches releases silently and undo is sent to the last voted photo',async({page})=>{
  const state=await visit(page);
  state.switchBatch=true;
  await page.locator('#begin').click();
  await page.locator('#yes').click();
  await expect.poll(()=>state.events.filter(e=>e.action==='image').map(e=>e.batch)).toEqual(['00','01']);
  await expect(page.locator('#workspace')).not.toContainText(/batch|tier|queue/i);
  await expect(page.locator('#yes')).toBeEnabled();
  await page.keyboard.press('Control+z');
  await expect.poll(()=>state.events.filter(e=>e.action==='undo').map(e=>e.batch)).toEqual(['00']);
  await expect.poll(()=>state.events.filter(e=>e.action==='image').map(e=>e.batch)).toEqual(['00','01','00']);
  expect(state.events.filter(e=>e.action==='next').every(e=>e.acrossBatches)).toBe(true);
  await checkLayout(page);
});

test('project-wide status browsing crosses batch boundaries and scopes photo comments to their real batch', async ({page})=>{
  const state = await visit(page, 'admin');
  await expect(page.locator('#batchTitle')).toContainText('resolved');
  state.multiple = [{ id:'00',size:1626,status:'paused' },{ id:'01',size:1614,status:'open' },{ id:'02',size:1542,status:'unreleased' }];
  await page.locator('#refresh').click();
  await expect(page.locator('#batchTitle')).toHaveText('700 of 3,240 resolved');
  await page.locator('#queues button').filter({hasText:'Tier 2'}).click();
  await expect(page.locator('#photoNumber')).toHaveText('Batch 00 · Photo 6');
  await expect(page.locator('#photoBatch option:checked')).toHaveText('All released batches');
  await expect(page.locator('#photoBatch option')).toHaveCount(3);
  await page.locator('#nextPhoto').click();
  await expect(page.locator('#photoNumber')).toHaveText('Batch 01 · Photo 6');
  expect(state.events.filter(e => e.action==='browse').at(-1)).toMatchObject({
    after:{batch:'00',slot:5}, allReleased:true, filter:'tier2'
  });
  await page.locator('#adminComment').fill('Second only');
  await page.locator('#addAdminComment button').click();
  await expect(page.locator('#photoComments')).toContainText('Second only');
  expect(state.saved).toMatchObject({batch:'01',slot:5,sequence:1,filter:'tier2'});
  await page.locator('#priorPhoto').click();
  await expect(page.locator('#photoNumber')).toHaveText('Batch 00 · Photo 6');
  await expect(page.locator('#photoComments')).not.toContainText('Second only');
  await page.locator('#photoBatch').selectOption('01');
  await expect(page.locator('#photoNumber')).toHaveText('Photo 6');
  await expect(page.locator('#photoComments')).toContainText('Second only');
  await expect(page.locator('#resolvedProgress')).toHaveAttribute('max','3240');
  expect(state.events.some(e=>['vote','next','release','acknowledge'].includes(e.action))).toBe(false);
  await checkLayout(page);
});

test('batch announcement shows the message and audience before an explicit send, with no mail on release or cancel',async({page})=>{
  const state=await visit(page,'admin','unreleased');
  const open=page.locator('#batchMailOpen');
  await expect(page.locator('#batchTitle')).toHaveText('No batch released');
  await expect(open).toBeHidden();
  state.multiple=[{id:'00',size:1626,status:'open'},{id:'01',size:1614,status:'unreleased'},{id:'02',size:1542,status:'unreleased'}];
  await page.locator('#refresh').click();
  await expect(page.locator('#batch')).toHaveValue('01');
  await page.locator('#release').click();
  await page.locator('#confirmId').fill('01');
  await page.locator('#confirm').click();
  await expect(page.locator('#adminMessage')).toContainText('Batch 01 released');
  await expect(page.locator('#batch')).toHaveValue('02');
  expect(state.events.filter(event=>event.action.endsWith('BatchEmail'))).toHaveLength(0);
  const dialog=page.locator('#batchMail');
  const sent=()=>state.events.filter(event=>event.action==='sendBatchEmail');
  await open.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Released batch')).toHaveValue('01');
  await expect(dialog.locator('option')).toHaveCount(2);
  await expect(dialog).toContainText('New photos for Derm1M Review');
  await expect(dialog).toContainText('1,614 new photos');
  await expect(dialog).toContainText('65 people');
  await expect(dialog).toContainText('Approved members, project admins and application reviewers');
  await expect(dialog).toContainText('Up to 34');
  await expect(dialog.getByRole('link')).toHaveAttribute('href','https://dermlab.ai/projects/derm1m-review/');
  await expect(dialog.locator('iframe,script,img')).toHaveCount(0);
  expect(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await checkLayout(page);
  await dialog.getByLabel('Released batch').selectOption('00');
  await expect(dialog).toContainText('1,626 new photos');
  await dialog.getByRole('button',{name:'Cancel'}).click();
  await expect(dialog).toBeHidden();
  expect(sent()).toHaveLength(0);
  await open.click();
  await expect(dialog).toContainText('1,614 new photos');
  await dialog.getByRole('button',{name:'Send to 65 people'}).click();
  await expect(dialog).toContainText('Announcement queued');
  await expect(dialog).toContainText('52 waiting');
  expect(sent()).toHaveLength(1);
  expect(sent()[0].batch).toBe('01');
  await expect(page.locator('#batchMailSend')).toBeHidden();
  await dialog.getByRole('button',{name:'Done'}).click();
  await expect(open).toContainText('Batch email status');
  await open.click();
  await expect(dialog).toContainText('Announcement queued');
  await expect(page.locator('#batchMailSend')).toBeHidden();
  expect(sent()).toHaveLength(1);
});

test('batch announcement checks an interrupted send, never silently sends twice and excludes paused work',async({page})=>{
  const state=await visit(page,'admin','paused');
  const open=page.locator('#batchMailOpen');
  await expect(page.locator('#batchTitle')).toContainText('resolved');
  await expect(open).toBeHidden();
  await page.locator('#coverage summary').click();
  await page.getByRole('button',{name:'Resume batch'}).click();
  await open.click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#batchMail')).toBeHidden();
  expect(state.events.filter(e=>e.action==='sendBatchEmail')).toHaveLength(0);
  state.lostReply=true;
  await open.click();
  await page.locator('#batchMailSend').click();
  await expect(page.locator('#batchMailStatus')).toContainText('couldn’t confirm');
  await expect(page.locator('#batchMailSend')).toBeHidden();
  await page.locator('#batchMailRetry').click();
  await expect(page.locator('#batchMailTitle')).toHaveText('Announcement queued');
  expect(state.events.filter(e=>e.action==='sendBatchEmail')).toHaveLength(1);
});

test('message badge stays available through tutorial, review, pause and controls without changing the photo', async ({page}) => {
  const state=await visit(page);
  await expect(page.locator('#begin')).toBeVisible();
  await page.route('**/messages', route => {
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'};
    if (route.request().method()==='OPTIONS')return route.fulfill({status:204,headers});
    return route.fulfill({headers,json:{threads:[],next:null}});
  });
  await page.evaluate(()=>{
    window.fakeFirebase.signal={unread:107,version:1};
    window.refreshMessages();
  });
  const check = async selector => {
    const button = page.locator(selector+' #open-messages');
    await expect(button).toHaveAccessibleName('Messages, 107 unread');
    await expect(button.locator('#inbox-count')).toHaveText('99+');
    await expect(button).toBeInViewport();
    await checkLayout(page);
    await button.click();
    await expect(page.locator('#dm-list')).toContainText('No conversations');
    await page.keyboard.press('y');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    await expect(page.locator('#messages')).toBeHidden();
  };
  await check('#onboard');
  await page.locator('#begin').click();
  await expect(page.locator('#yes')).toBeEnabled();
  await page.locator('#reviewComment').fill('Keep this draft');
  const src=await page.locator('#photo').getAttribute('src');
  await check('header');
  await expect(page.locator('#photo')).toHaveAttribute('src',src);
  await expect(page.locator('#reviewComment')).toHaveValue('Keep this draft');
  await page.locator('#help').click();
  await check('#guide');
  await page.locator('#close').click();
  await page.locator('#pause').click();
  await check('#paused');
  await page.locator('#resume').click();
  await expect(page.locator('header #inbox-count')).toBeVisible();
  expect(state.votes).toEqual([]);
});

test('message badge is live on the admin and photo management page',async({page})=>{
  await visit(page,'admin');
  await expect(page.locator('#admin')).toBeVisible();
  await page.evaluate(()=>{
    window.fakeFirebase.signal={unread:8,version:1};
    window.refreshMessages();
  });
  await expect(page.locator('header #inbox-count')).toBeInViewport();
  await expect(page.locator('header #inbox-count')).toHaveText('8');
  await checkLayout(page);
});

function sampleFlow(){
  const route=(count,final,first,...extra)=>({count,final,stages:[{tier:1,via:'initial',answers:first.split(' ').filter(Boolean)},
    ...extra.map(([via,answer],i)=>({tier:i+2,via,answers:answer?[answer]:[]}))]});
  const routes=[
    route(620,'yes','yes yes'),
    route(110,'no','no no'),
    route(90,null,''),
    route(50,null,'yes'),
    route(40,'yes','yes yes',['sample','yes']),
    route(20,'yes','yes no yes yes'),
    route(18,null,'unsure unsure',['escalation']),
    route(15,'no','unsure unsure',['escalation','no']),
    route(12,'yes','yes yes',['sample','no'],['escalation','yes']),
    route(8,null,'yes no yes'),
    route(6,null,'yes no'),
    route(5,'yes','yes yes',['sample','yes'],['sample','yes']),
    route(3,null,'no no',['sample','unsure'],['escalation']),
    route(2,null,'unsure unsure',['escalation','unsure'],['escalation','unsure'],['escalation']),
    route(1,'exclude','yes yes',['sample','unsure'],['escalation','unsure'],['escalation','exclude']),
  ];
  return {total:1000,asOf:Date.now(),batches:2,routes};
}

test('directly-follows graph counts immediate transitions, partitions outcomes and supports vote detail',async({page})=>{
  const state=await visit(page,'admin');
  state.flow=sampleFlow();
  const trigger=page.locator('#viewProcess');
  const dialog=page.locator('#processMap');
  await expect(trigger).toBeVisible();
  expect(state.events.some(e=>e.action==='processMap')).toBe(false);
  await trigger.click();
  await expect(dialog).toBeVisible();
  await expect(page.locator('#flowTotal')).toHaveText('823 of 1,000 complete · 82.3%');
  const activity=key=>page.locator('#flowGraph [data-key="'+key+'"]');
  await expect(activity('t1')).toHaveAccessibleName('Tier 1, 1,000 · 100%');
  await expect(activity('t1/t2/sample')).toHaveAccessibleName('Sampled to Tier 2, 61 · 6.1%');
  await expect(activity('t1/t2/escalation')).toHaveAccessibleName('Escalated to Tier 2, 35 · 3.5%');
  await expect(activity('t1/t3/escalation')).toHaveCount(0);
  await expect(activity('t4')).toHaveAccessibleName('Admin, 3 · 0.3%');
  await expect(activity('t1-complete')).toHaveAccessibleName('Complete, 750 · 75%');
  expect(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1)).toBe(true);
  await activity('t1/t2/sample').click();
  await expect(page.locator('#flowDetail')).toContainText('61 photos');
  await page.locator('#flowFilters').getByRole('button',{name:'Tier 1'}).click();
  await expect(activity('v0')).toHaveAccessibleName('Vote 1, 910 · 91%');
  await expect(activity('v3')).toHaveAccessibleName('Vote 4, 20 · 2%');
  await expect(activity('v1-via')).toHaveCount(0);
  expect(await page.locator('#flowGraph [data-key]').evaluateAll(nodes=>{
    const box=nodes.map(n=>n.querySelector('rect').getBoundingClientRect());
    return box.every((a,i)=>box.slice(i+1).every(b=>a.right<=b.left || b.right<=a.left || a.bottom<=b.top || b.bottom<=a.top));
  })).toBe(true);
  await activity('v1').press('Enter');
  await expect(page.locator('#flowDetail')).toContainText('Answers for this vote');
  await expect(page.locator('#flowDetail')).toContainText('Next step from here');
  state.flowFailure=true;
  await page.locator('#flowRefresh').click();
  await expect(page.locator('#flowStatus')).toContainText('Couldn’t load');
  state.flow={total:0,asOf:Date.now(),batches:0,routes:[]};
  await page.locator('#flowRefresh').click();
  await expect(page.locator('#flowStatus')).toContainText('after the first batch is released');
  await page.locator('#flowClose').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#flowGraph')).toBeEmpty();
  expect(state.votes).toEqual([]);
});

test('the process map is absent from ordinary photo review',async({page})=>{
  const state=await visit(page);
  await page.locator('#begin').click();
  await expect(page.locator('#yes')).toBeEnabled();
  await expect(page.locator('#viewProcess')).toBeHidden();
  expect(state.events.some(e=>e.action==='processMap')).toBe(false);
});

test('three photos beta is desktop only, cycles independently and reopens locked answers', async ({page}, testInfo) => {
  const state = await visit(page);
  await expect(page.locator('#onboard')).toBeVisible();
  state.beta = true;
  state.adminQueues = ['tier1','tier2','tier3'];
  await page.locator('#begin').click();
  await expect(page.locator('#yes')).toBeEnabled();
  if (testInfo.project.name !== 'desktop') {
    await expect(page.locator('#viewBar')).toBeHidden();
    await page.keyboard.press('1');
    expect(state.events.some(e=>e.action==='openRow')).toBe(false);
    return;
  }
  const cards = page.locator('.review-card');
  const answers = cards.locator('strong');
  const submit = page.locator('#rowSubmit');
  await page.locator('#threeView').click();
  await expect(submit).toBeEnabled();
  await expect(answers).toHaveText(['Yes','Yes','Yes']);
  const bounds = await cards.evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().top));
  expect(new Set(bounds).size).toBe(1);
  await checkLayout(page);
  await page.keyboard.press('1');
  await page.keyboard.press('1');
  await page.keyboard.press('1');
  await page.keyboard.press('2');
  await page.keyboard.press('3');
  await page.keyboard.press('3');
  for (const key of ['y','n','u','ArrowLeft','ArrowDown','ArrowUp']) await page.keyboard.press(key);
  await expect(answers).toHaveText(['Yes','No','Unsure']);
  await cards.nth(1).locator('textarea').fill('Example ');
  await page.keyboard.press('1');
  await page.keyboard.press('ArrowRight');
  expect(state.submission).toBeUndefined();
  await page.locator('#reviewed').click();
  await page.keyboard.press('ArrowRight');
  await expect(answers).toHaveText(['Yes','Yes','Yes']);
  await expect(page.locator('#rowUndo')).toBeEnabled();
  expect(state.submission.map(c=>c.answer)).toEqual(['yes','no','unsure']);
  expect(state.submission[1].comment).toBe('Example 1');
  await page.keyboard.press('Control+z');
  await expect(answers).toHaveText(['Yes','No','Unsure']);
  await expect(cards.nth(1).locator('.watermark')).toBeVisible();
  await expect(cards.nth(1).locator('button')).toBeDisabled();
  await expect(cards.nth(1).locator('textarea')).toBeDisabled();
  await page.keyboard.press('2');
  await page.keyboard.press('3');
  await expect(answers).toHaveText(['Yes','No','Yes']);
  await page.keyboard.press('ArrowRight');
  await expect.poll(()=>state.changed).toEqual([{column:3,answer:'yes',comment:''}]);
  await expect(submit).toBeEnabled();
  await page.locator('#compareViews').click();
  await expect(page.locator('#scoreList strong')).toHaveText(['90.0%','80.0%']);
  await page.keyboard.press('ArrowRight');
  await page.locator('#closeScores').click();
  await page.locator('#singleView').click();
  await expect(page.locator('#yes')).toBeEnabled();
  await expect(cards).toHaveCount(0);
  await page.locator('#threeView').click();
  await expect(submit).toBeEnabled();
  await page.setViewportSize({width:800,height:900});
  await expect(page.locator('#viewBar')).toBeHidden();
  await expect(page.locator('#paused')).toBeVisible();
  await expect(cards).toHaveCount(0);
  await page.locator('#resume').click();
  await expect(page.locator('#yes')).toBeEnabled();
  expect(state.events.filter(e=>e.action==='voteRow')).toHaveLength(1);
  expect(state.votes).toEqual([]);
});
