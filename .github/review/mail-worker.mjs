import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { approvalId, deliverApproval, queueApproval, submitApproval } from './approval-mail.mjs';

const project = 'dermlab-223b5';
const queue = 'dermlab-approvals';
const origin = 'https://dermlab-approval-mail-11533392174.us-central1.run.app';
const trigger = 'dermlab-mail-trigger@' + project + '.iam.gserviceaccount.com';
const queuePath = 'projects/' + project + '/locations/us-central1/queues/' + queue + '/tasks';
const secretPath =
  'https://secretmanager.googleapis.com/v1/projects/' +
  project +
  '/secrets/dermlab-approval-mail/versions/latest:access';

export function eventPath(headers) {
  if (
    headers['ce-type'] !== 'google.cloud.firestore.document.v1.updated' ||
    (headers['ce-project'] !== undefined
      ? headers['ce-project'] !== project
      : headers['ce-source'] !== '//firestore.googleapis.com/projects/' + project + '/databases/(default)') ||
    headers['ce-database'] !== '(default)'
  )
    return null;
  return headers['ce-document'] || headers['ce-subject']?.replace(/^documents\//, '') || null;
}

export function taskDefinition(id, job) {
  if (id !== approvalId(job)) throw Error('Task mismatch');
  // Only the three non-email identifiers are needed to recheck this decision.
  const { project, uid, attempt } = job;
  return {
    name: queuePath + '/' + id,
    dispatchDeadline: '45s',
    httpRequest: {
      httpMethod: 'POST',
      url: origin + '/send',
      headers: { 'Content-Type': 'application/json' },
      oidcToken: { serviceAccountEmail: trigger, audience: origin },
      body: Buffer.from(JSON.stringify({ project, uid, attempt })).toString('base64'),
    },
  };
}

export function mailServices(credential, auth, request = fetch) {
  async function google(url, body) {
    const { access_token } = await credential.getAccessToken();
    return request(url, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: { Authorization: 'Bearer ' + access_token, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  }
  return {
    lookup: (uid) => auth.getUser(uid),
    async enqueue(id, job) {
      const res = await google('https://cloudtasks.googleapis.com/v2/' + queuePath, {
        task: taskDefinition(id, job),
      });
      if (!res.ok && res.status !== 409) throw Error('Queue unavailable');
    },
    async submit(id, address, study, message) {
      const res = await google(secretPath);
      if (!res.ok) throw Error('Mail configuration unavailable');
      const token = Buffer.from((await res.json()).payload.data, 'base64')
        .toString()
        .trim();
      if (!/^re_[a-zA-Z0-9_-]{20,}$/.test(token)) throw Error('Invalid mail configuration');
      return submitApproval(token, id, address, study, request, message);
    },
  };
}

// Separate service. Cloud Run requires IAM invocation and internal ingress on both routes.
// The review API, web client and browser sessions never receive the provider credential.
export function mailWorker(db, services) {
  return createServer(async (req, res) => {
    function finish(code, status) {
      console.info('Approval mail', status); // No raw request, error, recipient or document path.
      res.writeHead(code, { 'Cache-Control': 'no-store' }).end();
    }
    try {
      if (req.method !== 'POST') return finish(405, 'method');
      let outcome;
      if (req.url === '/event') {
        req.resume();
        const path = eventPath(req.headers);
        if (!path) return finish(400, 'unexpected-event');
        outcome = await queueApproval(db, path, services.enqueue);
      } else if (req.url === '/send' && req.headers['x-cloudtasks-queuename'] === queue) {
        let data = '';
        req.setEncoding('utf8');
        for await (const chunk of req) {
          data += chunk;
          if (data.length > 1024) return finish(413, 'size');
        }
        let job;
        try {
          job = JSON.parse(data);
          if (approvalId(job) !== req.headers['x-cloudtasks-taskname']) return finish(400, 'task-mismatch');
        } catch {
          return finish(400, 'invalid-task');
        }
        outcome = await deliverApproval(db, job, services);
      } else {
        return finish(403, 'forbidden');
      }
      finish(['limited', 'retry'].includes(outcome) ? 503 : 204, outcome);
    } catch {
      finish(503, 'retry');
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const credential = applicationDefault();
  const app = initializeApp({ projectId: project, credential });
  mailWorker(getFirestore(app), mailServices(credential, getAuth(app))).listen(
    Number(process.env.PORT || 8080),
  );
}
