# Production image: API (and optionally the ingestion worker) for any container host.
# Two stages: the first compiles TypeScript with dev dependencies, the second contains only
# runtime dependencies and the compiled code.

FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM node:22-slim
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY web ./web
# Uploaded files are written here; the app runs as the unprivileged "node" user.
RUN mkdir -p uploads && chown node:node uploads
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD node -e "fetch('http://localhost:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Apply pending migrations, then start. The same image runs the separate worker with
# CMD ["node", "dist/worker.js"].
CMD ["npm", "run", "start:prod"]
