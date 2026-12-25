FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY server.mjs ssh-settings.mjs ./
USER node
EXPOSE 3002
CMD ["node", "server.mjs"]
