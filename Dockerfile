FROM node:22-slim
WORKDIR /app
COPY package.json ./
RUN npm install
RUN chmod 777 /app
