const { test, before, after } = require('node:test');
const { readFileSync } = require('node:fs');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, setDoc, getDoc, getDocs, collection, deleteDoc, serverTimestamp } = require('firebase/firestore');

let env;
const profile = () => ({
  firstName: 'Alex', lastName: 'Lee', institution: 'Lab', updatedAt: serverTimestamp(),
});
const user = (uid, verified = true) => env.authenticatedContext(uid, {
  email: uid + '@example.test', email_verified: verified,
}).firestore();
const ref = (db, id) => doc(db, 'profiles', id);

before(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run with the Firestore emulator');
  env = await initializeTestEnvironment({
    projectId: 'demo-dermlab',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
  });
});
after(async () => { if (env) await env.cleanup(); });

test('verified owners can create, read and update, but cannot enumerate or delete', async () => {
  const db = user('owner');
  const own = ref(db, 'owner');
  await assertSucceeds(setDoc(own, profile()));
  await assertSucceeds(getDoc(own));
  await assertSucceeds(setDoc(own, { ...profile(), institution: 'New Lab' }));
  await assertFails(getDocs(collection(db, 'profiles')));
  await assertFails(deleteDoc(own));
});

test('anonymous, unverified and other users cannot read or write the profile', async () => {
  await assertSucceeds(setDoc(ref(user('alex'), 'alex'), profile()));
  for (const db of [env.unauthenticatedContext().firestore(), user('alex', false), user('other')]) {
    const target = ref(db, 'alex');
    await assertFails(getDoc(target));
    await assertFails(setDoc(target, profile()));
  }
});

test('reject invalid, oversized, missing and additional fields or a forged timestamp', async () => {
  const target = ref(user('validation'), 'validation');
  const { institution, ...missing } = profile();
  for (const data of [
    missing, { ...profile(), firstName: '   ' }, { ...profile(), lastName: 123 },
    { ...profile(), lastName: 'a'.repeat(81) }, { ...profile(), institution: 'a'.repeat(161) },
    { ...profile(), role: 'admin' }, { ...profile(), updatedAt: new Date(0) },
  ]) await assertFails(setDoc(target, data));
});
