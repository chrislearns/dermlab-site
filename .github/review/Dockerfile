FROM node:22-bookworm-slim
WORKDIR /srv
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY server.mjs members.mjs invites.mjs leaderboards.mjs competitions.mjs profile-photos.mjs requirements.mjs batches.mjs review.mjs policy.mjs reports.mjs inspection.mjs images.mjs manifest.json ./
RUN node --input-type=module -e "await import('./server.mjs')"
USER node
CMD ["node", "server.mjs"]
