// Project-scoped state transitions. Terminal leaves distinguish consensus from routing.
const screening = {
  version: 1,
  type: 'sequence',
  round: 1,
  distinctReviewers: true,
  initial: 'start',
  manual: { queue: 'manual-review', tierOffset: 1 },
  states: {
    start: { text: 'Start with two independent reviewers.', yes: 'oneYes', no: 'oneNo', unsure: 'oneUnsure' },
    oneYes: {
      text: 'A second Yes confirms Yes. No causes a split. Unsure requires a third vote.',
      yes: 'agreeYes',
      no: 'split',
      unsure: 'confirmYes',
    },
    oneNo: {
      text: 'A second No confirms No. Yes causes a split. Unsure requires a third vote.',
      yes: 'split',
      no: 'agreeNo',
      unsure: 'confirmNo',
    },
    oneUnsure: {
      text: 'Wait for a decisive vote. A second Unsure sends the photo up one tier.',
      yes: 'confirmYes',
      no: 'confirmNo',
      unsure: 'twoUnsure',
    },
    confirmYes: {
      text: 'Only Yes confirms the first decisive vote. No or Unsure sends the photo up one tier.',
      yes: 'agreeYes',
      no: 'opposed',
      unsure: 'twoUnsure',
    },
    confirmNo: {
      text: 'Only No confirms the first decisive vote. Yes or Unsure sends the photo up one tier.',
      yes: 'opposed',
      no: 'agreeNo',
      unsure: 'twoUnsure',
    },
    split: {
      text: 'The first pair split. The next two reviewers must agree. Any Unsure sends the photo up one tier immediately.',
      yes: 'leadYes',
      no: 'leadNo',
      unsure: 'lateUnsure',
    },
    leadYes: {
      text: 'Yes leads 2–1. A fourth Yes confirms Yes. No or Unsure sends the photo up one tier.',
      yes: 'agreeYes',
      no: 'tie',
      unsure: 'lateUnsure',
    },
    leadNo: {
      text: 'No leads 2–1. A fourth No confirms No. Yes or Unsure sends the photo up one tier.',
      yes: 'tie',
      no: 'agreeNo',
      unsure: 'lateUnsure',
    },
  },
  outcomes: {
    agreeYes: { status: 'done', outcome: 'yes' },
    agreeNo: { status: 'done', outcome: 'no' },
    twoUnsure: { status: 'manual', text: 'Two reviewers chose Unsure.' },
    opposed: { status: 'manual', text: 'After one Unsure, the two decisive reviewers disagreed.' },
    tie: { status: 'manual', text: 'The vote ended in a 2–2 tie.' },
    lateUnsure: { status: 'manual', text: 'A reviewer chose Unsure after the initial Yes/No split.' },
  },
};
const answerOptions = [
  { id: 'no', label: 'No', icon: 'ic-x', key: 'N', arrow: 'ArrowLeft', swipe: 'left', tone: 'no' },
  { id: 'yes', label: 'Yes', icon: 'ic-check', key: 'Y', arrow: 'ArrowRight', swipe: 'right', tone: 'yes' },
  { id: 'unsure', label: 'Unsure', icon: 'ic-help', key: 'U', tone: 'unsure' },
];
import { createHash } from 'node:crypto';
export const defaults = {
  onboarding: {
    revision: 1,
    body: 'Help improve Derm1M by flagging unrelated photos. Work independently. Judge relevance only, without diagnosing. Images can be sensitive. Keep them private and stop if you see identifying information.',
    examples: {
      yes: 'The photo relates to dermatology.',
      no: 'The subject is unrelated to dermatology.',
      unsure: 'You cannot tell from the photo alone.',
    },
  },
};
// Display copy has its own history. The v1 policy snapshot below also backs
// existing decisions and must never be rewritten when the wording changes.
export const screeningQuestion = {
  revision: 3,
  lead: 'Does this photo represent either a',
  emphasis: 'dermatologic condition',
  end: 'or normal skin?',
};
export const task = {
  id: 'relevance',
  name: 'Dermatology screening',
  version: 1,
  policyId: 'derm1m-screening-v1',
  question: { lead: 'Is this a', emphasis: 'dermatology', end: 'photo?' },
  presentation: { type: 'single-image', fit: 'contain', choices: answerOptions, flashMs: 720 },
  tiers: ['medical', 'resident', 'attending', 'admin'],
  first: screening,
  higher: 'independent',
  samplePercent: [10, 10],
  // Part of the immutable v1 snapshot only. Scheduling uses submitted votes.
  preventRepeats: true,
};
export const revision = '3c1da1beeae41027b73d5aa8e9b4ec4c5dc83ad7';
export const prefix = (batch) => 'photos-' + revision + '/' + batch + '/';
export const hash = (s) => createHash('sha256').update(s).digest('hex');
export const sampleDraw = (photo, batch, tier) =>
  (parseInt(hash([batch.seed, photo, tier].join('/')).slice(0, 8), 16) / 2 ** 32) * 100;

export function advance(item, answer, batch, definition = task) {
  const { tier } = item;
  let verdict = answer;
  let reason = 'independent';
  if (tier === 1) {
    const policy = definition.first;
    const key = policy.states[item.step || policy.initial][answer];
    if (policy.states[key]) return { tier, step: key, route: 'initial', target: null };
    verdict = policy.outcomes[key].outcome;
    reason = key;
  }
  if (tier === 4) return { tier: 0, final: answer, reason: 'admin' };
  if (!verdict || verdict === 'unsure' || (item.target && verdict !== item.target)) {
    return {
      tier: tier + 1,
      route: 'escalation',
      target: null,
      reason: tier === 1 ? reason : verdict === 'unsure' ? 'unsure' : 'conflict',
    };
  }
  if (tier < 3 && sampleDraw(item.id, batch, tier) < batch.samplePercent[tier - 1]) {
    return { tier: tier + 1, route: 'sample', target: verdict, reason };
  }
  return { tier: 0, final: verdict, reason };
}

export const initial = { tier: 1, step: 'start', route: 'initial', target: null };

// A receipt names exactly the votes needed to reconstruct that decision. Keep the
// first-tier result even if an independent check later changes the final answer.
export function replay(photo, votes, batch, definition) {
  let state = { ...initial, step: definition.first.initial };
  const chain = [];
  const ids = [];
  const reviewers = new Set();
  const overturns = new Map(votes.map((v) => [v.id, []]));
  for (const v of votes) {
    if (
      !state.tier ||
      state.tier !== v.tier ||
      v.route !== state.route ||
      reviewers.has(v.uid) ||
      !(v.tier === 4 ? ['yes', 'no', 'exclude'] : ['yes', 'no', 'unsure']).includes(v.answer)
    )
      throw Error('Invalid review sequence');
    reviewers.add(v.uid);
    ids.push(v.id);
    const next = advance({ ...state, id: photo }, v.answer, batch, definition);
    const draw =
      v.tier < 3 && (next.final || next.route === 'sample')
        ? { draw: sampleDraw(photo, batch, v.tier), percent: batch.samplePercent[v.tier - 1] }
        : null;
    chain.push({ action: v.id, before: state, after: next, sampling: draw });
    const decision = next.final || (next.route === 'sample' ? next.target : null);
    if (decision && decision !== 'exclude') {
      for (const previous of votes.slice(0, ids.length)) {
        if (previous.answer === 'unsure' || previous.answer === decision) continue;
        if (v.tier === 1 || next.final) {
          overturns.get(previous.id).push({
            kind: v.tier === 1 ? 'same-tier' : 'higher-tier',
            tier: v.tier,
            decision,
            by: v.id,
            actionIds: ids.slice(),
          });
        }
      }
    }
    state = next;
  }
  const results = votes.map((v) => {
    const reasons = overturns.get(v.id);
    const status = reasons.length
      ? 'overturned'
      : v.answer === 'unsure'
        ? 'unsure'
        : !state.final
          ? 'pending'
          : state.final === 'exclude'
            ? 'excluded'
            : 'agreed';
    return {
      id: v.id,
      outcome: status,
      overturns: reasons,
      final: state.final || null,
      finalTier: state.final ? votes.at(-1).tier : null,
      decisionActions: state.final ? ids : [],
    };
  });
  return { state, chain, results };
}

// Keep original decisions in order at the tier and on the route where they
// were made. Work that no longer belongs on that path still earns credit.
export function withoutVote(photo, original, remove, batch, definition) {
  const before = replay(photo, original, batch, definition);
  if (!original.some(v => v.id === remove)) throw Error('Missing vote');
  const kept = [], detached = [];
  let state = { ...initial, step: definition.first.initial };
  for (const [i,v] of original.entries()) {
    if (v.id === remove) continue;
    if (state.tier !== v.tier || state.route !== v.route ||
        (state.route === 'sample' && before.chain[i].before.target !== state.target)) {
      detached.push(v.id);
      continue;
    }
    kept.push(v);
    state = advance({ ...state, id: photo }, v.answer, batch, definition);
  }
  return { kept, detached, before, after: replay(photo, kept, batch, definition) };
}
