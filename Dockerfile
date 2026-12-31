FROM node:20
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY index.html ./
COPY server.js ./
EXPOSE 3001
CMD ["node", "server.js"]
