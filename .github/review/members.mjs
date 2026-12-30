import { FieldPath } from 'firebase-admin/firestore';
import { activityPage, logModeration, isOnline, onlinePage } from './activity.mjs';
import { hash } from './policy.mjs';
import { feedbackRef, feedbackSummary } from './feedback.mjs';
import { specialtyName } from './specialties.mjs';
import { moderate } from './moderation.mjs';
import { memberEmail } from './announcements.mjs';
import { memberContests, contests } from './leaderboards.mjs';
import {
  catalog, completeAccount, inUS, requireThat, tierAccessRef, currentTierAccess, checkedMemberTiers, timestamp,
} from './batches.mjs';
import { evaluateRequirements } from './requirements.mjs';

const size = 40;
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const text = value => typeof value === 'string' ? value : '';
const active = application => application?.status === 'accepted' && !application.revokedAt;
const thumbnail = doc => {
  const image = doc.data()?.thumbnail;
  return Buffer.isBuffer(image) ? image.toString('base64') : null;
};

function recency(profile, activity) {
  const updated = profile?.updatedAt?.toMillis?.() || null;
  const seen = activity?.get('lastAt')?.toMillis?.() || null;
  return { ...(isOnline(activity) ? {online:true} : {}), lastActive: Math.max(seen || 0, updated || 0) || null,
    profileUpdate: !!updated && (!seen || updated > seen) };
}

function summary(id, profile, application) {
  return {
    id,
    firstName: text(profile?.firstName) || text(application.firstName),
    lastName: text(profile?.lastName) || text(application.lastName),
    institution: text(profile?.institution) || text(application.institution),
    role: text(profile?.qualification?.type) || text(application.qualification?.type),
    other: text(profile?.qualification?.other),
    ...(application.status === 'accepted' ? { joinedAt: application.decidedAt?.toMillis?.() ?? null } : {}),
  };
}

// Admin-only. Bind the edit to the approval and the last saved version.
function tierEditor(projects, project, application) {
  const role = application?.qualification?.type;
  return project.get('status') === 'active' && active(application) && !!application.decidedAt?.isEqual &&
    ['medical','resident','attending'].includes(role) && project.get('eligibleUserTypes')?.includes(role) &&
    Object.hasOwn(projects, project.id) && projects[project.id].some(task => task.tiers?.includes(role));
}

function accessSummary(ref, record, application) {
  const override = currentTierAccess(record, application);
  const {seconds, nanoseconds} = application.decidedAt;
  return {
    tiers: override ? [...override.tiers].reverse() : null,
    visible: !!override?.visible,
    revision: hash(JSON.stringify([ref.path, seconds, nanoseconds, record?.change || null])),
  };
}

async function saveFeedback(db, projects, user, input) {
  const {project,member,revision,visible} = input;
  requireThat(typeof project === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(project) &&
    validId(member) && typeof visible === 'boolean' && typeof revision === 'string' && /^[a-f0-9]{64}$/.test(revision) &&
    Object.keys(input).every(key=>['action','project','member','revision','visible'].includes(key)),
    400, 'Invalid feedback settings.');
  const root = db.collection('projects').doc(project);
  const ref = feedbackRef(root, member);
  const change = ref.collection('changes').doc();
  return db.runTransaction(async tx=>{
    const [grant,profile,study,decision,saved] = await tx.getAll(
      db.collection('projectAdmins').doc(user.uid),db.collection('profiles').doc(user.uid),
      root,root.collection('applications').doc(member),ref);
    requireThat(grant.get('canBrowseSiteMembers') === true && completeAccount(profile.data()) && study.exists);
    const application = decision.data();
    requireThat(tierEditor(projects,study,application),409,'Member access changed. Refresh the profile.');
    const {decidedAt} = application;
    const before = feedbackSummary(ref,saved.data(),decidedAt);
    requireThat(before.revision === revision,409,'Feedback settings changed. Refresh the profile.');
    if (before.visible === visible) return before;
    const setting = {visible,decidedAt,change:change.id};
    const after = feedbackSummary(ref,setting,decidedAt);
    tx.set(ref,setting);
    tx.create(change,{actor:user.uid,before,after,decidedAt,at:timestamp()});
    logModeration(tx,db,user,project,visible ? 'feedbackEnabled' : 'feedbackDisabled',member,change.id);
    return after;
  });
}

async function saveTierAccess(db, projects, user, input) {
  const {project, member, revision, visible = false} = input;
  requireThat(typeof project === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(project) &&
    validId(member) && typeof revision === 'string' && /^[a-f0-9]{64}$/.test(revision) &&
    typeof visible === 'boolean' && !(visible && input.tiers === null) &&
    Object.keys(input).every(key => ['action','project','member','revision','tiers','visible'].includes(key)),
    400, 'Invalid tier change.');
  const tiers = input.tiers === null ? null : checkedMemberTiers(input.tiers);
  const root = db.collection('projects').doc(project);
  const ref = tierAccessRef(root, member);
  const change = ref.collection('changes').doc();
  return db.runTransaction(async tx => {
    const [admin, profile, study, decision, saved] = await tx.getAll(
      db.collection('projectAdmins').doc(user.uid), db.collection('profiles').doc(user.uid),
      root, root.collection('applications').doc(member), ref,
    );
    requireThat(admin.exists && completeAccount(profile.data()) && study.exists);
    const application = decision.data();
    requireThat(tierEditor(projects, study, application), 409, 'Member access changed. Refresh the profile.');
    const before = accessSummary(ref, saved.data(), application);
    requireThat(before.revision === revision, 409, 'Tier settings changed. Refresh the profile.');
    const record = {tiers, visible, decidedAt: application.decidedAt, change: change.id};
    const after = accessSummary(ref, record, application);
    if (before.visible === visible && JSON.stringify(before.tiers) === JSON.stringify(after.tiers)) return before;
    tx.set(ref, record);
    tx.create(change, {before, after, actor:user.uid, decidedAt:record.decidedAt, at:timestamp()});
    logModeration(tx, db, user, project, tiers ? 'memberTiersSet' : 'memberTiersReset', member, change.id);
    return after;
  });
}

// A restricted read model. Profile documents and full-size photos stay owner-only.
export function projectMembers(db, projects = catalog, schedule = contests, clock = Date.now) {
  return async (user, input) => {
    requireThat(user?.email_verified === true && user.email && validId(user.uid));
    if (input.action === 'previewMemberEmail' || input.action === 'sendMemberEmail') {
      const project = input.project;
      requireThat(typeof project === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(project) &&
        Object.hasOwn(projects, project) && projects[project].length === 1, 400, 'Invalid member project.');
      const root = db.collection('projects').doc(project);
      const ref = root.collection('tasks').doc(projects[project][0].id);
      return memberEmail({ db, user, root, ref, clock }, input);
    }
    if (input.action === 'setFeedbackAccess') return saveFeedback(db, projects, user, input);
    if (input.action === 'setTierAccess') return saveTierAccess(db, projects, user, input);
    if (Object.hasOwn(input, 'action')) return moderate(db, user, input, projects, schedule, clock);
    const { project, member, after, portraits } = input;
    const history = Object.hasOwn(input, 'activity');
    const keys = history ? ['project','member','activity','after','from','until'] : ['project','member','after','portraits'];
    requireThat(typeof project === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(project) &&
      Object.keys(input).every(key => keys.includes(key)) &&
      (portraits === undefined || (member === undefined && after === undefined && Array.isArray(portraits) &&
        portraits.length > 0 && portraits.length <= 50 && portraits.every(validId) && new Set(portraits).size === portraits.length)) &&
      (history ? validId(member) : member === undefined || (validId(member) && after === undefined)) &&
      (after === undefined || validId(after)), 400, 'Invalid member request');
    const root = db.collection('projects').doc(project);
    const profiles = db.collection('profiles');
    const applications = root.collection('applications');
    return db.runTransaction(async tx => {
      const [admin, account, study] = await tx.getAll(
        db.collection('projectAdmins').doc(user.uid), profiles.doc(user.uid), root,
      );
      requireThat(admin.exists && completeAccount(account.data()) && study.exists);
      const canSeeActivity = admin.get('canBrowseSiteMembers') === true;
      if (history) requireThat(canSeeActivity);
      const avatar = id => profiles.doc(id).collection('media').doc('avatar');
      async function pictures(ids) {
        if (!ids.length) return [];
        const docs = await tx.getAll(...ids.map(avatar), { fieldMask: ['thumbnail'] });
        return docs.map((doc, i) => ({ id: ids[i], thumbnail: thumbnail(doc) }));
      }
      if (portraits) {
        const records = await tx.getAll(...portraits.map(id => applications.doc(id)), { fieldMask: ['status', 'revokedAt'] });
        return { portraits: await pictures(records.filter(doc => active(doc.data())).map(doc => doc.id)) };
      }
      if (member !== undefined) {
        const application = (await tx.get(applications.doc(member))).data();
        requireThat(active(application), 404, 'Member unavailable');
        if (history) return activityPage(tx, db.collection('activityLog'), input);
        const ref = profiles.doc(member);
        const access = tierEditor(projects, study, application) && tierAccessRef(root, member);
        const feedback = access && canSeeActivity && feedbackRef(root,member);
        const [profile, picture, settings, sharing] = await tx.getAll(ref, avatar(member),
          ...(access ? [access] : []), ...(feedback ? [feedback] : []));
        const [activity] = canSeeActivity ? await tx.getAll(db.collection('memberActivity').doc(member),
          { fieldMask:['lastAt','signedOut'] }) : [];
        const data = profile.data();
        const role = data?.qualification;
        return {
          ...summary(member, data, application),
          ...(access ? {tierAccess:accessSummary(access, settings.data(), application)} : {}),
          ...(feedback ? {feedbackAccess:{
            ...feedbackSummary(feedback,sharing.data(),application.decidedAt),
            tasks:projects[project].map(({id,name})=>({id,name})),
          }} : {}),
          ...(admin.get('canModerateMembers') === true && (await tx.get(db.collection('projectAdmins').doc(member))).exists
            ? { protectedMember:true } : {}),
          ...(canSeeActivity ? recency(data, activity) : {}),
          contests: await memberContests(tx,root,member),
          applicationEmail: text(application.email),
          phone: text(data?.phone),
          country: text(data?.country),
          state: text(data?.state),
          city: text(data?.city),
          specialty: specialtyName(role),
          institutionalEmail: text(role?.email),
          graduationMonth: Number.isInteger(role?.month) ? role.month : null,
          graduationYear: Number.isInteger(role?.year) ? role.year : null,
          approvedRole: text(application.qualification?.type),
          approvedOther: text(application.qualification?.other),
          thumbnail: thumbnail(picture),
        };
      }

      let query = applications.where('status', '==', 'accepted').orderBy(FieldPath.documentId())
        .select('firstName', 'lastName', 'institution', 'qualification.type', 'status', 'revokedAt', 'decidedAt');
      if (after) query = query.startAfter(after);
      const { docs } = await tx.get(query.limit(size + 1));
      const page = docs.slice(0, size).filter(doc => active(doc.data()));
      // Only a task from the server's project catalog may supply member progress.
      // The profile, thumbnail and cross-project directory paths never fetch it.
      const definitions = Object.hasOwn(projects, project) ? projects[project] : [];
      const ref = definitions.length === 1 && root.collection('tasks').doc(definitions[0].id);
      const task = ref && (await tx.get(ref)).data();
      const tracking = !!task && !!evaluateRequirements({ root, ref }, task).results.watchTutorial;
      const mail = tracking && !after && study.get('status') === 'active' &&
        (await tx.get(db.doc('approvalMail/settings'))).data();
      const pageFields = (collection, fieldMask) => page.length ?
        tx.getAll(...page.map(doc => collection.doc(doc.id)), { fieldMask }) : [];
      const [current, avatars, receipts, totals, recent] = await Promise.all([
        pageFields(profiles, ['firstName', 'lastName', 'institution', 'qualification.type', 'qualification.other', 'country',
          ...(canSeeActivity ? ['updatedAt'] : [])]),
        pictures(page.map(doc => doc.id)),
        tracking && pageFields(ref.collection('acknowledgements'), ['requirements']),
        tracking && pageFields(ref.collection('totals'), ['count']),
        canSeeActivity && pageFields(db.collection('memberActivity'), ['lastAt','signedOut']),
      ]);
      return {
        ...(tracking ? { tracking: true } : {}),
        ...(mail?.enabled === true && mail.memberEmailsEnabled === true ? { canEmailMembers: true } : {}),
        members: page.map((doc, i) => {
          const person = { ...summary(doc.id, current[i].data(), doc.data()), ...avatars[i] };
          // The project list only needs the region split. Full location stays in the profile.
          person.inUS = inUS(current[i].get('country'));
          if (canSeeActivity) Object.assign(person, recency(current[i].data(), recent[i]));
          if (tracking) {
            // Use the same valid and grandfathered completions as the review gate.
            // Older reviewers can have votes without a current completion.
            person.onboarded = evaluateRequirements({ root, ref }, task, receipts[i].data()).ready;
            person.reviewed = totals[i].get('count') > 0;
          }
          return person;
        }),
        next: docs.length > size ? docs[size - 1].id : null,
      };
    }, { readOnly: true });
  };
}

// A separate operator-granted capability. Project grants, accepted
// applications and self-approval privileges do not grant site access.
export function siteMembers(db, clock = Date.now) {
  const profiles=db.collection('profiles');
  const activity=db.collection('memberActivity');
  const select=['firstName','lastName','institution','qualification.type','qualification.other',
    'country','state','city','updatedAt'];
  return async (user,input)=>{
    requireThat(user?.email_verified===true && user.email && validId(user.uid));
    const {member,after}=input;
    const history = Object.hasOwn(input, 'activity');
    const presence = input.presence === true;
    const keys = presence ? ['presence','after'] : history ? ['member','activity','after','from','until'] : ['after','member'];
    requireThat(Object.keys(input).every(k=>keys.includes(k)) &&
      (history ? validId(member) : (member===undefined || (validId(member)&&after===undefined))) &&
      (after===undefined||validId(after)), 400,'Invalid directory request');
    return db.runTransaction(async tx=>{
      const [role,account]=await tx.getAll(db.doc('projectAdmins/'+user.uid),profiles.doc(user.uid));
      requireThat(role.get('canBrowseSiteMembers')===true && completeAccount(account.data()));
      if (presence) return onlinePage(tx, activity, after, clock());
      if (history) {
        const [target] = await tx.getAll(profiles.doc(member), {fieldMask:['firstName']});
        requireThat(target.exists, 404, 'Member unavailable');
        return activityPage(tx, db.collection('activityLog'), input);
      }
      let docs;
      if (member) {
        docs=await tx.getAll(profiles.doc(member),{fieldMask:[...select,'qualification.month','qualification.year','qualification.specialty','qualification.specialtyOther']});
        requireThat(docs[0].exists,404,'Member unavailable');
      } else {
        let page=profiles.orderBy(FieldPath.documentId()).select(...select);
        if(after)page=page.startAfter(after);
        docs=(await tx.get(page.limit(size+1))).docs;
      }
      const page=docs.slice(0,size);
      if(!page.length)return {members:[],next:null};
      const [recent,photos]=await Promise.all([
        tx.getAll(...page.map(doc=>activity.doc(doc.id)),{fieldMask:['lastAt','signedOut']}),
        tx.getAll(...page.map(doc=>doc.ref.collection('media').doc('avatar')),{fieldMask:['thumbnail']})
      ]);
      const entries=page.map((doc,i)=>{
        const profile=doc.data();
        return {...summary(doc.id,profile,{}),country:text(profile.country),state:text(profile.state),
          city:text(profile.city),thumbnail:thumbnail(photos[i]),...recency(profile,recent[i])};
      });
      if(member){
        const q=docs[0].data().qualification;
        return {...entries[0],specialty:specialtyName(q),graduationMonth:Number.isInteger(q?.month)?q.month:null,
          graduationYear:Number.isInteger(q?.year)?q.year:null};
      }
      return {members:entries,next:docs.length>size?page.at(-1).id:null};
    },{readOnly:true});
  };
}
