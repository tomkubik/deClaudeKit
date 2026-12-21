FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json tsconfig.json ./
COPY rules ./rules
COPY src ./src

RUN npm ci --omit=optional && npm run build

ENV DECLAUDE_HOST=0.0.0.0
ENV DECLAUDE_PORT=8080
ENV DECLAUDE_MODE=block

EXPOSE 8080

ENTRYPOINT ["node", "dist/cli.js", "proxy"]
