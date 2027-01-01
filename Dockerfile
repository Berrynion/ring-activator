FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# 只复制运行所需代码；products.json（含 watchSecret）不打进镜像，
# 在云应用里通过 PRODUCTS_B64 / PRODUCTS_JSON / PRODUCTS_FILE 注入或挂载。
COPY server.js db.js models.js afdian-link.js afdian-api.js afdian-orders.js afdian-products.json ./
COPY public ./public

RUN mkdir -p /app/data

ENV HOST=0.0.0.0 \
    PORT=3000 \
    RING_DATA_DIR=/app/data

EXPOSE 3000
CMD ["node", "--expose-gc", "server.js"]
