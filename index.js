require('dotenv').config();
const http = require('http'); // 新增這行
const TelegramBot = require('node-telegram-bot-api');
const Parse = require('parse/node');

// === 1. 驗證環境變數 ===
const {
  TG_BOT_TOKEN,
  PARSE_APP_ID,
  PARSE_JS_KEY,
  PARSE_MASTER_KEY,
  PARSE_SERVER_URL,
} = process.env;

if (!TG_BOT_TOKEN) {
  console.error('❌ TG_BOT_TOKEN is not set in .env');
  process.exit(1);
}
if (!PARSE_APP_ID || !PARSE_JS_KEY || !PARSE_SERVER_URL || !PARSE_MASTER_KEY) {
  console.error('❌ Parse env vars (APP_ID / JS_KEY / MASTER_KEY / SERVER_URL) are not set in .env');
  process.exit(1);
}

// === 2. 初始化 Parse (Back4App) ===
Parse.initialize(PARSE_APP_ID, PARSE_JS_KEY, PARSE_MASTER_KEY);
Parse.serverURL = PARSE_SERVER_URL;

// 定義幾個 Class (TeleUser / Chat / Transaction)
const TeleUser = Parse.Object.extend('TeleUser');
const Chat = Parse.Object.extend('Chat');
const Transaction = Parse.Object.extend('Transaction');

// === 3. 初始化 Telegram Bot (用 polling，開發方便) ===
const bot = new TelegramBot(TG_BOT_TOKEN, { polling: true });

console.log('✅ Telegram accounting bot started (polling)...');

// === 啟動一個簡單 HTTP server，給 Back4App 健康檢查用 ===
const PORT = process.env.PORT || 3000;

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('OK\n');
});

server.listen(PORT, () => {
  console.log(`🌐 Health check server listening on port ${PORT}`);
});

// === 4. Helper: 取得或建立 User ===
async function findOrCreateUser(from) {
  const telegramId = String(from.id);

  const query = new Parse.Query(TeleUser);
  query.equalTo('telegramId', telegramId);
  let user = await query.first({ useMasterKey: true });

  if (!user) {
    user = new TeleUser();
    user.set('telegramId', telegramId);
  }

  user.set('firstName', from.first_name || '');
  user.set('lastName', from.last_name || '');
  user.set('username', from.username || '');
  user.set('languageCode', from.language_code || '');

  await user.save(null, { useMasterKey: true });
  return user;
}

// === 5. Helper: 取得或建立 Chat (一個 chat id 一筆) ===
async function findOrCreateChat(chatObj, ownerUser) {
  const chatId = String(chatObj.id);

  const query = new Parse.Query(Chat);
  query.equalTo('chatId', chatId);
  let chat = await query.first({ useMasterKey: true });

  if (!chat) {
    chat = new Chat();
    chat.set('chatId', chatId);
    chat.set('type', chatObj.type);
    chat.set('title', chatObj.title || '');
    chat.set('owner', ownerUser);
  } else {
    // 更新可能變動的資訊
    chat.set('type', chatObj.type);
    if (chatObj.title) chat.set('title', chatObj.title);
  }

  await chat.save(null, { useMasterKey: true });
  return chat;
}

// === 6. 解析記帳文字：例如 "-120 午餐" / "+5000 薪水" ===
function parseTransactionText(text) {
  // 格式： [+-]? 數字(可小數) + 空白 + 備註（可空）
  // 例： "-120 午餐" / "+5000 薪水" / "120 晚餐"
  const regex = /^([+-]?)(\d+(\.\d{1,2})?)\s*(.*)$/;
  const match = text.match(regex);
  if (!match) return null;

  const signSymbol = match[1] || ''; // + / - / ''
  const amountStr = match[2];
  const note = (match[4] || '').trim();

  const rawAmount = parseFloat(amountStr);
  if (isNaN(rawAmount) || rawAmount <= 0) return null;

  let type = 'expense'; // 預設支出
  if (signSymbol === '+') type = 'income';
  if (signSymbol === '-') type = 'expense';

  return {
    amount: rawAmount,
    type,
    note,
  };
}

// === 7. 計算今天總支出（你也可以把收入拆開計算） ===
async function calcTodayTotals(chat) {
  const now = new Date();

  // 用 UTC 算今天的時間範圍（簡單做法）
  const start = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    0, 0, 0, 0
  ));
  const end = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
    0, 0, 0, 0
  ));

  const q = new Parse.Query(Transaction);
  q.equalTo('chat', chat);
  q.greaterThanOrEqualTo('occurredAt', start);
  q.lessThan('occurredAt', end);
  q.limit(1000); // 簡單處理，足夠大部分使用情境

  const results = await q.find({ useMasterKey: true });

  let expenseTotal = 0;
  let incomeTotal = 0;

  for (const t of results) {
    const amount = t.get('amount') || 0;
    const type = t.get('type') || 'expense';
    if (type === 'expense') expenseTotal += amount;
    if (type === 'income') incomeTotal += amount;
  }

  return { expenseTotal, incomeTotal, count: results.length };
}

// === 8. /start 指令 ===
bot.onText(/^\/start/, async (msg) => {
  const chatId = msg.chat.id;

  try {
    const user = await findOrCreateUser(msg.from);
    const chat = await findOrCreateChat(msg.chat, user);

    const text =
      '嗨，我是記帳小幫手 🤖\n\n' +
      '你可以用這樣的方式記帳：\n' +
      '  -120 午餐\n' +
      '  +5000 薪水\n\n' +
      '指令說明：\n' +
      '  /today  查看今天收支統計\n\n' +
      '現在就試試輸入 "-120 午餐" 吧！';

    await bot.sendMessage(chatId, text);
    console.log(`[/start] user=${user.get('telegramId')} chat=${chat.get('chatId')}`);
  } catch (err) {
    console.error('Error in /start:', err);
    await bot.sendMessage(chatId, '發生錯誤，等等再試一次 QQ');
  }
});

// === 9. /today 指令：看今天總收支 ===
bot.onText(/^\/today/, async (msg) => {
  const chatId = msg.chat.id;

  try {
    const user = await findOrCreateUser(msg.from);
    const chat = await findOrCreateChat(msg.chat, user);

    const { expenseTotal, incomeTotal, count } = await calcTodayTotals(chat);

    const text =
      `📅 今天記帳統計：\n\n` +
      `筆數：${count} 筆\n` +
      `收入：${incomeTotal} 元\n` +
      `支出：${expenseTotal} 元\n` +
      `結餘：${incomeTotal - expenseTotal} 元`;

    await bot.sendMessage(chatId, text);
  } catch (err) {
    console.error('Error in /today:', err);
    await bot.sendMessage(chatId, '查詢失敗，等等再試一次 QQ');
  }
});

// === 10. 一般訊息：嘗試當作記帳 ===
bot.on('message', async (msg) => {
  const chatId = msg.chat.id;
  const text = (msg.text || '').trim();

  // 已經被指令處理過的就略過
  if (!text || text.startsWith('/')) {
    return;
  }

  try {
    const user = await findOrCreateUser(msg.from);
    const chat = await findOrCreateChat(msg.chat, user);

    const parsed = parseTransactionText(text);
    if (!parsed) {
      // 如果看不懂，就給用法提示
      await bot.sendMessage(
        chatId,
        '看不太懂這筆記帳，可以用這種格式喔：\n  -120 午餐\n  +5000 薪水'
      );
      return;
    }

    // 建立 Transaction
    const t = new Transaction();
    t.set('chat', chat);
    t.set('user', user);
    t.set('amount', parsed.amount);
    t.set('type', parsed.type); // 'expense' or 'income'
    t.set('note', parsed.note);
    t.set('occurredAt', new Date(msg.date * 1000)); // Telegram 的 date 是秒
    t.set('messageId', msg.message_id);

    await t.save(null, { useMasterKey: true });

    const { expenseTotal } = await calcTodayTotals(chat);

    const replyText =
      `已記錄：${parsed.type === 'expense' ? '支出' : '收入'} ${parsed.amount} 元\n` +
      (parsed.note ? `備註：${parsed.note}\n` : '') +
      `今天累計支出：${expenseTotal} 元`;

    await bot.sendMessage(chatId, replyText);
  } catch (err) {
    console.error('Error in message handler:', err);
    await bot.sendMessage(chatId, '記帳時發生錯誤，等等再試一次 QQ');
  }
});
