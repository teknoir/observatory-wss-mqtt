FROM node:22-slim

WORKDIR /usr/src/app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

COPY --chown=node:node . .

ENV NODE_ENV=production
USER node

EXPOSE 8080 8081

# Run the application
CMD ["node", "index.js"]


