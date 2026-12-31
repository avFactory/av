# لوحة رقابة الذهب (قراءة فقط): بدون اعتمادات npm، تعمل خلف بوابة التطبيق على الشبكة الداخلية فقط
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /control
COPY package.json server.mjs ./
COPY public ./public
USER node
EXPOSE 8704
CMD ["node", "server.mjs"]
