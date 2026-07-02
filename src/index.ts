import bolt from "@slack/bolt";
import { config } from "./config.js";
import { initNotion } from "./notion.js";
import { registerSlackHandlers, sendDailyPrompt, sendDM } from "./slack.js";
import { runThemeJob } from "./themes.js";
import { startSchedulers } from "./scheduler.js";

const { App, LogLevel } = bolt;

async function main(): Promise<void> {
  const app = new App({
    token: config.slackBotToken,
    appToken: config.slackAppToken,
    socketMode: true,
    logLevel: LogLevel.INFO,
  });

  registerSlackHandlers(app);
  await initNotion();

  startSchedulers({
    onDailyPrompt: () => sendDailyPrompt(app),
    onThemeJob: async () => {
      const summary = await runThemeJob();
      await sendDM(app, summary);
    },
  });

  await app.start();
  console.log("⚡ Daily Gratitude bot is running (Socket Mode)");
}

main().catch((error) => {
  console.error("Fatal startup error:", error);
  process.exit(1);
});
