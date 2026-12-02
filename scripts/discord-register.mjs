// Registers SCALVS.ai's /ask command with Discord (run once, and again if the command changes).
//   DISCORD_APPLICATION_ID=... DISCORD_BOT_TOKEN=... node scripts/discord-register.mjs [guild id]
// With a guild id the command appears in that server at once; without, globally (can take up to an hour).
// The bot token is only needed here, never by the Worker. Nothing is printed from the token.
import { COMMAND_DEF } from '../api/discord-bot.js';

const app = process.env.DISCORD_APPLICATION_ID;
const token = process.env.DISCORD_BOT_TOKEN;
const guild = process.argv[2];
if (!/^\d{5,25}$/.test(app || '') || !token || (guild && !/^\d{5,25}$/.test(guild))) {
  console.error('Set DISCORD_APPLICATION_ID and DISCORD_BOT_TOKEN; the optional argument is a numeric guild id.');
  process.exit(1);
}
const url = `https://discord.com/api/v10/applications/${app}${guild ? `/guilds/${guild}` : ''}/commands`;
const res = await fetch(url, {
  method: 'PUT',
  headers: { 'content-type': 'application/json', authorization: `Bot ${token}` },
  body: JSON.stringify([COMMAND_DEF]),
});
if (!res.ok) {
  console.error(`Discord answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  process.exit(1);
}
console.log(`Registered /${COMMAND_DEF.name} ${guild ? `in guild ${guild}` : 'globally'}.`);
