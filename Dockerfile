FROM node:20-alpine

WORKDIR /app

# 安裝依賴
COPY package*.json ./
RUN npm install --production

# 複製程式碼
COPY . .

# 告訴 Back4App 這個 container 會用 3000 port
EXPOSE 3000

# 預設指令
CMD ["npm", "start"]