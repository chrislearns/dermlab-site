const endpoint = 'https://dermlab-review-11533392174.us-central1.run.app/activity';

// No raw URL, form contents, identity fields or client timestamps.
export async function track(user, action, project) {
  if (!user?.emailVerified) return;
  try {
    const token = await user.getIdToken();
    await fetch(endpoint, {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      keepalive: true,
      priority: 'low',
      signal: AbortSignal.timeout(8000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...(project ? { project } : {}) }),
    });
  } catch {
    /* A missing navigation event must not block sign-in or sign-out. */
  }
}
