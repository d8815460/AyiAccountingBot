FROM node:20-alpine

WORKDIR /app

# 安裝依賴
COPY package*.json ./
RUN npm install --production

# 複製程式碼
COPY . .

# 預設指令
CMD ["npm", "start"]