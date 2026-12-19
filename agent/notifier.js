require("dotenv").config();

/**
 * Sends a real-time alert via Telegram Bot API to one or more comma-separated
 * chat IDs if configured, and always logs a structured alert banner to the console.
 */
async function sendAlert({ level, title, message }) {
  const timestamp = new Date().toISOString();
  const formatted = `[${timestamp}] [${level}] ${title}\n${message}`;

  console.log("\n==========================================");
  console.log(formatted);
  console.log("==========================================\n");

  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatIds = (process.env.TELEGRAM_CHAT_ID || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

  if (!token || chatIds.length === 0) {
    console.log("(Telegram credentials not set in agent/.env — logged locally only)");
    return { delivered: false, mode: "console" };
  }

  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  const results = [];

  for (const chatId of chatIds) {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: `🚨 *${title}* [${level}]\n\n${message}`,
        parse_mode: "Markdown",
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      console.error(`Telegram API error for chat ${chatId} (${response.status}): ${errText}`);
      results.push({ chatId, ok: false, error: errText });
    } else {
      results.push({ chatId, ok: true });
    }
  }

  const deliveredCount = results.filter((r) => r.ok).length;
  return {
    delivered: deliveredCount > 0,
    mode: "telegram",
    deliveredCount,
    totalRecipients: chatIds.length,
    results,
  };
}

module.exports = { sendAlert };