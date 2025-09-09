import 'dotenv/config';
import { Client, GatewayIntentBits, Partials, REST, Routes, EmbedBuilder } from 'discord.js';
import Gamedig from 'gamedig';

const {
  DISCORD_TOKEN,
  GUILD_ID,
  STATUS_CHANNEL_ID,
  ARK_HOST,
  ARK_QUERY_PORT,
  UPDATE_SECONDS = '60',
  RENAME_CHANNEL = 'false',
} = process.env;

const client = new Client({
  intents: [GatewayIntentBits.Guilds],
  partials: [Partials.Channel],
});

const commands = [
  {
    name: 'ark',
    description: 'Query ARK: Survival Ascended server status',
    options: [
      { name: 'host', description: 'Server host/IP (optional)', type: 3, required: false },
      { name: 'port', description: 'Query port UDP (optional)', type: 4, required: false },
    ],
  },
];

async function registerCommands() {
  const rest = new REST({ version: '10' }).setToken(DISCORD_TOKEN);
  const appId = client.application?.id ?? (await client.application?.fetch(), client.application.id);
  if (GUILD_ID) {
    await rest.put(Routes.applicationGuildCommands(appId, GUILD_ID), { body: commands });
  } else {
    await rest.put(Routes.applicationCommands(appId), { body: commands });
  }
  console.log('Slash commands registered.');
}

async function queryArk(host, port, attempt = 1) {
  try {
    const state = await Gamedig.query({
      type: 'arkse',
      host,
      port: Number(port),
      maxAttempts: 1,
      socketTimeout: 2500,
      givenPortOnly: true,
    });

    const players = Array.isArray(state.players) ? state.players.length : (state.raw?.numplayers ?? 0);
    const maxPlayers = state.maxplayers ?? state.raw?.maxplayers ?? 0;

    return {
      up: true,
      name: state.name,
      map: state.map,
      players,
      maxPlayers,
      ping: state.ping,
      connect: state.connect || null,
    };
  } catch (e) {
    if (attempt < 2) return queryArk(host, port, attempt + 1);
    return { up: false, error: e?.message || 'No response' };
  }
}

function buildEmbed(result, host, port) {
  if (!result.up) {
    return new EmbedBuilder()
      .setTitle('ARK Server Status')
      .setDescription(`❌ Offline or no response\n\`${host}:${port}\``)
      .setFooter({ text: 'Check firewall/NAT on the UDP query port' })
      .setTimestamp();
  }
  return new EmbedBuilder()
    .setTitle(result.name || 'ARK Server')
    .setDescription(`✅ Online — \`${host}:${port}\`${result.connect ? `\nConnect: \`${result.connect}\`` : ''}`)
    .addFields(
      { name: 'Map', value: result.map ? `\`${result.map}\`` : 'Unknown', inline: true },
      { name: 'Players', value: `\`${result.players}/${result.maxPlayers}\``, inline: true },
      { name: 'Ping', value: result.ping != null ? `\`${result.ping} ms\`` : '—', inline: true },
    )
    .setTimestamp();
}

async function renameChannelIfNeeded(channel, res) {
  if (!channel || RENAME_CHANNEL.toLowerCase() !== 'true') return;
  const prefix = res.up ? '🟢' : '🔴';
  const name = res.up ? `${prefix}-${res.players ?? 0}-${res.maxPlayers ?? 0}` : `${prefix}-offline`;
  if (channel.name !== name) {
    await channel.setName(name).catch(() => {});
  }
}

let lastMessageId = null;

async function periodicUpdate() {
  if (!STATUS_CHANNEL_ID || !ARK_HOST || !ARK_QUERY_PORT) return;

  const channel = await client.channels.fetch(STATUS_CHANNEL_ID).catch(() => null);
  if (!channel || !channel.isTextBased()) return;

  const res = await queryArk(ARK_HOST, ARK_QUERY_PORT);
  const embed = buildEmbed(res, ARK_HOST, ARK_QUERY_PORT);

  await renameChannelIfNeeded(channel, res);

  if (lastMessageId) {
    const msg = await channel.messages.fetch(lastMessageId).catch(() => null);
    if (msg) {
      await msg.edit({ embeds: [embed] }).catch(() => {});
      return;
    }
  }
  const sent = await channel.send({ embeds: [embed] }).catch(() => null);
  if (sent) lastMessageId = sent.id;
}

client.on('interactionCreate', async (i) => {
  if (!i.isChatInputCommand() || i.commandName !== 'ark') return;
  await i.deferReply();

  const host = i.options.getString('host') || ARK_HOST;
  const port = i.options.getInteger('port') || Number(ARK_QUERY_PORT);

  if (!host || !port) {
    return i.editReply('Set `ARK_HOST` and `ARK_QUERY_PORT` in `.env`, or pass both via `/ark host:<ip> port:<port>`.');
  }

  const res = await queryArk(host, port);
  const embed = buildEmbed(res, host, port);
  await i.editReply({ embeds: [embed] });
});

client.once('ready', async () => {
  console.log(`Logged in as ${client.user.tag}`);
  await registerCommands();
  client.user.setPresence({ activities: [{ name: 'ARK status' }], status: 'online' });

  await periodicUpdate();
  const intervalMs = Math.max(15, Number(UPDATE_SECONDS)) * 1000;
  setInterval(periodicUpdate, intervalMs);
});

client.login(DISCORD_TOKEN);
