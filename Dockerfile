# Living Berlin: one Node process serves the API and the built web app.
# The GTFS timetable index is built at runtime (first boot, then weekly) in a child process, so the image stays small.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vitest.config.ts ./
COPY shared shared
COPY server server
COPY tools tools
COPY tests tests
COPY web web
COPY cf cf
RUN npm run build && npm test && npm prune --omit=dev

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 DATA_DIR=/data NODE_OPTIONS=--max-old-space-size=384
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY shared shared
COPY server server
COPY tools tools
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8787
CMD ["node", "--import", "tsx", "server/src/main.ts"]
