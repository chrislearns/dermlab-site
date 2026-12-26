# DermLab projects

Use the projects(db, sdk) factory in account/projects.mjs with the account's modular Firestore SDK and database. Pass the signed-in Firebase user for submissions and decisions. The SDK is for convenience. Firestore checks identity and permissions on every request.

## Records

| Path | Purpose |
| --- | --- |
| projectAdmins/{uid} | Operator-provisioned role. No client can write this document. |
| projects/{id} | Stable lowercase slug, name, description, startDate, optional endDate, open-ended type slug, privacy, lifecycle, intake method, question prompts and timestamps. |
| projects/{id}/reviewers/{uid} | Admin-delegated reviewer for that project. |
| projects/{id}/invitations/{uid} | Admin-issued permission to view an active private project and apply if intake allows. |
| projects/{id}/applications/{uid} | Profile and form snapshot, submission time, status, decision and revocation metadata. An accepted record is the membership. |

Create an admin only through a trusted operator after matching a verified Firebase Auth UID. Remove the admin document to end that role. Reviewer and invitation records are independent of membership. Remove each applicable grant when offboarding someone. Never put applicant data, reviewer lists, secrets or private research material in the project description. Keep specialized study data in separately secured collections. Membership grants no photo access.

## Shared details

Under Account → Admin → Home, use New project or expand a project and select Edit project.
The shared editor requires a name, description and start date. Leave the end date empty for an
ongoing study. Store calendar days as Firestore timestamps at midnight UTC. A null endDate
means no scheduled end. Same-day projects are valid. Dates are descriptive and never open
recruitment or change access. Older records missing a start date show Unscheduled until edited.

New drafts use an independent UUID and a default type of general. Editing details keeps the
project ID, type, questions, privacy, application method and status intact. Extend the shared
form and schedule presentation in account/project-details.mjs, the SDK in account/projects.mjs,
the Firestore field allowlist and both test suites together. Keep task-specific fields separate.

## Workflow

1. An admin calls create({ id, name, description, startDate, endDate, type, questions }). New projects are private drafts with closed intake. Type is a short slug, so adding a research category needs no migration. Supply zero to six prompts of up to 300 characters. Each configured prompt requires a nonblank text answer of up to 3,000 characters.
2. Assign reviewers with assignReviewer(id, uid). Use invite(id, uid) for private or restricted recruitment. Give the invitee the project ID separately. There is no automated email.
3. Use update(id, changes) to activate the project. Public means discoverable to verified accounts. Private projects require an invitation to apply even when the method is apply. The invite_only method requires an invitation even on a public project. Closed intake blocks submissions while letting reviewers finish pending decisions on active projects. Draft or archived projects block decisions and ordinary discovery.
4. Use discover() for active public projects and get(id) for a direct lookup. Call apply(id, user, displayedQuestions, answers) after profile completion. Firestore verifies the profile, email and exact displayed prompts against current records. Reviewers see the snapshot only. Profile edits do not rewrite past submissions.
5. Call applications(id, 'pending') for the review queue. Use decide(id, uid, reviewer, 'accepted', attempt) or 'rejected'. Self-review and overwriting completed decisions are denied. Use applications(id, 'accepted') for the roster. Call revoke(id, uid, reviewer) to end membership while preserving the decision. Cancel a separate invitation with cancelInvite if private visibility should end too.
6. Rejected applicants can immediately apply again while eligible. The same batch must save an exact immutable copy under applications/{uid}/history/{attempt} and increment the attempt number. Read history(id, uid) for earlier decisions. Pass the displayed attempt number when deciding to avoid reviewing a superseded submission. Pending, accepted and revoked records cannot be resubmitted.
7. Use getApplication(id, uid) to read an individual outcome. List queries return up to 50 documents. Pass the last document snapshot as the final cursor argument to request another page. Each applicant writes a separate document, so submissions never contend on a shared counter or roster.

## Release

Run the emulator tests described in TESTING.md. The main-branch pipeline requires both checks before publishing Firestore rules. It verifies the live source against Git and stops on unexpected changes. Revert via a tested pull request. The Firestore release identity cannot create admin or project data. Provision those as data operations using a trusted account, with create-only preconditions.
