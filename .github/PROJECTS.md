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

## Direct messages

Open **Messages** from any signed-in page. The unread count appears in the header and browser tab, including within the review tutorial and pause screen. Public pages wait for an authorized Firestore signal before displaying the control. Opening Messages pauses the tutorial video and hides the photo while preserving the current review draft. Select **New message** to choose a project and another current member or admin. The picker and active conversation show full names. The server sorts the project by first name, last name and a stable identifier before paging. Search covers the whole approved roster, including admins. Inbox previews retain the last initial. Conversations are per project and pair. Each person can block contact from the other across all projects. Previous conversations remain readable by their participants when a project closes or a membership ends. Sending requires current access for both people.

The review API verifies the presenting account for every POST to `/messages` and resolves membership in Firestore. There is no administrative inbox access. Text and receipts are stored server-side. Operators with database access can read them. Keep patient data out of messages. No message text goes into activity events, URLs, browser storage or emails.

The client watches its own `messageSignals/{uid}` for unread totals and a refresh version. Only the service accesses its inbox subcollection, `directThreads` and entries, `directBlocks` and `messageLimits`. Each send commits the entry, both inbox rows and notifications together. Retrying an unconfirmed send reuses the same request ID. The service caps text at 1,600 UTF-16 code units and 30 sends per minute per sender.

**Sent** confirms storage. In either Member or Admin view, current admins see **Unread** or the first read date and time on their outgoing direct messages in active conversations. Their group messages show **Read by** starting at zero. The site operator with the directory grant also sees the latest outgoing message’s status in each inbox row. Opening a preview never marks a message as read. Ordinary senders receive no read timestamps, reader counts or opening signals. The service checks privileges again on each page and send retry. Opening an announcement for the first time refreshes the sending admin’s count without adding an unread badge.

With the site directory grant, hover over **Read** or a heart in your conversations to see the names. On a phone, tap **Read** or the number beside the heart. Tap the heart itself to change your reaction. Only the sender can look up readers. The service checks access again on each lookup and omits the names of group participants who left, lost access or blocked contact. The names only appear while the list is open.

### Group chats

Project admins can open **Messages → New group chat**, choose one project, and select people by name or add groups such as **Residents**. Each selection adds people once. Uncheck anyone to remove them. **Next** shows the exact names for review. Enter a group name and first message, then choose **Create group and send**. The chat includes 3 to 240 people counting the creator. Everyone included can see the participants’ names and reply. Open the people count to see the list or leave the conversation. To change the audience, start a new chat. New members never inherit a previous conversation. Announcements remain one-way.

The API checks project access, current membership and blocks before sending. It binds an invitation to the participant’s approval or admin appointment. Only participants can read a group via the app, including admins. Each person has an independent unread count. Admin senders alone see **Read by** counts for their own messages. Leaving removes the inbox entry and its unread count. Group messages stay in the app. Activity events record the action and project without message content or the roster.

### Admin email nudges

The sending admin sees the nudge status next to the message, separately from in-app read receipts. **Queued** means DermLab has the request. **Sent** means the provider accepted it. **Delivered** requires a verified delivery event. A delay can later resolve to delivery or failure. **Skipped** means the reminder no longer qualified when the worker checked it. Only a change signal reaches the client directly. The authenticated conversation API resolves the current status for past and new reminders without exposing email addresses or provider logs.

Choose **Email nudge** beside your latest unread outgoing message, then confirm **Send email nudge**. Only project admins have this control. Template 4 sends a generic reminder with an **Open messages** button linked to `https://dermlab.ai/messages/`. Signing in returns to the inbox. Opening the inbox leaves individual messages unread.

The API checks current access and writes a private `messageNudges/{id}` receipt with one request per message and one per recipient per hour. A creation-only Firestore trigger routes those receipts to `/nudge-event` on the existing internal mail worker. The task for `/nudge-send` carries just the receipt ID. The worker checks eligibility again, including the sender's admin grant, blocking, expiry after 24 hours and whether the message has already been read. The existing verified-address lookup, quota, idempotency and email log apply. Enable `approvalMail/settings.messageNudgesEnabled` only after deploying the API, worker and trigger. Clearing the flag suppresses pending nudges.

## Review process map

In **Manage photo reviews**, choose **View process map**. The directly-follows graph shows consecutive steps on the current decision path for each released photo, including waiting photos in open, paused and completed batches. Overview percentages use all released photos. Choose a tier to see ordered votes as a percentage of the photos that entered it. Select a node or transition label to inspect its counts and observed paths. The next-step breakdown uses the selected group as its denominator.

This admin-only view reads a consistent snapshot on demand. It excludes credit-only arrivals, undone votes, and invalidated decisions. The API returns aggregate path frequencies without reviewer identities, photos, captions or comments. A bounded in-memory cache reuses counts for unchanged queue pages. Use **Refresh** to request a new snapshot.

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

In the admin overview, expand a project and choose **View members**. The project landing page offers the same action. Choose a user type above the onboarding diagram to see that group’s counts and members. The filter uses the current profile type, falling back to the application if needed. Select **All user types** to clear it. You can combine it with a stage in the diagram or a search by name, role or institution. The same filter is available in the restricted site directory. Choose a member to open their profile. The Accepted tab also offers thumbnails and **View profile** for admins. The application email and approved role come from the accepted record. Editing a profile does not change the approved role.

Select **US**, **Non-US** or **Unknown** in **View members** or the restricted site directory. The filter uses the profile country. Missing or unrecognized countries appear under **Unknown**. The project list receives only the US grouping. Combine location with user type to update the onboarding diagram, then select a stage or search within the results. **All locations** clears the location filter.

The authenticated `/project-members` handler checks the calling account, admin grant and the selected project's accepted memberships on each read. It returns up to 40 summaries per page, or a batch of thumbnails for up to 50 accepted rows. Only the individual member response includes contact details. The owner keeps direct access to the profile and original image. Application reviewers do not inherit admin profile access.

Profiles require a phone number in international format. The local country picker accepts a national number or a complete number with a country code. Existing members can add it to the prefilled account form without re-signing a current agreement. Validation checks number format and does not confirm possession by SMS. Keep phone numbers out of applications, proposals and public records.

The browser bundle in account/libphonenumber.mjs uses libphonenumber-js 1.13.19 with full metadata and the adjacent license notices. The entry exports parsePhoneNumberFromString as parse, getCountries and getCountryCallingCode from libphonenumber-js/max. Build with esbuild 0.28.2 for browser ESM and target ES2021. Refresh the numbering metadata when maintaining the form.

## Derm1M contributor maps

The project landing page includes the January 1, 2027 snapshot below the project details. Choose **United States** or **Worldwide** and select the map to open the original poster. The counts include each person with at least one credited review once. Puerto Rico appears separately in both views.

The two public PNG files contain only regional totals. There is no live profile lookup. When refreshing the snapshot, update both dated assets, the headings and descriptions in `contributorMaps` in `account/discovery.mjs`, and the matching browser tests together. The previews use the center map area of the 3200 × 2200 posters. Boundary data comes from the 2017 U.S. Census Bureau and Natural Earth v4.1.0 via us-atlas and world-atlas. See `assets/atlas-LICENSE.txt`.

## Review leaderboards

An approved reviewer sees the active contest on the project page. Desktop starts with 25 eligible reviewers. On a phone, tap the top three to expand the standings. Scroll inside the leaderboard and choose **Load more** for up to 25 additional reviewers at a time. Each page rechecks access and eligibility. If standings change between pages, the browser refreshes the displayed rows together. Signed-out previews remain limited to 25 anonymized entries. A **You** chip identifies your own row. If you fall below the first 25, the expanded list includes up to two neighbors on each side of you. The heading gives the inclusive end date. The first Derm1M contest runs from December 1, 2026 through January 31, 2027 in Eastern time. Members see first names, last initials, thumbnails or initials, scores and shared ranks. They cannot use the board to open other members' profiles.

In the admin project view, choose **Leaderboard settings** to edit the prize and select trophy ranks. A trophy is a visual award. Open a ranked profile or use **View members** to exclude a member from both the leaderboard and prize, or to restore eligibility. Both operations preserve project access and review counts. Admin changes use revision checks and record the actor, time and change in that period's private history. Admins can access previous periods when the member view moves on.

An excluded reviewer with validated points sees a private row where their score fits. It has no rank, crown, trophy or gift. Other viewers never receive that comparison. The row does not take a place in the top 25 or change the ranks of eligible reviewers, including ties.

### Scoring and scheduling

The timestamp of the decision that finalized the photo determines the competition period. An open photo adds to the reviewer's private pending count. Each active credit uses its answer’s rate when the photo reaches a final decision. This includes late votes. If a decision is undone, points return to pending until a new final decision. A decision outside a scheduled contest adds no contest points. Undo removes credit. A same-tier overturn removes the points for that photo, even if the vote also has a higher-tier overturn. A higher-tier change alone preserves credit. A correction can restore it. Personal totals and adjudication records are independent. Equal scores share a rank. The system does not select a prize recipient in a tie.

In **Admin → Manage leaderboard**, set one to ten winners and a prize for each winner. Trophy positions are separate. The asterisk and info button beside the prize open the same disclaimer on the card and in the expanded phone view. DermLab may withhold a prize in extenuating circumstances or offer a gift card when shipping costs or other logistics make delivery impractical. The calendar uses Eastern time, including daylight saving transitions. The end day is inclusive. Schedule future periods before their first day. They can be edited or cancelled until they start. Current start dates and past settings are locked. An admin can change the current end date through today without moving existing points. No two competitions for the same task can overlap. The calendar preserves each competition's stable ID across edits, preventing a reset of scores or exclusions.

**Eligibility** lists approved members, including people who have no points. Excluding or restoring a member affects only the selected competition. Use **History** to review past rankings. Scores still reflect corrections and approved membership. Each update checks authorization and the revision before writing its own audit event. Public and direct client reads of the scoring records are disabled.

The first Derm1M period defaults to 10 points per eligible photo. Under **Manage leaderboard → Edit settings**, **Points for Unsure** defaults to the ordinary rate and accepts a whole number from 0 to 1,000,000. A zero keeps the vote in the review record and removes its point value. The same-tier deduction stays separate. When scoring rates differ, the green points chip explains both parts. The pending estimate uses the current rates. Finalization applies the rates of the period in which the decision occurred. Saving a change recalculates the entire competition, including public scores and private comparisons. A nonpositive score leaves the ranked list. Stored review counts and accuracy stay unchanged.

Each photo ledger stores the subset of credited reviewers who chose Unsure. Older ledgers fill that subset in bounded transactions by looking up the original credit bucket and active Unsure votes. Normal visits advance one page. Opening the manager completes any remaining pages before allowing a different rate. The cursor and all counter updates commit together. The existing rates apply until the complete index is ready.

The initial server schedule supplies the first period until the first calendar edit. Authorized reads advance transactional cursors through new votes and undo events. They recalculate only affected photos from the ledger.

Members see their own pending points. Other members and visitors see only validated scores. The pending count follows open photos into the next period and is never added to a closed period simply because of the vote date.

The Admin leaderboard shows full names with chips below them. The current competition shows pending estimates for each displayed reviewer. For approved members who have yet to rank or are excluded, use **Manage leaderboard → Current → Eligibility**. The API checks admin access and reads just the pending counts for that page. Past results and scheduled competitions omit pending estimates.

Use **Chips** next to **Monthly Leaderboard** to show or hide pending points, accuracy, online status, prize icons, the You label and your own earned and deducted points. The compact and expanded views share preferences for the signed-in admin and project on this browser. Display changes leave scoring, eligibility and member views unchanged.

### Personal invite links

Choose **Invite a friend** on the project page or in the pending points dialog. One shareable link per member and project opens the application page, showing the inviter's first name and last initial. It grants no access. Only active public or unlisted projects taking applications can resolve links from approved members. The project must still pass its normal eligibility checks.

**View invites** in the admin project view lists link opens, referred applications and their current approval status. Each page load counts once, including repeat visits. The referral is saved with the first application. Opening a link alone doesn't identify the visitor in the report. No email is sent.

## Profile and admin notices

Country is required independently of the phone prefix. A US location also requires a state, district or territory. City is optional. Leaving the US clears the old state. Only the account and an authorized project admin opening an approved member profile see those fields. They are omitted from shared standings and application records. Existing members complete missing fields without re-signing the current agreement.

A red badge leads admins from the project switch through the application queue. The count excludes an application the admin cannot decide themselves. It refreshes on return, after decisions and every 45 seconds while the page is visible. Queries are limited to 50 entries and show the count as a lower bound at that threshold.

Admin-only release alerts appear at 90% of distinct photos with an active review, and separately at 90% resolved or beyond Tier 1. The indicators follow live state, so an undo or new release can clear them. Admins in member mode see a notification dot on the Admin switch. The admin project page and review dashboard show the details. A completed set is ready for the next manual release. Confirm each release by its ID.

**Review activity** combines open, paused and completed batches. **All-time reviews** counts each submitted vote once across all reviewers and tiers for the task. It includes late, undone and invalidated votes. A retry adds nothing, while a new answer after an undo counts as another submission. Practice answers and photo views do not count.

The summary and photo browser cover all released photos, while the full inventory count includes the unreleased remainder. The status buttons open the combined photo browser. Photos, notes and histories keep their own batch and slot. Only open batches drive live release alerts and the Resolve cases link. Use **Manage released batches** to pause or resume one batch without changing the summary.

## Applicant status

Creating a profile does not create a project application. The applicant reviews their data and chooses **Submit application**. Show the receipt only after the write succeeds or a server read confirms a pending application with a complete qualification. Use the recorded submission time. People with an incomplete earlier attempt still see the update action.

The project page puts the receipt above the description. While the receipt is open, one listener watches that applicant’s document. A confirmed decision reloads the project and its permissions. Cached and uncommitted changes cannot grant access. Leaving the page or changing accounts removes the listener. The **My projects** list reads the status on each visit.

## Visibility and discovery

The homepage introduces current research at #projects. Its directory link opens /projects/. That same page shows personal activity and accessible projects for signed-in members. Draft and archived records are excluded from discovery. The application method is independent of visibility.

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
5. Call applications(id, 'pending') for the review queue. Use decide(id, uid, reviewer, 'accepted', attempt) for approval. Include the displayed email details when rejecting an application. Self-review is denied by default. Completed decisions cannot be overwritten. Use applications(id, 'accepted') for the roster. An authorized operator can end membership from the member’s profile. See the project membership controls below.
6. Rejected applicants can immediately apply again while eligible. The same batch must save an exact immutable copy under applications/{uid}/history/{attempt} and increment the attempt number. Read history(id, uid) for earlier decisions. Pass the displayed attempt number when deciding to avoid reviewing a superseded submission. A pending legacy record without a qualification or required graduation month can also be updated once using this same history transaction. The new attempt stays pending. Accepted, revoked and current pending records cannot be resubmitted.
7. Use getApplication(id, uid) to read an individual outcome. List queries return up to 50 documents. Pass the last document snapshot as the final cursor argument to request another page. Each applicant writes a separate document, so submissions never contend on a shared counter or roster.

## Release

Run the emulator tests described in TESTING.md. The main-branch pipeline requires all three checks before publishing Firestore rules. It verifies the live source against Git and stops on unexpected changes. Revert via a tested pull request. The Firestore release identity cannot create admin or project data. Provision those as data operations using a trusted account, with create-only preconditions.

## Reviewing applications

Admins can open Account → Admin → Home, expand any project and choose **Review applications**.
Assigned reviewers can open their active project in **My projects** and choose the same action.
The queue opens on Pending. Expand an applicant to read their submitted profile, answers and any earlier attempts.
Choose **Accept** and confirm, or choose **Reject** to open the email editor. Enter up to 600 characters of plain text for the applicant. Leave the reason blank to send the standard decision without a reason. Review the recipient, message and project before choosing **Reject & email**. Cancel discards the draft. A saved rejection records the request for delivery. Refresh after a conflict before making a new decision.
Accepted, Rejected and Revoked show current outcomes. Earlier attempts stay attached to the current application.
Closing intake leaves decisions available on active projects. Approval grants project membership only.

Self-approval is an operator-only boolean on the verified user's existing projectAdmins document. Only an explicit canApproveOwnApplications value of true permits accepting one's own pending application on an active project. The standard confirmation, audit fields and attempt checks still apply. This grants no self-rejection or self-revocation. Remove the field or set it to false to disable the exception. Profile edits and assignment records cannot change it.

## Qualification and consent

The verified login and institutional address are separate. Check affiliation before accepting a member. Attending physicians provide an institutional address. Residents, medical students and undergraduates also supply their expected graduation month and year. Other requires a short role description. Every recruiting project names its eligible user types. Derm1M permits medical students, residents and attending physicians.

The application records the role submitted at that attempt. Changing a profile cannot promote a member. An operator must review role changes before granting a new tier. Keep signed pages immutable. The profile stores the latest accepted version and server timestamp. An upgrade atomically copies the previous receipt into profiles/{uid}/agreementHistory/{version} and records a new signature. An older version blocks entry at sign-in and at the review service. For each revision add a numbered document, update the checkbox, agreement.mjs, currentAgreement() and the review authorization check together, then run the migration tests.

Technical and research contributors use their verified sign-in email. An independent applicant needs an additional, recorded check of experience and project eligibility before acceptance. Clinical review eligibility stays separate.

## Collaboration proposals

The homepage links to `/account/#propose`. Signed-in contributors with a complete profile can send a title and short message to administrators. The title and timestamp live in `collaborationProposals/{id}`. The private submission document holds the profile snapshot, verified contact and message. Firestore requires both documents in the same write. Administrators open individual proposals from Admin Home. Each administrator has a separate unread count and read receipts. **Mark as unread** clears only the current admin's receipt, closes the proposal and updates a private timestamp at `projectAdmins/{uid}/proposalInbox/lastUnread` in the same write. That timestamp keeps the count current on other devices even if an older proposal is marked unread. Opening a proposal again marks it read after the submission loads.

The Admin switch on the personal home page combines unread proposals with applications awaiting that admin's decision. On project pages, Home identifies unread proposals and Admin shows that project's applications. Manage photo reviews and Resolve cases show only the cases available for admin review in open batches. A separate red dot signals release work.

## Review prerequisites

Set the task’s `tutorialUrl` to its private, content-addressed MP4 under `tutorials/{project}/{task}/{sha256}.mp4`. The attachment automatically requires full playback. The service verifies the bytes and reads the movie runtime. A new video requires a new viewing. A new batch reuses the same completion. Old acknowledgments alone cannot establish viewing.

`requirements.mjs` evaluates each task rule against server-owned evidence in the review transaction. Add future rules to the registry and the task’s `reviewRequirements` map. Unknown rules block review. Rule setup and progress are separate from pinned consensus policy.

The player measures continuously played ranges and pauses when hidden. The service accepts bounded checkpoints from one active session per account, task and video. It enforces elapsed time at up to 2× playback. The final checkpoint writes a dated receipt with the video hash, duration and rule revision. These checks establish playback progress. They cannot prove attention. Admin browsing remains separate from adjudication.

## Profile photos

Signup and Edit profile share the same picker. A name-based monogram stays available when no photo is selected. Choosing a file creates a local preview. The browser submits it after the profile and current agreement have been saved. A failed upload can be retried independently.

The authenticated `/profile-photo` handler accepts JPEG, PNG and WebP files up to 10 MiB and 50 megapixels. It validates the image, preserves the original in the dedicated profile bucket and produces a 256 × 256 WebP thumbnail without embedded camera metadata. The original can contain location or other metadata. The normal account UI reads the thumbnail from `profiles/{uid}/media/avatar`. The signed-in owner can explicitly download the original.

The runtime needs object access restricted to `originals/v1/` in the separate profile bucket with public access prevention enabled. The service derives object names from the verified identity and a new version ID. Replacement and deletion check the previous version in a transaction. Failed storage cleanup is tracked under `profiles/{uid}/photoCleanup` and retried on subsequent photo changes. Keep photo content and references out of applications, proposals, project listings and clinical storage.

## Permanent project links

Share https://dermlab.ai/derm1m-review for the unlisted project. It opens https://dermlab.ai/projects/derm1m-review/. The review link lives under that project at review/?task=relevance. Sign-in, agreement and profile settings remain under /account/. Old account bookmarks still resolve, including personal invitations. Invitations keep their code in the fragment so a link preview cannot create an open by fetching the page. An invitation never grants membership.

Only register projects with approved public preview details in account/project-routes.mjs. A new project works immediately through /projects/?project={id} without publishing private metadata. The directory, registered project pages and review page are generated from the shared account and review templates so direct links and reloads work on static hosting. Run node .github/project-links.mjs whenever the templates or registry change. Commit the generated pages. Run node .github/project-links.mjs --check to verify them and assemble the deployment. Keep old aliases when changing destinations.

The project card uses the public website artwork and typography. Render it locally with node .github/project-card.mjs after installing Playwright and Chromium. Keep participant information, invite codes and dataset photos out of metadata and share artwork.

## Project approval mail

Application decisions still commit directly under the existing Firestore rules. A failed email cannot roll back the decision. No browser can write an email job, configure the sender, or access its receipts. The public review service has no sender route or key.

The release workflow builds the separate `mail` container on every pull request. Only a protected push with the repository variable `DERMLAB_MAIL_WORKER=true` deploys it. This switch controls code deployment. Sending also requires the following configuration.

- Use the private Cloud Run service `dermlab-approval-mail` in us-central1 with internal ingress and IAM authentication. Its dedicated runtime needs Firestore document get/create/update and transaction permissions, Firebase Auth user lookup, enqueue on the approvals queue, access to the one sending secret, and permission to attach the queue caller. Give it no bucket access.
- Use the Firestore event type `google.cloud.firestore.document.v1.updated`, database `(default)` in nam5 and path pattern `projects/{project}/applications/{uid}`. Route events to `/event` as the dedicated trigger identity. Grant the trigger Eventarc receive and invocation of this service.
- Use the regional `dermlab-approvals` Cloud Tasks queue with one dispatch per second, one concurrent task and bounded retries. The task uses the trigger identity and the service origin as its audience. Verify both endpoints reject external traffic.
- Verify the domain with the sender. Keep the domain-scoped, sending-only API key in Secret Manager as `dermlab-approval-mail`. Never put an API key in the repo, a deployment variable or a test fixture.
- After verification, activate with the server-only document `approvalMail/settings`, setting `enabled` to true and `since` to the server activation timestamp. Old decisions are excluded. Setting `enabled` to false suppresses new and waiting notices. Pause the queue and trigger first if waiting notices must be retained.

Private receipts use a digest of project, account, attempt and decision. A submitted receipt means the provider accepted the request. Use its provider ID in the sender dashboard to check delivery or bounce. Check the dashboard before any manual intervention on a `check-receipt` outcome. After an ambiguous network failure the worker stops automatic retries before the provider's 24-hour deduplication window ends. Throttled messages wait for capacity within the configured task retention period.

## Rejection emails

A project admin or assigned application reviewer can reject a pending attempt on an active project. Firestore saves the decision and its `rejectionEmail` together. Template 3 accepts the current project name and a plain-text reason. The applicant and authorized application reviewers can read the reason on that attempt. Reapplication archives it and starts a clean attempt. Only the applicant’s verified sign-in address matching the application receives the notice. The shared template copy lives in `.github/review/rejection-copy.mjs`. Use `node .github/project-links.mjs` to refresh the browser copy.

The existing application update trigger, private sender and queue handle both decisions. After the worker, rules and release are verified, set `approvalMail/settings.rejectionSince` to the server activation time, preserving all other fields. An email rejection requires an enabled sender and an active timestamp. Earlier decisions never trigger catch-up mail. Queued jobs identify the project, account, decision and attempt. Each dispatch checks the account, current application and decision time again, so a new application suppresses an outdated rejection. Template 3 shares the normal quota and delivery log. The reason stays out of job payloads, activity events and email subjects.

## Batch announcement emails

Admins who can release a batch can choose **Preview batch email** on the batch release page. Select an open release, review the message and recipient count, then confirm **Send** or cancel. Releasing photos and opening the preview never send mail. If the roster or message changes before confirmation, refresh the preview. Each batch allows one announcement. Reopen **Batch email status** to check how many messages are waiting, submitted to the provider, skipped, failed or need verification.

The audience includes approved project members, project admins and application reviewers. The preview counts unique accounts. At dispatch the worker checks the release, eligibility and verified sign-in address again. It skips inaccessible accounts and duplicate addresses. Each delivery goes to one address. Approval and announcement emails share the same sending limits. The preview warns when the queue may need to wait. The email log records batch announcements under template 2.

Use the Eventarc trigger `dermlab-batch-announcements` in nam5 with event type `google.cloud.firestore.document.v1.created`, database `(default)` and document pattern `projects/{project}/tasks/{task}/batchAnnouncements/{batch}/pages/{page}`. Use the same trigger identity and private service as approval mail, with destination `/batch-event` in us-central1. The worker reads the confirmed roster pages and queues named tasks on `dermlab-approvals` for `/batch-send`. It requires no new access to list members. Verify the deployed review service, private sender and trigger before enabling `batchAnnouncementsEnabled` on `approvalMail/settings`. Both this flag and `enabled` must be true. Disabling the batch flag alone suppresses pending announcements and leaves approval emails enabled.

## Email a member group

Under **Admin → View members**, choose a stage or ribbon in the onboarding chart. Search, role, location and online filters narrow the selection. **Email selected members** uses the visible list across all loaded pages. With no filters, **Email all members** includes every approved member. Expand the recipient count to check names. Enter a subject and message, preview the email, then confirm the send. Closing the composer discards the local draft.

The project admin and active membership checks run again at confirmation. If an approval or selected milestone changed, refresh the list before trying again. The sender rechecks approval, milestones and the admin grant before each delivery. It skips disabled accounts and unverified or duplicate addresses. Other filters describe the selection when the editor opened. The message uses template 5 and the standard project link. Each draft can queue once, with up to 3,000 recipients and the existing shared sending limits.

Group emails reuse the private announcement trigger with separate `members-<digest>` document IDs. They never consume a batch announcement. After verifying both deployments and the existing trigger, set only `approvalMail/settings.memberEmailsEnabled` to true. Turning this off suppresses pending group emails independently of other notices. The main `enabled` switch still applies.

## Review controls

The browser downloads up to two encrypted previews while a reviewer works. Before unlocking one, the service checks the live assignment, access, tier, remaining capacity and vote sequence. It checks batches in groups of eight and skips those with no matching work. Earlier releases win within the same tier. Higher eligible tiers and unfinished corrections retain priority. If a preview has gone stale, the service tries another eligible photo. Only anonymous availability data is cached across reviewers.

The review page labels each assignment with its actual tier when the reviewer has multiple eligible tiers. An approved reviewer who is also an administrator can narrow automatic routing to an eligible tier or to fresh or confirmation work in Tier 1. Fresh means zero active votes. Confirmation includes all other open Tier 1 photos. A switch releases unmatched ordinary assignments without submitting an answer. A served image remains restricted to the original tier. Admin adjudication is separate.

The number beside the tier includes the current photo and counts only that reviewer’s remaining work in the whole tier across open releases. Admin Fresh and Confirmation controls narrow the next assignment only. The count excludes answered photos, photos already served to this person in a different tier and photos with no free slot for them. The server checks a live displayed assignment and calculates the total using private routing pages plus that reviewer’s history. It caches only tier and availability data and reads changed pages on subsequent counts. The browser updates the count after each vote and refreshes it every 20 seconds, on a tier change or on undo. A failed count cannot block photo review.

Undo checks the last ten reviews in the current task and mode in reverse order across releases. A later action permanently locks the earlier answer, including after a later undo. Each correction gets a new assignment and links the new answer to the reversed vote. Task totals contain private, bounded pointers for this purpose. The browser keeps the existing five-photo in-memory history. The reviewer can undo from any queue, which returns routing to Auto.

## Physician profiles

Resident and attending profiles require a specialty. The options include specialty and subspecialty categories from [ABMS](https://abms.org/member-boards/specialty-subspecialty-certificates/), [ACGME residency programs](https://www.acgme.org/specialties) and common combined training paths. These are self-reported profile details. They do not grant review eligibility. Edit the canonical list in `.github/review/specialties.mjs` and run `node .github/project-links.mjs` to regenerate the browser module and rule checks. Custom specialties belong only with Other. Earlier applications remain intact.

## Admin progress and project activity

Tier 1 opens a breakdown by number of active votes. The server counts the indexed first-tier steps of each released policy version. Each step corresponds to one vote depth. Unreleased photos do not contribute. No answers are returned.

Only the existing operator grant `canBrowseSiteMembers` enables project activity sorting and the site-wide activity log in a project profile. Each log request also checks that the member is still approved in that project. Admin status alone does not include this grant.

## Contributions order

The admin contribution report defaults to the newest votes first. Admins can select oldest first. Both directions sort by the original server timestamp with the document ID as a tie-breaker. The cursor is a vote ID scoped to the current task. Date filters use the selected local days, including the start and excluding midnight after the end date.

The Firestore collection-scope indexes for `votes` pair each of `active`, `uid`, `batch`, `outcome`, `sameTier` and `higherTier` ascending with separate `at` ascending and descending indexes. Firestore can merge the six indexes for each direction. Keep the implicit document ID in the same direction as the timestamp.

## Browsing a member’s activity

Open **Admin → All members**, choose a member and select **Activity history**. The site directory grant is required on every request, including page changes. Only operator accounts with an explicit `canBrowseSiteMembers` grant can read history through the existing `/site-members` service. Direct browser reads of the underlying log stay blocked.

Events appear newest first, 30 per page. The date filter covers midnight to midnight in the viewer’s time zone. Verified sign-ins are separate from restored sessions. Browser activity describes what the client reported. Review events record the action and whether the reviewer added a comment. The response omits comment text, selections, photos, credentials and contact data. Viewing history records an operator action. Any period before logging began has no entries.

Each new entry includes an estimated device category from that request's browser headers. **Computer** covers laptops and desktops. **iPhone** and **Android** identify those platforms. **Other** covers remaining or unrecognized devices. **Unknown** marks entries without a recorded category. Desktop browsing modes can mask the actual device. The activity log stores only the category and uses it for display. Access to device information requires the same directory grant as the rest of the history.

Use collection-scope indexes on `activityLog` for `uid ASC, at DESC` and `uid ASC, action ASC, at DESC`. The implicit descending document ID breaks ties. Filters apply before pagination. The cursor must belong to the same member and match the active filters.

## Online status

**Admin → All members** and **View members** show a green badge and a count for operators with `canBrowseSiteMembers`. Select the count to filter the directory. The badge estimates recent activity anywhere on DermLab. An account appears online after signed-in activity in the past two minutes. The open directory refreshes every 30 seconds while visible. Leaving the site can take a little over two minutes to register. A sign-out request clears the indicator until the next activity.

The existing `memberActivity` document stores the latest server timestamp. Regular actions and votes already update it. The browser can also report a single presence signal per minute during foreground interaction or tutorial playback. This signal carries no text, keys, positions or client timestamp and creates no event in the history. Polls query only the recent window, require the directory grant on each page and do not keep the operator online.

Project admins see online dots in their leaderboard view and Messages. **Manage leaderboard → Edit settings → Show online status to project members** is off by default. While enabled for an active competition, approved members see dots on that leaderboard and in that project's inbox, contact picker and conversations. Neither guests nor people blocked in either direction see peer status. The leaderboard checks the displayed rows on refresh. Messages checks up to 20 visible contacts every 30 seconds while open. These views receive only a yes or no for each eligible person. Activity timestamps and history remain restricted to the site directory permission.

## Private review feedback

On an approved reviewer's profile under **View members**, choose **Review feedback → View photos**. The site directory permission is required to browse another person's feedback or use **Share with this member**. Sharing starts off and applies to that member's historical and future finalized same-tier overturns in this project. Each change has a private audit entry and is bound to the approval being edited. A fresh approval starts with sharing off.

Once enabled, an eligible member who has met current tutorial requirements can open **View my feedback** below their own contribution totals on the project page. Members see their original vote alongside the result of the tier where they cast it. The API uses the recorded tier for each photo regardless of current assignments. It excludes later decisions, higher-tier flags and vote sequences. Only same-tier overturns appear in personal history, including when another tier ultimately agrees with the original vote. The operator retains the full anonymous vote sequence.

The three overturn filters show finalized overturns, newest first. Operators can also choose **All photos**, **Marked Yes**, **Marked No** or **Marked Unsure**. These use the selected reviewer's own answer and include pending reviews. Credit-only answers appear separately from the deciding sequence. The viewer omits withdrawn and invalidated votes. Only operators can view paused batches. Each tier shows its own final result beside the votes when the review policy produced one. A result sent for sampling remains visible even if another tier later changes the decision. Ties and escalations without a verdict have no final label.

In the operator's feedback viewer, **Photo** and **List** share filters, order and selected examples. Sort by the time the person voted, newest or oldest first. A list row opens the corresponding photo. Checkboxes add finalized examples to a draft. Listing decisions requests no image bytes.

Opening feedback has no effect on assignments, votes or points. The API checks the approval, sharing grant, decision path and photo version again before delivering each protected image. Turning off full history blocks new requests for the full history. Open comparisons recheck access every 30 seconds and clear the image when the tab is hidden. The answer filters use two collection-scope Firestore indexes on `votes` with `uid ASC, active ASC, answer ASC` followed by `at DESC` or `at ASC`. The document ID uses the same direction as the timestamp.

### Sending selected reviews

In **View photos**, choose **Add to message** on up to 20 finalized examples for that member, including agreements and Unsure votes. Pending photos and paused batches cannot be shared. Selections persist across filters and pages until the viewer closes. **Message** opens a private draft. Tap a row to preview it, remove individual rows, edit the note and choose **Send**. The draft stays in memory. Nothing is sent by selecting photos or opening a preview.

This message grants access only to the selected decisions. Full history stays independent. In **Messages**, the sender can choose **Stop sharing** and confirm to revoke that message's photos. The note remains in the conversation. The message stores references to vote versions, bound to the current approval. Opening or fetching a photo rechecks both participants, the operator grant, project access, blocking, training, the original decision and batch availability. Corrections and invalidations remove stale examples. Email nudges remain separate and never include the photos.

In a received message, **View photos** opens a practice set containing only the attached examples that are still available. The viewer uses the task's review prompt, Yes, No and Unsure buttons, keyboard shortcuts and swipes. After a choice it compares the original vote, the practice answer and the result from the recipient’s tier. If that tier made no decision, the result reads **No decision**. This applies to earlier messages as well. Practice answers stay in memory until the viewer closes. They do not change votes, accuracy, points or assignments. **Done** returns to the conversation. The sender still sees the original comparison on their side.

## Managing review tiers

In **Admin → View members**, open an accepted reviewer's profile and choose **Edit tiers**. All project admins can select one or more of Tiers 1, 2 and 3. **Save tiers** replaces role-based routing for that member across the project's current and future batches. **Restore defaults** returns control to each batch's role settings. Existing votes, points, original qualifications and application decisions stay intact.

**Show tiers to member** starts off. Turning it on displays the assigned tiers on the member's project page and the current tier with the remaining count during review. Hidden settings omit these indicators. Higher-tier photos still include their eligible caption and earlier feedback. A member may infer the tier from the content.

The server stores each setting and its change history under the project's private memberTierAccess collection. Every edit checks the admin grant, the current approval and the revision the editor saw. A new acceptance does not inherit a previous exception. Reviewer controls never grant adjudication, skip prerequisites or allow a second look at a photo in a different tier. An active assignment outside the new selection cannot be downloaded, voted on or undone.

## Project membership controls

Open **Admin → View members**, choose the member and scroll to **Project membership**. Both actions require a reason and confirmation. Each request checks the separate server-managed \`canModerateMembers\` grant on the operator’s existing \`projectAdmins\` record. Project reviewers and the site directory grant alone confer no moderation authority. Self-targeting and changes to other administrators are blocked. Browser writes to revoke membership are disabled.

- **Remove from project** revokes that project's membership, invitation and application-review assignment. The account, original decision, prior votes and other projects remain intact. The member drops out of the eligible standings.
- **Invalidate votes** previews the number of active contributions across project tasks and batches. It leaves access unchanged. For a removed reviewer, open **Review applications → Revoked → Manage votes**. New votes after confirmation fall outside the correction.
- Leave the profile open until the result appears. If interrupted, return to the same controls and choose **Resume invalidation**. Confirmed pages commit independently and retries cannot count a page twice. The server keeps the reason, actor, target, cutoff and progress in private project \`memberActions\` records. A private \`memberModeration\` document points to an unfinished job.

For each affected photo, replay the remaining votes in order under the original batch policy. Incompatible later votes keep credit but leave the decision. A photo that loses consensus returns to review. The batch stays paused if already paused. A previously completed batch can reopen. Corrections update exclusions, totals, pending credit and contest scores in the same transaction as the vote changes. Original actions remain available for audit. In review activity, choose **Undone or invalidated**. Decision details remain hidden until resolution.
