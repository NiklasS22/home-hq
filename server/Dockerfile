FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY seed ./seed
ENV NODE_ENV=production PORT=3001 WORKSPACE_DIR=/workspace DATA_DIR=/data
USER node
EXPOSE 3001
CMD ["node", "src/index.js"]
