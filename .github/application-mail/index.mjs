import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { defineSecret } from 'firebase-functions/params';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { notify, sendReceipt } from './notify.mjs';

initializeApp();
const key = defineSecret('DERMLAB_APPLICATION_SENDER');
export const applicationReceipt = onDocumentWritten({
  document: 'projects/{project}/applications/{uid}',
  region: 'us-central1',
  serviceAccount: 'dermlab-application-mail@dermlab-223b5.iam.gserviceaccount.com',
  secrets: [key], retry: true, maxInstances: 2, concurrency: 1, timeoutSeconds: 45,
}, async event => {
  try {
    const outcome = await notify(event, {
      lookup: uid => getAuth().getUser(uid),
      send: (id, message) => sendReceipt(key.value(), id, message),
    });
    console.info('Application notification', outcome);
  } catch {
    // Allow managed retries, without exposing Firestore paths, credentials or recipients.
    throw new Error('Could not process the application notification');
  }
});
