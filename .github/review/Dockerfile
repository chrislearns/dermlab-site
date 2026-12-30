FROM node:22-bookworm-slim AS dependencies
WORKDIR /srv
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force

FROM dependencies AS mail
COPY approval-mail.mjs mail-template.mjs rejection-copy.mjs batch-mail.mjs nudge-mail.mjs mail-worker.mjs requirements.mjs ./
RUN node --input-type=module -e "await import('./mail-worker.mjs')"
USER node
CMD ["node", "mail-worker.mjs"]

FROM dependencies AS review
COPY server.mjs mail-events.mjs mail-template.mjs rejection-copy.mjs announcements.mjs activity.mjs feedback.mjs messages.mjs message-common.mjs group-messages.mjs project-notices.mjs members.mjs moderation.mjs invites.mjs leaderboards.mjs competitions.mjs profile-photos.mjs requirements.mjs batches.mjs specialties.mjs review.mjs policy.mjs reports.mjs process-map.mjs inspection.mjs images.mjs manifest.json captions.mjs captions.json ./
RUN node --input-type=module -e "await import('./server.mjs')"
USER node
CMD ["node", "server.mjs"]
