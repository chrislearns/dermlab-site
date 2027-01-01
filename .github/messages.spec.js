const { firebasePage } = require('./firebase-page');
const { test, expect, checkLayout } = require('./browser');
test.beforeEach(firebasePage);

const profile = {
  country: 'US',
  state: 'MD',
  phone: '+12025550123',
  firstName: 'Alex',
  lastName: 'Lee',
  institution: 'Sample Hospital',
  agreement: { version: 2, acceptedAt: 'server-time' },
  qualification: { type: 'attending', email: 'alex@clinic.edu', specialty: 'Dermatology' },
};
async function open(page) {
  const sentAt = Date.now() - 360000;
  const target = {
    id: 'pair',
    project: 'derm',
    projectName: 'Derm1M Review',
    peer: 'sam',
    firstName: 'Sam',
    lastName: 'L',
  };
  const member = { id: 'sam', firstName: 'Sam', lastName: 'Lawrence', admin: true };
  const rows = [
    {
      id: '1',
      seq: 1,
      text: 'Hi Alex! How is the image review going?',
      mine: false,
      sentAt,
      readAt: sentAt + 30000,
    },
    {
      id: '2',
      seq: 2,
      text: 'Going well! I just finished my first 50 photos.',
      mine: true,
      sentAt: sentAt + 60000,
      readAt: sentAt + 65000,
    },
    {
      id: '3',
      seq: 3,
      text: 'Great work. Can you join the project meeting on Thursday?',
      mine: false,
      sentAt: sentAt + 120000,
      readAt: null,
    },
  ];
  const state = { rows, reads: [], sends: [], blocked: false, version: 1 };
  const unread = () => rows.filter((m) => !m.mine && !m.readAt).length;
  state.refresh = () =>
    page.evaluate(
      (signal) => {
        window.fakeFirebase.signal = signal;
        window.refreshMessages();
      },
      { unread: unread(), version: ++state.version },
    );
  await page.route('https://dermlab-review-11533392174.us-central1.run.app/messages', async (route) => {
    const request = route.request();
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization,content-type',
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    expect(request.method()).toBe('POST');
    expect(request.headers().authorization).toBe('Bearer synthetic-test-only');
    const data = request.postDataJSON();
    const ok = (json) => route.fulfill({ headers, json });
    switch (data.action) {
      case 'online':
        state.presence=data.targets;
        return ok({online:data.targets.map(t=>t.peer==='sam' && state.online===true && !state.blocked)});
      case 'stopFeedback':
        state.stopped=data;
        rows.find(r=>r.id===data.entry).feedback.stopped=true;
        return ok({stopped:true});
      case 'inbox':
        return ok({
          canAnnounce: state.canAnnounce || state.admin,
          canPreviewReceipts: state.operator,
          canCreateGroup: state.canCreateGroup,
          threads: state.chat ? [state.chat] : state.notice ? [state.notice] : state.empty
            ? []
            : [
                {
                  ...target,
                  mine: rows.at(-1).mine,
                  receiptEntry: state.operator && rows.at(-1).mine ? rows.at(-1).id : undefined,
                  receipt: state.operator && rows.at(-1).mine ? {readAt:rows.at(-1).readAt} : undefined,
                  preview: rows.at(-1).text,
                  at: rows.at(-1).sentAt,
                  unread: unread(),
                },
              ],
          next: null,
        });
      case 'groupContacts':
        return ok({limit:240,people:[
          {id:'ana',firstName:'Ana',lastName:'Ríos',role:'resident'},
          {id:'bea',firstName:'Bea',lastName:'Chang',role:'resident'},
          {id:'cole',firstName:'Cole',lastName:'Raí',role:'attending'},
        ]});
      case 'createGroup': {
        state.creations.push(data);
        const entry = {id:'start',seq:1,mine:true,text:data.text,sentAt:Date.now(),readCount:0};
        state.chat = {id:'group',project:'derm',projectName:'Derm1M Review',group:true,
          size:3,firstName:data.title,lastName:'',preview:data.text,at:Date.now(),unread:0,mine:true};
        state.groupEntries = [entry];
        if (state.creations.length === 1) return route.abort('failed');
        return ok({id:'group',entry});
      }
      case 'groupThread':
        expect(data).not.toHaveProperty('peer');
        expect(data.id).toBe('group');
        return ok({...state.chat,allowed:true,canHeart:true,exists:true,entries:state.groupEntries,before:null,canSeeReceipts:state.admin,
          canSeeMessagePeople:state.operator,
          participants:[{name:'Alex Lee',me:true},{name:'Ana Ríos'},{name:'Cole Raí'}]});
      case 'sendGroup': {
        expect(data).not.toHaveProperty('peer');
        const entry = {id:'reply',seq:3,mine:true,text:data.text,sentAt:Date.now(),readCount:0};
        state.groupEntries.push(entry);
        state.reply = data;
        return ok({entry});
      }
      case 'readGroup':
        state.groupRead = data;
        for (const entry of state.groupEntries) if (data.ids.includes(entry.id)) entry.seen = true;
        return ok({read:data.ids.length});
      case 'messagePeople':
      case 'groupMessagePeople':
        (state.lookups ??= []).push(data);
        if (state.peopleGate) await state.peopleGate;
        return ok(state.people || {people:['Sam Lawrence']});
      case 'heart':
      case 'heartGroup': {
        (state.hearts ??= []).push(data);
        const entry = (data.action === 'heart' ? rows : state.groupEntries).find(row => row.id === data.entry);
        if (state.heartGate) await state.heartGate;
        if (state.heartFail) return route.abort('failed');
        const {count=0,mine=false,version=0} = entry.hearts || {};
        if (data.active !== mine) entry.hearts = {mine:data.active,count:count+(data.active?1:-1),version:version+1};
        return ok({hearts:entry.hearts});
      }
      case 'leaveGroup':
        state.departure = data;
        delete state.chat;
        return ok({left:true});
      case 'previewAnnouncement':
        state.preview = data;
        return ok({total:18,confirm:'verified'});
      case 'sendAnnouncement':
        state.sentNotice = data;
        return ok({id:'announcement',total:18});
      case 'announcement':
        return ok({...state.notice,allowed:false,exists:false,receipts:state.receipts,entries:[
          {id:state.notice.id,seq:1,mine:!!state.notice.mine,sentAt:Date.now(),text:state.notice.text || 'Update <img src=x> for reviewers'},
        ]});
      case 'announcementReaders':
        expect(data.id).toBe(state.notice.id);
        expect(data.project).toBe(state.notice.project);
        state.readerCalls.push(data.after||'first');
        if (state.readerGate) await state.readerGate;
        return ok({ ...state.receipts, readers:data.after ? state.later : state.readers,
          next:!data.after && state.later ? 'older' : null });
      case 'readAnnouncement':
        state.readNotice = data;
        state.notice.unread = 0;
        return ok({read:1});
      case 'projects':
        return ok({ projects: [{ id: 'derm', name: target.projectName }], next: null });
      case 'contacts':
        if(data.query)return ok({people:/^(sam|lawr)/i.test(data.query)?[member]:[],next:null});
        return ok({
          people: data.after ? [member] : [{ id: 'riley', firstName: 'Riley', lastName: 'Kim' }],
          next: data.after ? null : 'riley',
        });
    }
    expect(data.project).toBe('derm');
    expect(data.peer).toBe('sam');
    switch (data.action) {
      case 'thread':
        return ok({
          ...target,
          fullName:true,lastName:'Lawrence',
          allowed: !state.blocked,
          canHeart: !state.blocked,
          canNudge:state.admin===true,
          canSeeReceipts:state.admin===true,
          canSeeMessagePeople:state.operator && !state.blocked,
          blocked: state.blocked,
          exists: !!rows.length,
          unread: unread(),
          entries: data.before ? rows.slice(0, -40) : rows.slice(-40),
          before: rows.length > 40 && !data.before ? rows.at(-40).seq : null,
        });
      case 'nudge':
        expect(state.admin).toBe(true);
        state.nudges ??= [];
        state.nudges.push(data);
        rows.find(m=>m.id===data.entry).nudged=true;
        return ok({queued:true});
      case 'read':
        for (const id of data.ids) {
          const row = rows.find((m) => m.id === id);
          expect(row.mine).toBeFalsy();
          row.readAt = Date.now();
          state.reads.push(id);
        }
        return ok({ read: data.ids.length });
      case 'send': {
        state.sends.push(data);
        let entry = rows.find((m) => m.id === data.requestId);
        if (!entry) {
          entry = {
            id: data.requestId,
            text: data.text,
            mine: true,
            seq: rows.length + 1,
            sentAt: Date.now(),
            readAt: null,
          };
          rows.push(entry);
        }
        if (state.disconnect) {
          state.disconnect = false;
          return route.abort('failed');
        }
        if (state.hold) await new Promise((resolve) => (state.finish = resolve));
        state.empty = false;
        return ok({ entry });
      }
      case 'block':
        state.blocked = data.blocked;
        return ok({ blocked: state.blocked });
      default:
        throw Error('Unexpected message action');
    }
  });
  await page.goto('/account/');
  await expect(page.locator('#open-messages')).toBeHidden();
  await page.evaluate(
    (profile) => Object.assign(window.fakeFirebase, { profile, signal: { unread: 1, version: 1 } }),
    profile,
  );
  await page.locator('#sign-in').click();
  await expect(page.locator('#open-messages')).toHaveAccessibleName('Messages, 1 unread');
  await checkLayout(page);
  return state;
}

test('direct messages show only Sent for members, preserve a draft during updates and clear on sign-out', async ({
  page,
  isMobile,
}) => {
  const state = await open(page);
  const dialog = page.locator('#messages');
  await page.locator('#open-messages').click();
  const sam = dialog.getByRole('button', { name: /Sam L/ });
  await expect(sam).toBeVisible();
  await page.waitForTimeout(400);
  expect(state.reads).toEqual([]);
  await sam.click();
  await expect.poll(() => state.reads).toEqual(['3']);
  await state.refresh();
  await expect(page.locator('#inbox-count')).toBeHidden();
  const field = page.locator('#dm-text');
  await field.fill('Yes, I’ll be there!');
  state.hold = true;
  await page.locator('#dm-send').click();
  await expect(page.locator('#dm-status')).toHaveText('Sending…');
  await expect(page.locator('#dm-send')).toBeDisabled();
  await expect.poll(() => !!state.finish).toBe(true);
  state.finish();
  const stamps = page.locator('#dm-entries .dm-mine .dm-stamp');
  await expect(stamps.last()).toContainText('Sent');
  await expect(stamps).toHaveCount(2);
  await expect(field).toHaveValue('');
  await field.fill('A private draft');
  state.rows.at(-1).readAt = Date.now();
  await state.refresh();
  await expect(stamps.last()).toContainText('Sent');
  await expect(page.locator('#dm-entries .dm-read')).toHaveCount(0);
  await expect(page.locator('#dm-hint')).toHaveText('Leave out patient information.');
  await expect(field).toHaveValue('A private draft');
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
  await page.locator('#dm-block').click();
  await expect(field).toBeHidden();
  await expect(page.locator('#dm-status')).toContainText('blocked');
  await page.locator('#dm-block').click();
  await expect(field).toBeVisible();
  if (isMobile) {
    await page.locator('#dm-back').click();
    await expect(sam).toBeVisible();
  }
  await page.locator('#dm-close').click();
  await expect(page.locator('#dm-entries')).toBeEmpty();
  await page.locator('#sign-out').click();
  await expect(page.locator('#open-messages')).toBeHidden();
  await expect(page.locator('#dm-list')).toBeEmpty();
  expect(await page.evaluate(() => !!window.refreshMessages)).toBe(false);
});

test('message hearts respond immediately, survive refresh, preserve drafts and roll back on failure',async({page})=>{
  const state = await open(page);
  state.rows[1].hearts = {count:1,mine:false,version:1};
  await page.locator('#open-messages').click();
  await page.locator('#dm-list .dm-row').click();
  const buttons = page.locator('#dm-entries .dm-heart');
  await expect(buttons).toHaveCount(3);
  await expect(buttons.nth(1)).toHaveAccessibleName('Heart reaction, 1 heart');
  await expect(buttons.nth(1)).toHaveAttribute('aria-pressed','false');
  await page.locator('#dm-text').fill('My draft');
  await expect.poll(()=>state.reads).toEqual(['3']);
  let resume;
  state.heartGate = new Promise(resolve=>{resume=resolve;});
  const first = buttons.first();
  await first.click();
  await expect(first).toHaveAttribute('aria-pressed','true');
  await expect(first).toHaveText('1');
  await expect.poll(()=>state.hearts).toEqual([{action:'heart',project:'derm',peer:'sam',entry:'1',active:true}]);
  state.rows[1].hearts = {count:0,mine:false,version:2};
  await state.refresh();
  await expect(buttons.nth(1)).toHaveText('');
  await expect(first).toHaveAttribute('aria-pressed','true');
  await first.press('Space');
  await expect(first).toHaveAttribute('aria-pressed','false');
  resume();
  await expect.poll(()=>state.rows[0].hearts?.version).toBe(2);
  await expect(first).toHaveText('');
  expect(state.hearts[1].active).toBe(false);
  state.heartFail = true;
  await buttons.last().click();
  await expect(page.locator('.dm-heart-error')).toContainText('Try again');
  await expect(buttons.last()).toHaveAttribute('aria-pressed','false');
  state.heartFail = false;
  await buttons.last().click();
  await expect.poll(()=>state.rows[2].hearts?.mine).toBe(true);
  await expect(page.locator('.dm-heart-error')).toHaveCount(0);
  await expect(page.locator('#dm-text')).toHaveValue('My draft');
  expect(state.sends).toHaveLength(0);
  await checkLayout(page);
  expect(await page.locator('#dm-history').evaluate(d=>d.scrollWidth<=d.clientWidth)).toBe(true);
  await page.locator('#dm-block').click();
  await expect(buttons).toHaveCount(0);
  await page.locator('#dm-block').click();
  await expect(buttons.last()).toHaveAttribute('aria-pressed','true');
});

test('chat search finds a full surname beyond page one without manually loading more',async({page})=>{
  await open(page);
  await page.locator('#open-messages').click();
  await page.locator('#dm-new').click();
  const rows=page.locator('#dm-list strong');
  await expect(rows).toHaveText(['Riley Kim']);
  await page.locator('#dm-search').fill('Lawrence');
  await expect(rows).toHaveText(['Sam Lawrence']);
  await expect(page.locator('#dm-list .dm-face')).toHaveText('SL');
  await page.locator('#dm-search').fill('unmatched');
  await expect(page.locator('#dm-list')).toHaveText('No matching members.');
  await page.locator('#dm-search').clear();
  await expect(rows).toHaveText(['Riley Kim']);
  await page.getByRole('button',{name:'More members'}).click();
  await expect(rows).toHaveText(['Riley Kim','Sam Lawrence']);
  await rows.last().click();
  await expect(page.locator('#dm-name')).toHaveText('Sam Lawrence');
});

test('direct messaging starts from project contacts and retries lost acknowledgments once with the original key', async ({
  page,
}) => {
  const state = await open(page);
  state.empty = true;
  state.rows.length = 0;
  state.disconnect = true;
  await page.locator('#open-messages').click();
  await page.locator('#dm-new').click();
  await page.getByRole('button', { name: 'More members' }).click();
  await expect(page.locator('#dm-list strong')).toHaveText(['Riley Kim','Sam Lawrence']);
  await page.locator('#dm-search').fill('sam');
  await page.getByRole('button', { name: /Sam L/ }).click();
  const text = page.locator('#dm-text');
  await expect(page.locator('#dm-send')).toBeDisabled();
  const body = '<img src=x onerror=alert(1)>\nSecond line';
  await text.fill(body);
  await text.press('Enter');
  await expect(page.locator('#dm-status')).toContainText('Couldn’t confirm');
  await page.locator('#dm-status').getByRole('button', { name: 'Retry' }).click();
  await expect(page.locator('#dm-entries .dm-bubble')).toHaveText(body);
  await expect(page.locator('#dm-entries img')).toHaveCount(0);
  expect(state.sends).toHaveLength(2);
  expect(state.sends[0].requestId).toMatch(/^[a-f0-9-]{36}$/);
  expect(state.sends[0]).toEqual(state.sends[1]);
  expect(state.rows).toHaveLength(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('#messages')).toBeHidden();
});

test('direct message receipts require a focused visible conversation and only cover in-view messages', async ({
  page,
}) => {
  const state = await open(page);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false });
  });
  for (let i = 4; i <= 45; i++)
    state.rows.push({
      id: String(i),
      seq: i,
      mine: false,
      text: 'Another incoming message ' + i,
      sentAt: Date.now(),
      readAt: null,
    });
  await page.locator('#open-messages').click();
  await page.locator('#dm-list .dm-row').click();
  await expect(page.locator('#dm-earlier')).toBeVisible();
  await page.waitForTimeout(500);
  expect(state.reads).toEqual([]);
  await page.evaluate(() => {
    delete document.hasFocus;
    window.dispatchEvent(new Event('focus'));
  });
  await expect.poll(() => state.reads.includes('45')).toBe(true);
  expect(state.reads).not.toContain('6');
  expect(state.reads).not.toContain('3');
  await page.locator('#dm-earlier').click();
  await expect(page.locator('#dm-entries .dm-bubble')).toHaveCount(45);
  await page.locator('#dm-history').evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect.poll(() => state.reads.includes('3')).toBe(true);
  expect(state.reads.length).toEqual(new Set(state.reads).size);
  await page.locator('#dm-close').click();
  state.rows.push({ seq: 46, id: '46', text: 'Arrived later', mine: false, sentAt: Date.now() });
  await state.refresh();
  await expect(page.locator('#inbox-count')).toBeVisible();
  expect(state.reads).not.toContain('46');
});

test('message badge follows every signed-in page and leaves signed-out pages private', async ({ page }) => {
  const pages = [
    '/',
    '/account/',
    '/account/#edit',
    '/projects/',
    '/projects/derm1m-review/',
    '/account/agreement-v1.html',
    '/account/agreement-v2.html',
  ];
  const launcher = page.locator('#open-messages');
  for (const path of ['/', '/account/agreement-v2.html']) {
    await page.goto(path);
    await expect(launcher).toBeHidden();
    expect(await page.evaluate(() => !!window.refreshMessages)).toBe(false);
  }
  await page.addInitScript(
    (profile) =>
      Object.assign(window.fakeFirebase, {
        initialSession: true,
        signedIn: true,
        profile,
        signal: { unread: 4, version: 1 },
        projects: [
          {
            id: 'derm1m-review',
            name: 'Derm1M Review',
            status: 'active',
            privacy: 'unlisted',
            type: 'general',
            eligibleUserTypes: ['attending'],
            questions: [],
            description: 'Sample project',
          },
        ],
      }),
    profile,
  );
  let requests = 0;
  await page.route('**/messages', (route) => {
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization,content-type',
    };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    expect(route.request().postDataJSON()).toEqual({ action: 'inbox' });
    requests++;
    return route.fulfill({ headers, json: { threads: [], next: null } });
  });
  for (const path of pages) {
    const before = requests;
    await page.goto(path);
    await expect(launcher).toHaveCount(1);
    await expect(launcher).toHaveAccessibleName('Messages, 4 unread');
    await expect(page.locator('#inbox-count')).toBeInViewport();
    await expect(page).toHaveTitle(/^\(4\) /);
    expect(requests).toBe(before);
    if (path === '/' || path.includes('agreement')) {
      expect(await page.evaluate(() => window.fakeFirebase.reads)).toEqual([]);
    }
    await checkLayout(page);
    await launcher.click();
    await expect(page.locator('#dm-list')).toContainText('No conversations yet');
    await page.locator('#dm-close').click();
    await page.evaluate(() => {
      window.fakeFirebase.signal = { unread: 0, version: 2 };
      window.refreshMessages();
    });
    await expect(page.locator('#inbox-count')).toBeHidden();
    await expect(page).not.toHaveTitle(/^\(4\) /);
    await expect(launcher).toBeVisible();
  }
});

test('operator receipts update in the inbox and direct conversation while using the member page',async({page})=>{
  const state=await open(page);
  state.admin=state.operator=true;
  state.rows[2].mine=true;
  await page.locator('#open-messages').click();
  const inbox=page.locator('#dm-list .dm-inbox-receipt');
  await expect(inbox).toHaveText('Unread');
  await page.locator('#dm-list .dm-row').click();
  const stamp=page.locator('.dm-entry .dm-stamp').last();
  await expect(stamp.locator('.dm-waiting')).toHaveText('Unread');
  await page.locator('#dm-text').fill('Keep this draft');
  state.rows[2].readAt=Date.now();
  await state.refresh();
  await expect(inbox).toHaveText(/^Read .+:/);
  await expect(stamp.locator('.dm-read')).toHaveText(await inbox.textContent());
  await expect(stamp.locator('.dm-read')).toHaveAttribute('aria-label',/ at /);
  await expect(page.locator('#dm-text')).toHaveValue('Keep this draft');
  expect(state.reads).toEqual([]);
  await checkLayout(page);
  state.operator=false;
  await state.refresh();
  await expect(inbox).toHaveCount(0);
  await expect(stamp.locator('.dm-read')).toBeVisible();
});

test('older visible outgoing messages get read updates without moving the conversation',async({page})=>{
  const state=await open(page);
  state.admin=true;
  state.rows[1].readAt=null;
  for(let i=4;i<=46;i++) state.rows.push({id:String(i),seq:i,text:'Hello '+i,mine:true,sentAt:Date.now(),readAt:null});
  await page.locator('#open-messages').click();
  await page.locator('#dm-list .dm-row').click();
  await page.locator('#dm-earlier').click();
  await expect(page.locator('.dm-entry')).toHaveCount(46);
  await page.locator('#dm-history').evaluate(el=>{el.scrollTop=0;});
  const sent=page.locator('.dm-mine').first();
  await expect(sent.locator('.dm-waiting')).toBeVisible();
  state.rows[1].readAt=Date.now();
  await state.refresh();
  await expect(sent.locator('.dm-read')).toBeInViewport();
  await expect(page.locator('#dm-earlier')).toBeHidden();
  await expect(page.locator('.dm-entry')).toHaveCount(46);
});

test('names popover shows direct readers and hearts without navigating or reacting',async({page,isMobile})=>{
  const state=await open(page);
  state.operator=state.admin=true;
  Object.assign(state.rows[2],{mine:true,readAt:Date.now(),hearts:{mine:false,count:1,version:1}});
  await page.locator('#open-messages').click();
  const show = control => control[isMobile?'tap':'hover']();
  const panel=page.locator('.dm-names');
  const inbox=page.locator('.dm-inbox-receipt');
  await expect(inbox).toBeVisible();
  expect(state.lookups).toBeUndefined();
  await show(inbox);
  await expect(panel.locator('li')).toHaveText('Sam Lawrence');
  expect(state.lookups).toEqual([{action:'messagePeople',project:'derm',peer:'sam',entry:'3',kind:'read'}]);
  await expect(page.locator('#dm-chat')).toBeHidden();
  await page.locator('#dm-list .dm-row').click();
  const row = page.locator('#dm-entries .dm-entry').last();
  await show(row.locator('.dm-read'));
  await expect(panel.locator('strong')).toHaveText('Read by');
  await expect(panel.locator('li')).toHaveText('Sam Lawrence');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(page.locator('#messages')).toBeVisible();
  await show(row.locator(isMobile?'.dm-heart-count':'.dm-heart'));
  await expect(panel.locator('strong')).toHaveText('Hearted by');
  await expect(panel.locator('li')).toHaveText('Sam Lawrence');
  expect(state.lookups.at(-1)).toEqual({action:'messagePeople',project:'derm',peer:'sam',entry:'3',kind:'heart'});
  expect(state.hearts).toBeUndefined();
  await row.locator('.dm-heart').click();
  await expect(panel).toHaveCount(0);
  await expect(row.locator('.dm-heart-count')).toHaveText('2');
  await expect.poll(()=>state.hearts?.length).toBe(1);
  await checkLayout(page);
});

test('names popover scopes group lookups and discards stale results on loss of access',async({page,isMobile})=>{
  const state=await open(page);
  state.operator=state.admin=true;
  state.chat={id:'group',project:'derm',projectName:'Derm1M Review',group:true,size:4,
    firstName:'Team',lastName:'',mine:true,preview:'Good morning',at:Date.now(),unread:0,
    receipt:{readCount:3},receiptEntry:'prev'};
  state.groupEntries=[{id:'prev',seq:1,mine:true,text:'Good morning',sentAt:Date.now(),readCount:3,
    hearts:{mine:true,count:2,version:2}}];
  state.people={people:['Ana Ríos','Cole <img src=x>'],unavailableCount:1};
  await page.locator('#open-messages').click();
  await page.locator('#dm-list .dm-row').click();
  const panel=page.locator('.dm-names');
  await page.locator('.dm-stamp .dm-read')[isMobile?'tap':'hover']();
  await expect(panel.locator('li')).toHaveText(state.people.people);
  await expect(panel.locator('img')).toHaveCount(0);
  await expect(panel).toContainText('1 name unavailable');
  expect(state.lookups).toEqual([{action:'groupMessagePeople',project:'derm',id:'group',entry:'prev',kind:'read'}]);
  await page.locator('#dm-text').click();
  await expect(panel).toHaveCount(0);
  let resume;
  state.peopleGate=new Promise(resolve=>{resume=resolve;});
  await page.locator('.dm-heart-count')[isMobile?'tap':'hover']();
  await expect.poll(()=>state.lookups.at(-1).kind).toBe('heart');
  expect(state.lookups.at(-1)).toEqual({action:'groupMessagePeople',project:'derm',id:'group',entry:'prev',kind:'heart'});
  state.operator=false;
  await state.refresh();
  await expect(page.locator('.dm-heart-count')).toHaveCount(0);
  resume();
  await expect(panel).toHaveCount(0);
  await expect(page.locator('button.dm-read')).toHaveCount(0);
  await expect(page.locator('.dm-stamp .dm-read')).toHaveText('Read by 3');
  await expect(page.locator('.dm-heart')).toHaveText('2');
  expect(state.hearts).toBeUndefined();
});

test('names popover pages through announcement readers and keeps the full reader list available',async({page,isMobile})=>{
  const state=await open(page);
  state.operator=state.admin=true;
  state.notice={project:'derm',projectName:'Derm1M Review',announcement:true,firstName:'Announcement',lastName:'',
    id:'announcement',mine:true,at:Date.now(),preview:'Sent to 18 people',unread:0,text:'The new photo queue is live.',
    receipt:{readCount:2,total:18}};
  state.receipts={read:2,total:18};
  state.readerCalls=[];
  state.readers=[{name:'Casey Morgan',readAt:Date.now()-60000}];
  state.later=[{name:'Taylor Chen',readAt:Date.now()-90000}];
  await page.locator('#open-messages').click();
  await page.locator('.dm-inbox-receipt')[isMobile?'tap':'hover']();
  const panel=page.locator('.dm-names');
  await expect(panel.locator('li')).toHaveText('Casey Morgan');
  await panel.getByText('More readers').click();
  await expect(panel.locator('li')).toHaveText(['Casey Morgan','Taylor Chen']);
  await page.keyboard.press('Escape');
  await page.locator('#dm-list .dm-row').click();
  const summary=page.locator('.dm-readers summary');
  if (!isMobile) {
    await summary.hover();
    await expect(panel.locator('li')).toHaveText('Casey Morgan');
  }
  await summary.click();
  await expect(panel).toHaveCount(0);
  await expect(page.locator('.dm-readers li span')).toHaveText('Casey Morgan');
});

test('admin group messages show read counts starting at zero',async({page})=>{
  const state=await open(page);
  state.operator=state.admin=true;
  state.chat={id:'group',project:'derm',projectName:'Derm1M Review',group:true,size:3,
    firstName:'Team',lastName:'',mine:true,preview:'Good morning',at:Date.now(),unread:0,receipt:{readCount:0}};
  state.groupEntries=[{id:'prev',seq:1,mine:true,text:'Good morning',sentAt:Date.now(),readCount:0}];
  await page.locator('#open-messages').click();
  await page.locator('#dm-list .dm-row').click();
  await expect(page.locator('.dm-mine .dm-stamp')).toContainText('Read by 0');
  await expect(page.locator('.dm-inbox-receipt')).toHaveText('Read by 0');
  state.groupEntries[0].readCount=state.chat.receipt.readCount=2;
  await state.refresh();
  await expect(page.locator('.dm-mine .dm-stamp')).toContainText('Read by 2');
  await expect(page.locator('.dm-inbox-receipt')).toHaveText('Read by 2');
});

test('admin nudge requires a separate confirmation after sending and never includes the body',async({page})=>{
  const state=await open(page);
  state.admin=true;
  await page.locator('#open-messages').click();
  await page.locator('#dm-list .dm-row').click();
  await expect(page.locator('#dm-entries .dm-read')).toContainText('Read');
  await page.locator('#dm-text').fill('Yes, I’ll be there!');
  await page.locator('#dm-send').click();
  const button=page.getByRole('button',{name:'Email nudge',exact:true});
  await button.click();
  await page.locator('.dm-nudge').getByText('Cancel').click();
  expect(state.nudges).toBeUndefined();
  await button.click();
  await expect(page.locator('.dm-nudge')).toContainText('a link to Messages');
  await page.getByRole('button',{name:'Send email nudge'}).click();
  const receipt=page.locator('#dm-entries .dm-delivery');
  await expect(receipt).toHaveText('Nudge · Queued');
  expect(state.nudges).toEqual([{action:'nudge',entry:state.rows.at(-1).id,project:'derm',peer:'sam'}]);
  await expect(button).toBeHidden();
  for (const status of ['sent','delayed','delivered','failed']) {
    state.rows.at(-1).nudgeStatus=status;
    if (status==='delivered') state.rows.at(-1).readAt=Date.now();
    await state.refresh();
    await expect(receipt).toHaveAttribute('data-status',status);
    await expect(receipt).toHaveText('Nudge · '+status[0].toUpperCase()+status.slice(1));
  }
  expect(state.nudges).toHaveLength(1);
  await page.locator('#dm-close').click();
  state.admin=false;
  await page.locator('#open-messages').click();
  await page.locator('#dm-list .dm-row').click();
  await page.locator('#dm-text').fill('Another message');
  await expect(receipt).toHaveCount(0);
  await page.locator('#dm-send').click();
  await expect(page.locator('#dm-text')).toHaveValue('');
  await expect(button).toBeHidden();
});

test('the nudge link opens the messages page after sign-in without reading a thread',async({page})=>{
  let visits=0;
  await page.route('**/messages',route=>{
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'};
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers});
    expect(route.request().postDataJSON()).toEqual({action:'inbox'});
    visits++;
    return route.fulfill({headers,json:{threads:[],next:null}});
  });
  await page.goto('/messages/');
  await expect(page.locator('#intro')).toContainText('Sign in to read');
  await expect(page.locator('#messages')).toBeHidden();
  expect(visits).toBe(0);
  await page.evaluate(profile=>Object.assign(window.fakeFirebase,{profile}),profile);
  await page.locator('#sign-in').click();
  await expect(page.locator('#messages')).toBeVisible();
  await expect(page).toHaveURL('/messages/');
  await expect(page.locator('#dm-list')).toContainText('No conversations');
  await page.locator('#dm-close').click();
  await expect(page).toHaveURL('/projects/');
  await page.addInitScript(profile=>Object.assign(window.fakeFirebase,{profile,signedIn:true,initialSession:true}),profile);
  await page.goto('/messages/');
  await expect(page.locator('#messages')).toBeVisible();
  await expect(page).toHaveURL('/messages/');
});

test('project announcements need a deliberate preview and send and never open a reply composer', async ({page,isMobile}) => {
  const state = await open(page);
  state.canAnnounce = true;
  await page.locator('#open-messages').click();
  await page.locator('#dm-announce').click();
  const editor = page.locator('#dm-announcement');
  await expect(editor.locator('[name=project]')).toHaveValue('derm');
  await editor.locator('[name=group]').selectOption('resident');
  const body = 'New review queue\n<em>Test</em>';
  await editor.locator('textarea').fill(body);
  await editor.getByText('Preview announcement').click();
  await expect(editor.locator('.notice-preview')).toContainText('18 people');
  await expect(editor.locator('.notice-preview')).toContainText('Residents');
  await expect(editor.locator('.notice-preview em')).toHaveCount(0);
  expect(state.sentNotice).toBeUndefined();
  await editor.getByText('Edit',{exact:true}).click();
  await editor.locator('[name=group]').selectOption('project');
  await editor.getByText('Preview announcement').click();
  await editor.getByText('Send to 18 people').click();
  await expect(editor.getByRole('status')).toHaveText('Sent to 18 people.');
  expect(state.sentNotice).toEqual({...state.preview,action:'sendAnnouncement',confirm:'verified'});
  expect(state.sentNotice.group).toBe('project');
  await editor.getByText('Done',{exact:true}).click();
  await page.locator('#dm-close').click();
  state.canAnnounce=false;
  state.notice={project:'derm',projectName:'Derm1M Review',announcement:true,firstName:'Announcement',
    lastName:'',id:'unique',at:Date.now(),preview:'Project update · Read receipts on',unread:1};
  await page.locator('#open-messages').click();
  await expect(page.locator('#dm-list .dm-preview')).toHaveText('Project update');
  await page.locator('#dm-list .dm-row').click();
  await expect(page.locator('#dm-announce')).toBeHidden();
  await expect(page.locator('#dm-entries .dm-bubble')).toHaveText('Update <img src=x> for reviewers');
  await expect(page.locator('#dm-entries .dm-heart')).toHaveCount(0);
  await expect(page.locator('#dm-entries img')).toHaveCount(0);
  await expect(page.locator('#dm-compose')).toBeHidden();
  await expect(page.locator('#dm-block')).toBeHidden();
  await expect(page.locator('#dm-status')).toContainText('Replies are off');
  await expect(page.locator('#dm-status')).toHaveText('Project announcement · Replies are off.');
  await expect(page.locator('#messages')).not.toContainText(/read receipts|sender can see/i);
  await expect(page.locator('.dm-readers')).toHaveCount(0);
  await expect.poll(()=>state.readNotice).toEqual({action:'readAnnouncement',project:'derm',id:'unique'});
  await checkLayout(page);
  if (isMobile) await page.locator('#dm-back').click();
});

test('a sending admin can see who opened an announcement without showing the list to other accounts',async({page})=>{
  const state=await open(page);
  state.canAnnounce=true;
  state.notice={project:'derm',projectName:'Derm1M Review',announcement:true,firstName:'Announcement',lastName:'',
    id:'announcement',mine:true,at:Date.now(),preview:'Sent to 18 people',unread:0,text:'The new photo queue is live.'};
  state.receipts={read:3,total:18};
  state.readerCalls=[];
  state.readers=[{name:'Casey Morgan',readAt:Date.now()-60000},{name:'Taylor Chen',readAt:Date.now()-90000}];
  state.later=[{name:'Lee <img src=x>',readAt:Date.now()-86400000}];
  await page.locator('#open-messages').click();
  await page.locator('#dm-list .dm-row').click();
  const panel=page.locator('.dm-readers');
  const title=panel.locator('summary');
  await expect(title).toHaveText('Read by 3 of 18');
  expect(state.readerCalls).toEqual([]);
  await title.click();
  await expect(panel.locator('li span')).toHaveText(['Casey Morgan','Taylor Chen']);
  await expect(panel.locator('time').first()).toHaveAttribute('datetime',new Date(state.readers[0].readAt).toISOString());
  await panel.getByText('More readers').click();
  await expect(panel.locator('li span').last()).toHaveText('Lee <img src=x>');
  await expect(panel.locator('img')).toHaveCount(0);
  expect(state.readerCalls).toEqual(['first','older']);
  state.receipts.read=4;
  state.readers.unshift({name:'Jordan Patel',readAt:Date.now()});
  await panel.getByText('Refresh').click();
  await expect(title).toHaveText('Read by 4 of 18');
  await expect(panel.locator('li span').first()).toHaveText('Jordan Patel');
  state.receipts.read=5;
  state.readers.unshift({name:'Sam Lawrence',readAt:Date.now()});
  await state.refresh();
  await expect(title).toHaveText('Read by 5 of 18');
  await expect(panel.locator('li span').first()).toHaveText('Sam Lawrence');
  await expect(panel).toHaveAttribute('open','');
  expect(state.readNotice).toBeUndefined();
  await checkLayout(page);
  await title.click();
  await expect(panel.locator('li')).toHaveCount(0);
  let release;
  state.readerGate=new Promise(resolve=>release=resolve);
  await title.click();
  await expect(panel.getByRole('status')).toContainText('Loading readers');
  await page.locator('#dm-close').click();
  release();
  await expect(page.locator('#dm-entries')).toBeEmpty();
  await expect(page.locator('body')).not.toContainText('Jordan Patel');
});

test('message presence, private shared examples and sender revocation are bound to the current conversation',async({page})=>{
  const state=await open(page);
  state.online=true;
  state.rows[2].text='Could you take another look at these two reviews?';
  state.rows[2].feedback={task:'relevance',count:2,stopped:false};
  const ids=[];
  const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,content-type'};
  await page.route('**/review',route=>{
    const req=route.request();
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const input=req.postDataJSON();
    expect(input).toMatchObject({admin:false,task:'relevance',project:'derm',message:{peer:'sam',entry:'3'}});
    expect(input.member).toBeUndefined();
    expect(input.filter).toBeUndefined();
    expect(input.answer).toBeUndefined();
    expect(['feedback','feedbackImage','feedbackCheck']).toContain(input.action);
    if(input.action==='feedbackCheck') return route.fulfill({headers,json:{current:true}});
    if(input.action==='feedbackImage') {
      ids.push(input.vote);
      return route.fulfill({contentType:'image/webp',headers,body:Buffer.from('UklGRkQAAABXRUJQVlA4IDgAAABQAwCdASogABgAPm00lkekIyIhKAgAgA2JZQB2APwAAI1/sAD+2ib//153OdnP//maGeSjxwAAAA==','base64')});
    }
    return route.fulfill({headers,json:{rows:['one','two'].map(vote=>({vote,revision:'first',answer:'no',scope:'tier',
      final:vote==='one'?'yes':null,sameTier:vote==='one'?'yes':null,at:Date.UTC(2026,11,24)})),next:null,practice:{
        question:{lead:'Does this photo represent either a',emphasis:'dermatologic condition',end:'or normal skin?'},
        choices:[
          {id:'no',label:'No',key:'N',arrow:'ArrowLeft',swipe:'left',icon:'ic-x'},
          {id:'yes',label:'Yes',key:'Y',arrow:'ArrowRight',swipe:'right',icon:'ic-check'},
          {id:'unsure',label:'Unsure',key:'U',icon:'ic-help'},
        ],
      }}});
  });
  await page.locator('#open-messages').click();
  await expect(page.locator('#dm-list .dm-online')).toBeVisible();
  await page.getByRole('button',{name:/Sam L/}).click();
  await expect(page.locator('#dm-face .dm-online')).toBeVisible();
  expect(state.presence).toContainEqual({peer:'sam',project:'derm'});
  await page.getByRole('button',{name:'View 2 photos'}).click();
  const view=page.locator('.feedback-dialog');
  await expect(view.locator('img')).toBeVisible();
  await expect(view.getByLabel('Filter feedback')).toBeHidden();
  await expect(view.locator('.feedback-actions')).toHaveCount(0);
  const choice=name=>view.getByRole('button',{name,exact:true});
  await expect(view).toContainText('Does this photo represent either a dermatologic condition or normal skin?');
  await expect(view).toContainText('Photo 1 of 2');
  await expect(view.locator('.feedback-decisions')).toHaveCount(0);
  for(const [name,key,arrow] of [['No','N','ArrowLeft'],['Yes','Y','ArrowRight'],['Unsure','U','ArrowDown']])
    await expect(choice(name)).toHaveAttribute('aria-keyshortcuts',key+' '+arrow);
  await expect(choice('Next photo →')).toBeDisabled();
  expect(await view.evaluate(n=>n.scrollWidth<=n.clientWidth)).toBe(true);
  const values=view.locator('.feedback-decisions strong');
  await page.keyboard.press('y');
  await expect(values).toHaveText(['No','Yes','Yes']);
  await expect(view.locator('.feedback-decisions small')).toHaveText(['Original vote','This time','Your tier']);
  await expect(view).not.toContainText(/higher tier|final decision/i);
  await choice('Try again').click();
  await page.keyboard.press('ArrowLeft');
  await expect(values).toHaveText(['No','No','Yes']);
  await choice('Try again').click();
  await page.keyboard.press('ArrowDown');
  await expect(values).toHaveText(['No','Unsure','Yes']);
  await choice('Try again').click();
  const stage=view.locator('.feedback-image');
  const touch={pointerId:1,pointerType:'touch',isPrimary:true,clientX:100,clientY:150};
  await stage.dispatchEvent('pointerdown',touch);
  await stage.dispatchEvent('pointermove',{...touch,clientX:205});
  await expect(view.locator('.practice-cue')).toHaveText('Yes');
  await stage.dispatchEvent('pointerup',{...touch,clientX:205});
  await expect(values).toHaveText(['No','Yes','Yes']);
  await choice('Next photo →').click();
  await expect(view).toContainText('Photo 2 of 2');
  await expect(values).toHaveCount(0);
  expect(ids).toEqual(['one','two']);
  await choice('No').click();
  await expect(values).toHaveText(['No','No','No decision']);
  await expect(view).toContainText('Your tier did not reach a decision.');
  await expect(view).not.toContainText(/higher tier|final decision|share this photo/i);
  expect(await view.evaluate(n=>n.scrollWidth<=n.clientWidth)).toBe(true);
  await choice('← Previous').click();
  await expect(values).toHaveText(['No','Yes','Yes']);
  await choice('Next photo →').click();
  await expect(values).toHaveText(['No','No','No decision']);
  await choice('Done').click();
  await expect(view).toHaveCount(0);
  await expect(page.locator('#dm-chat')).toBeVisible();
  expect(ids).toEqual(['one','two','one','two']);
  expect(state.sends).toHaveLength(0);
  await page.getByRole('button',{name:'View 2 photos'}).click();
  await expect(choice('Yes')).toBeVisible();
  await expect(values).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Stop sharing'})).toHaveCount(0);
  state.rows[2].feedback.stopped=true;
  state.online=false;
  await state.refresh();
  await expect(view).toHaveCount(0);
  await expect(page.locator('#dm-face .dm-online')).toHaveCount(0);
  await expect(page.locator('#dm-entries')).toContainText('Photo sharing stopped');
  state.rows[1].feedback={task:'relevance',count:1,stopped:false};
  await state.refresh();
  await page.getByRole('button',{name:'Stop sharing'}).click();
  expect(state.stopped).toBeUndefined();
  await page.getByRole('button',{name:'Confirm stop'}).click();
  await expect(page.locator('.dm-shared-stop')).toHaveCount(2);
  expect(state.stopped).toEqual({action:'stopFeedback',project:'derm',peer:'sam',entry:'2'});
  if (await page.locator('#dm-back').isVisible()) await page.locator('#dm-back').click();
  await page.locator('#dm-new').click();
  state.online=true;
  await page.locator('#dm-search').fill('sam');
  await expect(page.locator('#dm-list .dm-online')).toBeVisible();
  await checkLayout(page);
});

test('admin starts a group chat from a role plus individual picks, previews and safely retries', async ({page}) => {
  const state = await open(page);
  state.canCreateGroup = state.canAnnounce = true;
  state.creations = [];
  const check = async () => {
    await checkLayout(page);
    expect(await page.locator('#messages').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  };
  await page.locator('#open-messages').click();
  await page.getByRole('button',{name:'New group chat'}).click();
  await expect(page.locator('#dm-group-next')).toBeDisabled();
  await page.locator('#dm-group-role').selectOption('resident');
  await expect(page.locator('#dm-group-count')).toContainText('2 selected');
  await expect(page.getByLabel('Ana Ríos')).toBeChecked();
  await expect(page.locator('#dm-group-next')).toBeInViewport({ratio:1});
  await check();
  await page.getByLabel('Bea Chang').uncheck();
  await expect(page.locator('#dm-group-next')).toBeDisabled();
  await page.locator('#dm-group-search').fill('rai');
  await page.getByLabel('Cole Raí').check();
  await page.locator('#dm-group-next').click();
  await expect(page.locator('#dm-group-names')).toHaveText('You, Ana Ríos, Cole Raí');
  await page.getByLabel('Group name').fill('Review team <img>');
  await page.getByLabel('First message').fill('Ready to begin?');
  await page.locator('#dm-edit-people').click();
  await page.locator('#dm-group-next').click();
  await check();
  expect(state.creations).toEqual([]);
  await page.locator('#dm-group-send').click();
  await page.getByRole('button',{name:'Retry'}).click();
  await expect(page.locator('#dm-name')).toHaveText('Review team <img>');
  await expect(page.locator('#dm-entries .dm-bubble')).toHaveText('Ready to begin?');
  await expect(page.locator('#messages img')).toHaveCount(0);
  expect(state.creations).toHaveLength(2);
  expect(state.creations[0]).toEqual(state.creations[1]);
  expect(state.creations[0].members).toEqual(['ana','cole']);
  await expect(page.locator('#dm-block')).toBeHidden();
  await page.locator('#dm-people').click();
  await expect(page.locator('#dm-participants li')).toHaveText(['Alex Lee (You)','Ana Ríos','Cole Raí']);
  await check();
});

test('invited members can reply to a group chat, read visible entries and confirm leaving', async ({page}) => {
  const state = await open(page);
  state.chat = {id:'group',project:'derm',projectName:'Derm1M Review',group:true,
    size:3,firstName:'Research group',lastName:'',preview:'Hello',at:Date.now(),unread:1,mine:false};
  state.groupEntries = [
    {id:'prev',seq:1,mine:true,text:'Good morning',sentAt:Date.now()-60000,readCount:2},
    {id:'current',seq:2,mine:false,text:'Hello',sentAt:Date.now(),author:'Ana Ríos',seen:false},
  ];
  await page.locator('#open-messages').click();
  const conversation = page.locator('#dm-list .dm-row').filter({hasText:'Research group'});
  await expect(conversation).toBeVisible();
  await expect(page.locator('#dm-group')).toBeHidden();
  expect(state.groupRead).toBeUndefined();
  await conversation.click();
  await expect(page.locator('#dm-entries .dm-author')).toHaveText('Ana Ríos');
  await expect(page.locator('#dm-entries .dm-read')).toHaveCount(0);
  await expect(page.locator('#dm-entries .dm-mine .dm-stamp')).toContainText('Sent');
  await expect.poll(() => state.groupRead?.ids).toEqual(['current']);
  const heart = page.locator('.dm-heart').last();
  await heart.click();
  await expect.poll(()=>state.hearts).toEqual([{action:'heartGroup',project:'derm',id:'group',entry:'current',active:true}]);
  await expect(heart).toHaveText('1');
  state.groupEntries[1].hearts={mine:true,count:2,version:2};
  await state.refresh();
  await expect(heart).toHaveText('2');
  await heart.click();
  await expect(heart).toHaveAttribute('aria-pressed','false');
  await expect(heart).toHaveText('1');
  await page.locator('#dm-text').fill('Can we meet tomorrow?');
  await page.locator('#dm-send').click();
  await expect(page.locator('#dm-entries .dm-bubble').last()).toHaveText('Can we meet tomorrow?');
  expect(state.reply).toMatchObject({id:'group',project:'derm',text:'Can we meet tomorrow?'});
  await page.locator('#dm-people').click();
  await page.locator('#dm-leave').click();
  await page.locator('#dm-stay').click();
  expect(state.departure).toBeUndefined();
  await page.locator('#dm-leave').click();
  await page.locator('#dm-confirm-leave').click();
  await expect(page.locator('#dm-chat')).toBeHidden();
  expect(state.departure).toEqual({action:'leaveGroup',project:'derm',id:'group'});
  await expect(conversation).toHaveCount(0);
  await checkLayout(page);
});

test('the message box grows to five lines, scrolls and shrinks after clearing or sending',async({page})=>{
  const state=await open(page);
  await page.locator('#open-messages').click();
  await page.locator('#dm-list .dm-row').first().click();
  const text=page.locator('#dm-text');
  await expect(text).toBeVisible();
  const height=()=>text.evaluate(el=>el.clientHeight);
  const line=await text.evaluate(el=>parseFloat(getComputedStyle(el).lineHeight));
  const initial=await height();
  await text.fill('First');
  await text.press('Shift+Enter');
  await text.press('Shift+Enter');
  expect(await height()).toBeGreaterThan(initial+line);
  const body='One\nTwo\nThree\nFour\nFive';
  await text.fill(body);
  expect(Math.abs(await height()-line*5)).toBeLessThan(2);
  await text.fill(body+'\nSix\nSeven');
  expect(Math.abs(await height()-line*5)).toBeLessThan(2);
  expect(await text.evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);
  await text.fill('');
  expect(await height()).toBe(initial);
  await text.fill('This sentence wraps without manual line breaks. '.repeat(8));
  expect(await height()).toBeGreaterThan(initial);
  expect(state.sends).toHaveLength(0);
  await text.fill(body);
  await text.press('Enter');
  await expect(text).toHaveValue('');
  expect(await height()).toBe(initial);
  expect(state.sends).toHaveLength(1);
  await checkLayout(page);
});
