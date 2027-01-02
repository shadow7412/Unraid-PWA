# Root build context lets broker reuse the same audited XML parser, without
# mounting backend data or exposing raw templates over HTTP.
FROM node:22-alpine AS parser
WORKDIR /src
COPY backend/package*.json ./
RUN npm ci --ignore-scripts
COPY backend/tsconfig.json ./
COPY backend/src/management/templatePatch.ts ./src/management/templatePatch.ts
RUN node ./node_modules/typescript/bin/tsc -p tsconfig.json

FROM node:22-alpine
WORKDIR /app
COPY terminal/package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY terminal/server.mjs terminal/ssh-settings.mjs terminal/template-editor.mjs terminal/template-host.py ./
COPY --from=parser /src/dist/management/templatePatch.js ./
COPY --from=parser /src/node_modules/saxes ./node_modules/saxes
COPY --from=parser /src/node_modules/xmlchars ./node_modules/xmlchars
USER node
EXPOSE 3002
CMD ["node", "server.mjs"]
