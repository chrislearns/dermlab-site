import { leaderboardPreview } from './leaderboards.mjs';
import { resolveInvite } from './invites.mjs';
import { profilePhotos } from './profile-photos.mjs';
import { projectMembers, siteMembers } from './members.mjs';
import { createServer } from 'node:http';
import { messaging } from './messages.mjs';
import { activity, activityDevice } from './activity.mjs';
import { mailEvents, webhookSecret } from './mail-events.mjs';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { provision, requireThat, ReviewError } from './batches.mjs';
import { createService } from './review.mjs';
import { pathToFileURL } from 'node:url';

const projectId = 'dermlab-223b5';
const origins = new Set(['https://dermlab.ai', 'https://www.dermlab.ai']);
const actions = new Set([
  'info',
  'contributions',
  'feedback',
  'feedbackCheck',
  'feedbackImage',
  'leaderboard',
  'contestCalendar',
  'saveCompetition',
  'competitionMembers',
  'friendLink',
  'referralReport',
  'setLeaderboardExclusion',
  'setLeaderboardDisplay',
  'tutorial',
  'tutorialProgress',
  'acknowledge',
  'next',
  'tierRemaining',
  'image',
  'prefetch',
  'preview',
  'vote',
  'undo',
  'dashboard',
  'progress',
  'browse',
  'browseImage',
  'comments',
  'adminComment',
  'configure',
  'pause',
  'resume',
  'release',
  'previewBatchEmail',
  'sendBatchEmail',
  'processMap',
  'report',
  'history',
  'reconcile',
]);

export function authentication(auth, request = fetch) {
  let key;
  return async (token) => {
    const user = await auth.verifyIdToken(token);
    requireThat(user.email_verified === true && !!user.email);
    // Look up only the presenting user. No project-wide user listing or service
    // account permission to read other Firebase Auth accounts is needed.
    if (!key) {
      const url = 'https://' + projectId + '.firebaseapp.com/__/firebase/init.json';
      const config = await (
        await request(url, { redirect: 'error', signal: AbortSignal.timeout(5000) })
      ).json();
      requireThat(config.projectId === projectId && config.apiKey);
      key = config.apiKey;
    }
    const response = await request('https://identitytoolkit.googleapis.com/v1/accounts:lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key },
      body: JSON.stringify({ idToken: token }),
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) {
      if (response.status === 403) key = null;
      throw new ReviewError(401, 'Sign in again');
    }
    const account = (await response.json()).users?.[0];
    requireThat(
      account?.localId === user.uid &&
        account.emailVerified === true &&
        account.email === user.email &&
        !account.disabled &&
        user.auth_time >= Number(account.validSince || 0),
    );
    return user;
  };
}

async function parse(req, plainObject = false, members = false, messages = false) {
  requireThat(req.headers['content-type']?.split(';')[0] === 'application/json', 415, 'JSON required');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    requireThat(size <= (members ? 416 * 1024 : messages ? 40960 : 8192), 413, 'Request too large');
    chunks.push(chunk);
  }
  let input;
  try {
    input = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new ReviewError(400, 'Invalid JSON');
  }
  if (plainObject) {
    requireThat(input && typeof input === 'object' && !Array.isArray(input), 400, 'Invalid request');
    requireThat(size <= 8192 || (messages && input.action === 'createGroup') || (members && ['previewMemberEmail', 'sendMemberEmail'].includes(input.action)),
      413, 'Request too large');
    return input;
  }
  requireThat(
    input &&
      actions.has(input.action) &&
      typeof input.project === 'string' &&
      typeof input.task === 'string' &&
      (input.admin === undefined || typeof input.admin === 'boolean'),
    400,
    'Unknown request',
  );
  return input;
}

export function server(verify, perform, photoHandler, memberHandler, inviteHandler, extras = {}) {
  return createServer({ maxHeaderSize: 16384, requestTimeout: 60000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Content-Type', 'application/json');
    let background = false;
    try {
      const origin = req.headers.origin;
      if (req.url === '/mail-events' && extras.mailEvents) {
        requireThat(
          req.method === 'POST' && !origin && !req.headers.authorization,
          403,
          'Invalid event request',
        );
        await extras.mailEvents(req);
        return res.writeHead(204).end();
      }
      if (origin) {
        requireThat(origins.has(origin));
        res.setHeader('Access-Control-Allow-Origin', origin);
      }
      if (req.method === 'GET' && req.url === '/health') {
        res.end(JSON.stringify({ ok: true, sha: process.env.RELEASE_SHA }));
        return;
      }
      const photo = req.url === '/profile-photo' && !!photoHandler;
      const members = req.url === '/project-members' && !!memberHandler;
      const messages = req.url === '/messages' && !!extras.messaging;
      const directory = req.url === '/site-members' && !!extras.siteMembers;
      const invite = req.url === '/project-invite' && !!inviteHandler;
      const preview = req.url === '/leaderboard-preview' && !!extras.leaderboardPreview;
      const record = req.url === '/activity' && !!extras.activity;
      requireThat(
        messages || directory || preview || record || invite || photo || members || req.url === '/review',
        404,
        'Unknown endpoint',
      );
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods', photo ? 'GET, POST, DELETE' : 'POST');
        res.setHeader(
          'Access-Control-Allow-Headers',
          photo ? 'Authorization, Content-Type, X-Profile-Version' : 'Authorization, Content-Type',
        );
        res.setHeader('Access-Control-Max-Age', '600');
        res.writeHead(204).end();
        return;
      }
      requireThat(
        photo ? ['POST', 'DELETE', 'GET'].includes(req.method) : req.method === 'POST',
        405,
        'Unsupported method.',
      );
      if (invite || preview) {
        requireThat(origin && origins.has(origin) && !req.headers.authorization);
        const input = await parse(req, true);
        const handle = preview ? extras.leaderboardPreview : inviteHandler;
        res.end(JSON.stringify(await handle(input)));
        return;
      }
      const token = /^Bearer (\S+)$/.exec(req.headers.authorization)?.[1];
      requireThat(token, 401, 'Sign in to review');
      const claims = await verify(token).catch(() => {
        throw new ReviewError(401, 'Sign in again');
      });
      // Each request gets a fresh context, even if verification reuses claims.
      const user = { ...claims, activityDevice: activityDevice(req.headers) };
      const log = async (action, project) => {
        try {
          await extras.activity?.service(user, action, project);
        } catch {
          console.warn('Activity unavailable');
        }
      };
      if (photo) {
        await photoHandler(user, req, res);
        if (req.method !== 'GET' && res.statusCode < 300)
          await log(req.method === 'POST' ? 'profilePhotoSaved' : 'profilePhotoRemoved');
        return;
      }
      const input = await parse(req, members || directory || record || messages, members, messages);
      if (messages) {
        const result=await extras.messaging(user,input);
        if (result.changed && ['heart','heartGroup'].includes(input.action)) await log('messageReaction',input.project);
        if (['sendFeedback','stopFeedback','createGroup','sendGroup','leaveGroup'].includes(input.action)) await log(input.action,input.project);
        res.end(JSON.stringify(result));
        return;
      }
      if (directory) {
        const result = await extras.siteMembers(user, input);
        if (!input.presence) await log(input.activity ? 'siteMemberActivity' : input.member ? 'siteMemberProfile' : 'siteMemberList');
        res.end(JSON.stringify(result));
        return;
      }
      if (record) {
        await extras.activity.client(user, input);
        return res.writeHead(204).end();
      }
      if (members) {
        const result = await memberHandler(user, input);
        if (['previewMemberEmail', 'sendMemberEmail'].includes(input.action)) await log(input.action, input.project);
        if (!input.portraits && !input.action) await log(input.member ? 'memberProfile' : 'memberList', input.project);
        res.end(JSON.stringify(result));
        return;
      }
      background = ['prefetch', 'preview', 'tierRemaining'].includes(input.action);
      const result = await perform(user, input);
      await log(input.action, input.project);
      if (input.action === 'tutorial') {
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Access-Control-Expose-Headers', 'X-Tutorial-Playback');
        res.setHeader('X-Tutorial-Playback', JSON.stringify(result.playback));
        res.setHeader('Content-Length', result.bytes.length);
        res.end(result.bytes);
      } else if (['image', 'browseImage', 'preview', 'feedbackImage'].includes(input.action)) {
        res.setHeader('Content-Type', input.action === 'preview' ? 'application/octet-stream' : 'image/webp');
        res.end(result);
      } else res.end(JSON.stringify(result));
    } catch (error) {
      const known = error instanceof ReviewError;
      // A concurrent change can invalidate speculative work. The foreground
      // endpoints still return full assignment errors.
      if (background && known && error.status === 409) return res.writeHead(204).end();
      if (!known) console.error('Review request failed', error.name);
      res.statusCode = known ? error.status : 503;
      res.end(JSON.stringify({ error: known ? error.message : 'Review unavailable. Retry shortly.' }));
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = initializeApp({ projectId });
  const db = getFirestore(app);
  const bucket = getStorage(app).bucket(projectId + '-derm1m-archive');
  try {
    await provision(db);
    const photos = profilePhotos(db, getStorage(app).bucket(projectId + '-profile-photos'));
    server(
      authentication(getAuth(app)),
      createService({ db, bucket }),
      photos,
      projectMembers(db),
      resolveInvite(db),
      {
        leaderboardPreview: leaderboardPreview(db),
        activity: activity(db),
        siteMembers: siteMembers(db),
        messaging: messaging(db),
        mailEvents: mailEvents(db, webhookSecret(applicationDefault())),
      },
    ).listen(Number(process.env.PORT || 8080), '0.0.0.0');
  } catch (error) {
    console.error('Could not initialize review service', error.name);
    process.exitCode = 1;
  }
}
