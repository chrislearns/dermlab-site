# DermLab projects

Use the projects(db, sdk) factory in account/projects.mjs with the account's modular Firestore SDK and database. Pass the signed-in Firebase user for submissions and decisions. The SDK is for convenience. Firestore checks identity and permissions on every request.

## Records

| Path | Purpose |
| --- | --- |
| projectAdmins/{uid} | Operator-provisioned role. No client can write this document. |
| projects/{id} | Stable lowercase slug, name, optional synopsis, description, startDate, optional endDate, open-ended type slug, privacy, lifecycle, intake method, question prompts and timestamps. |
| projects/{id}/reviewers/{uid} | Admin-delegated reviewer for that project. |
| projects/{id}/invitations/{uid} | Admin-issued permission to view an active private project and apply if intake allows. |
| profiles/{uid}/projectApplications/{id} | Owner-only pointer with the submitted project name. |
| profiles/{uid}/projectInvitations/{id}, profiles/{uid}/projectReviews/{id} | Owner-only assignment pointers with no project content. |
| projects/{id}/applications/{uid} | Profile and form snapshot, submission time, status, decision and revocation metadata. An accepted record is the membership. |

Create an admin only through a trusted operator after matching a verified Firebase Auth UID. Remove the admin document to end that role. Reviewer and invitation records are independent of membership. Remove each applicable grant when offboarding someone. Never put applicant data, reviewer lists, secrets or private research material in the project description. Keep specialized study data in separately secured collections. The photo service checks current membership, the approved tier, the agreement and a single live assignment before serving a preview.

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

Use the synopsis for one sentence of up to 180 characters. Cards fall back to the description if it is absent or empty. Discovery searches both fields. The synopsis uses inline Markdown and the description uses block Markdown. Both keep the original source for editing. Cards preserve the project link and render resource labels without nested links. The detail page supports HTTPS links and images from the site's public /assets/ folder. Never add private photo URLs or access tokens to these fields. Raw HTML stays text.

The renderer uses the lexer from marked 18.4.4, vendored from the npm package's lib/marked.esm.js as account/marked.mjs with its license. Keep the rendering allowlist in account/markdown.mjs when updating the dependency.

## Profile roles and project eligibility

Research and engineering roles use a verified account email. These contributors and people who
choose Other may select Independent as their affiliation. Medical and student roles retain their
institutional email requirements and trainees still provide their graduation month and year.

Project admins opt into each application role. For Derm1M, only medical students, residents and
attending physicians can apply. Editing a profile does not revise the approved application or
grant any clinical permission.

## Project members and phone numbers

In the admin overview, expand a project and choose **View members**. The project landing page offers the same action. Search by name, role or institution and choose a member to open the current profile. The Accepted tab also offers thumbnails and **View profile** for admins. The application email and approved role come from the accepted record. Editing a profile does not change the approved role.

The authenticated `/project-members` handler checks the calling account, admin grant and the selected project's accepted memberships on each read. It returns up to 40 summaries per page, or a batch of thumbnails for up to 50 accepted rows. Only the individual member response includes contact details. The owner keeps direct access to the profile and original image. Application reviewers do not inherit admin profile access.

Profiles require a phone number in international format. The local country picker accepts a national number or a complete number with a country code. Existing members can add it to the prefilled account form without re-signing a current agreement. Validation checks number format and does not confirm possession by SMS. Keep phone numbers out of applications, proposals and public records.

The browser bundle in account/libphonenumber.mjs uses libphonenumber-js 1.13.19 with full metadata and the adjacent license notices. The entry exports parsePhoneNumberFromString as parse, getCountries and getCountryCallingCode from libphonenumber-js/max. Build with esbuild 0.28.2 for browser ESM and target ES2021. Refresh the numbering metadata when maintaining the form.

## Review leaderboards

An approved reviewer sees the active contest on the project page. Desktop shows up to ten people. On a phone, tap the first three to see the rest. The heading gives the inclusive end date. The first Derm1M contest runs from December 1, 2026 through January 31, 2027 in Eastern time. Members see first names, last initials, thumbnails or initials, scores and shared ranks. They cannot use the board to open other members' profiles.

In the admin project view, choose **Leaderboard settings** to edit the prize and select trophy ranks. A trophy is a visual award. Open a ranked profile or use **View members** to exclude a member from both the leaderboard and prize, or to restore eligibility. Both operations preserve project access and review counts. Admin changes use revision checks and record the actor, time and change in that period's private history. Admins can access previous periods when the member view moves on.

### Scoring and scheduling

The timestamp of the decision that finalized the photo determines the competition period. An open photo adds to the reviewer's private pending count. All active credits including Unsure and late credits qualify when the photo reaches a final decision. If a decision is undone, points return to pending until a new final decision. A decision outside a scheduled contest adds no contest points. Undo removes credit. A same-tier overturn removes one point, even if the vote also has a higher-tier overturn. A higher-tier change alone preserves credit. A correction can restore it. Personal totals and adjudication records are independent. Equal scores share a rank. The system does not select a prize recipient in a tie.

Before a new contest starts, add nonoverlapping periods to the server schedule in `.github/review/leaderboards.mjs` and publish through the normal release process. Specify the project, task, first midnight, exclusive midnight after the last day, prize and trophy ranks. Include the applicable UTC offset at each boundary. Keep previous ranges for admin lookup. Each period has its own scores, settings, audit events and exclusions. Authorized reads advance two transactional cursors through new reviews and undo events. They recalculate only the affected photos from the authoritative ledger. An admin can still see corrected results for photos finalized during a closed contest. No client has direct access to the underlying ledger or counters.

A member's + count covers their own pending credits across contests. Only the validated score is shared. The pending count follows open photos into the next period and is never added to a closed period simply because of the vote date.

### Personal invite links

Choose **Invite a friend** on the project page or in the pending points dialog. One shareable link per member and project opens the application page, showing the inviter's first name and last initial. It grants no access. Only active public or unlisted projects taking applications can resolve links from approved members. The project must still pass its normal eligibility checks.

**View invites** in the admin project view lists link opens, referred applications and their current approval status. Each page load counts once, including repeat visits. The referral is saved with the first application. Opening a link alone doesn't identify the visitor in the report. No email is sent.

## Applicant status

Creating a profile does not create a project application. The applicant reviews their data and chooses **Submit application**. Show the receipt only after the write succeeds or a server read confirms a pending application with a complete qualification. Use the recorded submission time. People with an incomplete earlier attempt still see the update action.

The project page puts the receipt above the description. While the receipt is open, one listener watches that applicant’s document. A confirmed decision reloads the project and its permissions. Cached and uncommitted changes cannot grant access. Leaving the page or changing accounts removes the listener. The **My projects** list reads the status on each visit.

## Visibility and discovery

The homepage introduces current research at #projects. Its directory link opens /account/#projects. Each active project has a stable page at /account/#project/{id}. The account home shows personal activity and accessible projects. Draft and archived records are excluded from discovery. The application method is independent of visibility.

| Editor label | Stored privacy | Audience for active projects |
| --- | --- | --- |
| Private | private | Invited users, accepted members and authorized staff |
| Signed-in users | public | Verified accounts, preserving the original stored value |
| Unlisted | unlisted | Anyone with the project link, plus the signed-in directory |
| Anyone | anyone | Visitors and signed-in users |

Anyone and Unlisted make every field on the project document readable by direct link, including question prompts. Only Anyone appears in the signed-out directory. An unlisted address can be shared or guessed. Keep confidential information in separate protected documents. No audience grants permission to read another person's application. Applying always requires verified identity and a completed profile.

Create and remove assignments using the SDK methods. Application creation and assignment changes atomically write the corresponding account pointer. Each read rechecks the canonical project and application documents. Pointers confer no roles. For existing installations, backfill preexisting applications and assignments before relying on personal history. There were none in DermLab at rollout.

Search matches terms across accessible project names, descriptions and types. Firestore returns at most 50 records per query. Search runs locally over the visible catalog. Move to a permission-filtered search index if catalog size warrants it.

## Workflow

1. An admin calls create({ id, name, description, startDate, endDate, type, questions }). New projects are private drafts with closed intake. Type is a short slug, so adding a research category needs no migration. Supply zero to six prompts of up to 300 characters. Each configured prompt requires a nonblank text answer of up to 3,000 characters.
2. Assign reviewers with assignReviewer(id, uid). Use invite(id, uid) for private or restricted recruitment. Give the invitee the project ID separately. There is no automated email.
3. Use update(id, changes) to activate the project. The public value means discoverable to verified accounts. Only anyone allows anonymous discovery. Private projects require an invitation to apply even when the method is apply. The invite_only method requires an invitation even on a public project. Closed intake blocks submissions while letting reviewers finish pending decisions on active projects. Draft or archived projects block decisions and ordinary discovery.
4. Use discover() for signed-in discovery, discover(undefined, false) for anonymous discovery and get(id) for a direct lookup. Call apply(id, user, displayedQuestions, answers) after profile completion. Firestore verifies the profile, email and exact displayed prompts against current records. Reviewers see the snapshot only. Profile edits do not rewrite past submissions.
5. Call applications(id, 'pending') for the review queue. Use decide(id, uid, reviewer, 'accepted', attempt) or 'rejected'. Self-review is denied by default. Completed decisions cannot be overwritten. Use applications(id, 'accepted') for the roster. Call revoke(id, uid, reviewer) to end membership while preserving the decision. Cancel a separate invitation with cancelInvite if private visibility should end too.
6. Rejected applicants can immediately apply again while eligible. The same batch must save an exact immutable copy under applications/{uid}/history/{attempt} and increment the attempt number. Read history(id, uid) for earlier decisions. Pass the displayed attempt number when deciding to avoid reviewing a superseded submission. A pending legacy record without a qualification or required graduation month can also be updated once using this same history transaction. The new attempt stays pending. Accepted, revoked and current pending records cannot be resubmitted.
7. Use getApplication(id, uid) to read an individual outcome. List queries return up to 50 documents. Pass the last document snapshot as the final cursor argument to request another page. Each applicant writes a separate document, so submissions never contend on a shared counter or roster.

## Release

Run the emulator tests described in TESTING.md. The main-branch pipeline requires all three checks before publishing Firestore rules. It verifies the live source against Git and stops on unexpected changes. Revert via a tested pull request. The Firestore release identity cannot create admin or project data. Provision those as data operations using a trusted account, with create-only preconditions.

## Reviewing applications

Admins can open Account → Admin → Home, expand any project and choose **Review applications**.
Assigned reviewers can open their active project in **My projects** and choose the same action.
The queue opens on Pending. Expand an applicant to read their submitted profile, answers and any earlier attempts.
Choose Accept or Reject, verify the applicant and project, then confirm. Refresh after a conflict before making a new decision.
Accepted, Rejected and Revoked show current outcomes. Earlier attempts stay attached to the current application.
Closing intake leaves decisions available on active projects. Approval grants project membership only.

Self-approval is an operator-only boolean on the verified user's existing projectAdmins document. Only an explicit canApproveOwnApplications value of true permits accepting one's own pending application on an active project. The standard confirmation, audit fields and attempt checks still apply. This grants no self-rejection or self-revocation. Remove the field or set it to false to disable the exception. Profile edits and assignment records cannot change it.

## Qualification and consent

The verified login and institutional address are separate. Check affiliation before accepting a member. Attending physicians provide an institutional address. Residents, medical students and undergraduates also supply their expected graduation month and year. Other requires a short role description. Every recruiting project names its eligible user types. Derm1M permits medical students, residents and attending physicians.

The application records the role submitted at that attempt. Changing a profile cannot promote a member. An operator must review role changes before granting a new tier. Keep signed pages immutable. The profile stores the latest accepted version and server timestamp. An upgrade atomically copies the previous receipt into profiles/{uid}/agreementHistory/{version} and records a new signature. An older version blocks entry at sign-in and at the review service. For each revision add a numbered document, update the checkbox, agreement.mjs, currentAgreement() and the review authorization check together, then run the migration tests.

Technical and research contributors use their verified sign-in email. An independent applicant needs an additional, recorded check of experience and project eligibility before acceptance. Clinical review eligibility stays separate.

## Collaboration proposals

The homepage links to `/account/#propose`. Signed-in contributors with a complete profile can send a title and short message to administrators. The title and timestamp live in `collaborationProposals/{id}`. The private submission document holds the profile snapshot, verified contact and message. Firestore requires both documents in the same write. Administrators open individual proposals from Admin Home. Each administrator has a separate unread count and read receipts.

## Review prerequisites

Set the task’s `tutorialUrl` to its private, content-addressed MP4 under `tutorials/{project}/{task}/{sha256}.mp4`. The attachment automatically requires full playback. The service verifies the bytes and reads the movie runtime. A new video requires a new viewing. A new batch reuses the same completion. Old acknowledgments alone cannot establish viewing.

`requirements.mjs` evaluates each task rule against server-owned evidence in the review transaction. Add future rules to the registry and the task’s `reviewRequirements` map. Unknown rules block review. Rule setup and progress are separate from pinned consensus policy.

The player measures continuously played ranges and pauses when hidden. The service accepts bounded checkpoints from one active session per account, task and video. It enforces elapsed time at up to 2× playback. The final checkpoint writes a dated receipt with the video hash, duration and rule revision. These checks establish playback progress. They cannot prove attention. Admin browsing remains separate from adjudication.

## Profile photos

Signup and Edit profile share the same picker. A name-based monogram stays available when no photo is selected. Choosing a file creates a local preview. The browser submits it after the profile and current agreement have been saved. A failed upload can be retried independently.

The authenticated `/profile-photo` handler accepts JPEG, PNG and WebP files up to 10 MiB and 50 megapixels. It validates the image, preserves the original in the dedicated profile bucket and produces a 256 × 256 WebP thumbnail without embedded camera metadata. The original can contain location or other metadata. The normal account UI reads the thumbnail from `profiles/{uid}/media/avatar`. The signed-in owner can explicitly download the original.

The runtime needs object access restricted to `originals/v1/` in the separate profile bucket with public access prevention enabled. The service derives object names from the verified identity and a new version ID. Replacement and deletion check the previous version in a transaction. Failed storage cleanup is tracked under `profiles/{uid}/photoCleanup` and retried on subsequent photo changes. Keep photo content and references out of applications, proposals, project listings and clinical storage.

## Permanent project links

Share https://dermlab.ai/derm1m-review for the unlisted project. Keep this slug when changing the internal account route. Update the destination or slug mapping in `.github/project-links.mjs`, run `node .github/project-links.mjs`, and commit the generated directories. The release check compares the generated files and copies them into the hosting build. Only the configured destination is used. Opening a link never grants membership or changes the project directory.
