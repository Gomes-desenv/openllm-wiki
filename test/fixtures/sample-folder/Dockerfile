FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
EXPOSE 8787
CMD ["node", "--experimental-strip-types", "src/app.ts"]
