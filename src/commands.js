'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readStatusAutomationSettings, updateStatusAutomationSettings, validReactionEmoji } = require('./status-automation');
const { readAntideleteSettings, updateAntideleteSettings } = require('./antidelete');
const { readAbuseSettings, updateAbuseSettings } = require('./abuse');
const { listSavedStatuses, clearSavedStatuses } = require('./status-saver');
const { isStatusMonitorEnabled, updateStatusMonitorEnabled } = require('./status-monitor');

const plannedCommands = [
  ['ai', 'Ask the AI a question when explicitly requested.', 'deployer'],
  ['autotranscript', 'Turn automatic voice-note transcription on or off.', 'deployer'],
  ['autoview', 'Automatically view eligible contact statuses.', 'deployer'],
  ['autolike', 'Automatically react to eligible statuses.', 'deployer'],
  ['autoreact', 'Automatically react to statuses with a separate emoji.', 'deployer'],
  ['autosave', 'Automatically save status photos and videos from everyone.', 'deployer'],
  ['statusmonitor', 'Send the owner a report of viewers of their own WhatsApp statuses.', 'deployer'],
  ['statuslist', 'List recently saved WhatsApp statuses.', 'deployer'],
  ['statusclear', 'Delete saved WhatsApp status media.', 'deployer'],
  ['vv', 'Handle eligible View Once media.', 'deployer'],
  ['antidelete', 'Privately notify the bot deployer about recoverable deleted messages.', 'deployer'],
  ['abuse', 'Configure abusive-message filtering.', 'owner'],
  ['block', 'Block a WhatsApp contact by phone number.', 'deployer'],
  ['unblock', 'Unblock a WhatsApp contact by phone number.', 'deployer'],
  ['bot', 'Show NexaBot information.', 'deployer'],
  ['pair', 'Pair a WhatsApp account.', 'deployer'],
  ['restart', 'Restart the bot service.', 'deployer'],
  ['settings', 'Show account settings.', 'deployer'],
  ['mission', 'Show the NexaBot mission and vision.', 'deployer'],
  ['about', 'Explain NexaBot purpose and vision.', 'deployer'],
  ['support', 'Show official support contacts.', 'deployer'],
  ['privacy', 'Explain privacy and data-handling guidance.', 'deployer'],
  ['terms', 'Show responsible-use guidelines.', 'deployer'],
  ['owner', 'Show configured owner information.', 'deployer'],
  ['menu', 'Display available commands.', 'deployer'],
  ['ping', 'Check command-engine responsiveness.', 'deployer'],
  ['alive', 'Check whether NexaBot is online.', 'deployer'],
  ['uptime', 'Show service uptime.', 'deployer'],
  ['help', 'Explain command usage.', 'deployer'],
  ['groupinfo', 'Show group information.', 'deployer'],
  ['admins', 'List group administrators.', 'deployer'],
  ['tagall', 'Mention group members.', 'public'],
  ['clear', 'Clear this account\'s temporary command cooldowns.', 'owner'],
  ['report', 'Submit a bot report.', 'deployer'],
  ['setprefix', 'Change this account command prefix.', 'deployer'],
  ['ownerinfo', 'Show configured owner contact information.', 'deployer']
];

const activeCommands = new Set([
  'ai', 'autotranscript',
  'bot', 'settings', 'mission', 'about', 'support', 'privacy', 'terms', 'menu', 'ping', 'alive', 'uptime', 'help',
  'owner', 'ownerinfo', 'setprefix', 'groupinfo', 'admins', 'tagall',
  'block', 'unblock', 'clear', 'report', 'autoview', 'autolike', 'autoreact', 'autosave', 'statusmonitor', 'statuslist', 'statusclear', 'antidelete', 'abuse', 'vv'
]);

function formatUptime(totalSeconds) {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;
  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours || days) parts.push(`${hours}h`);
  if (minutes || hours || days) parts.push(`${minutes}m`);
  parts.push(`${remainingSeconds}s`);
  return parts.join(' ');
}

function validPrefix(value) {
  return typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= 3 &&
    !/[\s\p{L}\p{N}]/u.test(value);
}

function phoneNumberToJid(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.replace(/[\s()-]/g, '').replace(/^\+/, '');
  if (!/^[1-9]\d{7,14}$/.test(normalized)) return null;
  return `${normalized}@s.whatsapp.net`;
}

function persistPrefix(settingsFile, prefix) {
  if (!settingsFile) return;
  const file = path.resolve(settingsFile);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let settings = {};
  try {
    settings = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) settings = {};
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  settings.prefix = prefix;
  const temporary = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, JSON.stringify(settings, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

function createCommands(options = {}) {
  let currentPrefix = options.prefix || '.';
  const getPrefix = () => currentPrefix;
  const getUptime = typeof options.getUptime === 'function'
    ? options.getUptime
    : () => process.uptime();

  return plannedCommands.map(([name, description, permission]) => {
    let execute;
    switch (name) {
      case 'ai':
        execute = async ({ args }) => {
          const prompt = args.join(' ').trim();
          if (!prompt) return { message: `Usage: ${getPrefix()}ai <your question>\\nExample: ${getPrefix()}ai Explain hypertension` };
          if (prompt.length > 4000) return { message: 'Your AI question is too long. Please keep it under 4000 characters.' };
          const apiKey = process.env.GROQ_API_KEY || '';
          if (!apiKey) return { message: 'AI is not configured. Add GROQ_API_KEY to the NexaBot service environment.' };
          const fetchImpl = options.fetch || globalThis.fetch;
          if (typeof fetchImpl !== 'function') return { message: 'AI service is unavailable in this Node.js runtime.' };
          let response;
          try {
            response = await fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({
                model: process.env.NEXABOT_AI_MODEL || 'llama-3.3-70b-versatile',
                messages: [
                  { role: 'system', content: 'You are NexaBot AI. Give clear, useful, concise answers.' },
                  { role: 'user', content: prompt }
                ],
                temperature: 0.7,
                max_tokens: 900
              }),
              signal: AbortSignal.timeout(45000)
            });
          } catch (error) {
            return { message: 'Could not reach Groq AI. Please try again shortly.' };
          }
          let payload = {};
          try { payload = await response.json(); } catch {}
          if (!response.ok) {
            const detail = payload?.error?.message;
            return { message: typeof detail === 'string' ? `Groq AI error: ${detail.slice(0, 220)}` : `Groq AI returned HTTP ${response.status}.` };
          }
          const answer = payload?.choices?.[0]?.message?.content;
          if (typeof answer !== 'string' || !answer.trim()) return { message: 'Groq AI returned an empty answer. Please try again.' };
          return { message: answer.trim().slice(0, 3500) };
        };
        break;
      case 'autotranscript':
        execute = async ({ args }) => {
          const requested = (args[0] || '').toLowerCase();
          let settings = {};
          try {
            if (options.settingsFile && fs.existsSync(options.settingsFile)) {
              settings = JSON.parse(fs.readFileSync(options.settingsFile, 'utf8'));
              if (!settings || typeof settings !== 'object' || Array.isArray(settings)) settings = {};
            }
          } catch {
            return { message: 'Could not read voice transcription settings.' };
          }
          const enabled = settings.autoTranscript === true;
          if (!requested) {
            return { message: `🎙️ *Auto Transcript*\\nStatus: ${enabled ? 'ON' : 'OFF'}\\nUsage: ${getPrefix()}autotranscript on|off\\nWhen OFF, voice notes are handled normally and are not transcribed.` };
          }
          if (!['on', 'off'].includes(requested)) {
            return { message: `Usage: ${getPrefix()}autotranscript on|off` };
          }
          if (!options.settingsFile) return { message: 'Settings storage is unavailable for this account.' };
          try {
            settings.autoTranscript = requested === 'on';
            const file = path.resolve(options.settingsFile);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            const temporary = `${file}.tmp-${process.pid}`;
            fs.writeFileSync(temporary, JSON.stringify(settings, null, 2), { mode: 0o600 });
            fs.renameSync(temporary, file);
            return { message: `✅ Automatic voice transcription is now ${settings.autoTranscript ? 'ON' : 'OFF'}.${settings.autoTranscript ? '\\nVoice notes will be transcribed and the text returned in chat.' : '\\nVoice notes will be left alone; no transcript will be sent.'}` };
          } catch (error) {
            return { message: error.message || 'Could not save voice transcription settings.' };
          }
        };
        break;
      case 'abuse':
        execute = async ({ args }) => {
          const requested = (args[0] || '').toLowerCase();
          if (!requested) {
            const enabled = readAbuseSettings(options.settingsFile).enabled;
            return { message: `🛡️ *abuse*\nStatus: ${enabled ? 'ON' : 'OFF'}\nUsage: ${getPrefix()}abuse on|off` };
          }
          if (!['on', 'off'].includes(requested)) {
            return { message: `Usage: ${getPrefix()}abuse on|off` };
          }
          try {
            const updated = updateAbuseSettings(options.settingsFile, { enabled: requested === 'on' });
            return { message: `✅ *abuse* is now ${updated.enabled ? 'ON' : 'OFF'}.\nAbuse and spam detection is active for groups and private chats.` };
          } catch (error) {
            return { message: error.message || 'Could not save abuse settings.' };
          }
        };
        break;
      case 'antidelete':
        execute = async ({ args }) => {
          const requested = (args[0] || '').toLowerCase();
          if (!requested) {
            const enabled = readAntideleteSettings(options.settingsFile).enabled;
            return { message: `🛡️ *antidelete*\nStatus: ${enabled ? 'ON' : 'OFF'}\nUsage: ${getPrefix()}antidelete on|off` };
          }
          if (!['on', 'off'].includes(requested)) {
            return { message: `Usage: ${getPrefix()}antidelete on|off` };
          }
          try {
            const updated = updateAntideleteSettings(options.settingsFile, { enabled: requested === 'on' });
            return { message: `✅ *antidelete* is now ${updated.enabled ? 'ON' : 'OFF'}.\nDeleted-message alerts will be sent privately to this bot account's configured deployer.` };
          } catch (error) {
            return { message: error.message || 'Could not save antidelete settings.' };
          }
        };
        break;
      case 'autoview':
      case 'autolike':
      case 'autoreact':
        execute = async ({ args }) => {
          const current = readStatusAutomationSettings(options.settingsFile);
          const setting = name === 'autoview' ? 'autoView' : name === 'autolike' ? 'autoLike' : 'autoReact';
          const emojiSetting = name === 'autolike' ? 'autoLikeEmoji' : name === 'autoreact' ? 'autoReactEmoji' : null;
          const requested = (args[0] || '').toLowerCase();
          if (!requested) {
            const enabled = current[setting] ? 'ON' : 'OFF';
            const emoji = emojiSetting ? `\nReaction: ${current[emojiSetting]}` : '';
            return { message: `⚙️ *${name}*\nStatus: ${enabled}${emoji}\nUsage: ${getPrefix()}${name} on|off${emojiSetting ? ' [emoji]' : ''}` };
          }
          if (!['on', 'off'].includes(requested)) {
            return { message: `Usage: ${getPrefix()}${name} on|off${emojiSetting ? ' [emoji]' : ''}` };
          }
          const patch = { [setting]: requested === 'on' };
          if (emojiSetting && args[1] !== undefined) {
            if (!validReactionEmoji(args[1])) {
              return { message: 'Please provide one valid emoji reaction.' };
            }
            patch[emojiSetting] = args[1];
          }
          try {
            const updated = updateStatusAutomationSettings(options.settingsFile, patch);
            const emoji = emojiSetting ? `\nReaction: ${updated[emojiSetting]}` : '';
            return { message: `✅ *${name}* is now ${updated[setting] ? 'ON' : 'OFF'}.${emoji}\nSettings saved for this WhatsApp account.` };
          } catch (error) {
            return { message: error.message || 'Could not save automation settings.' };
          }
        };
        break;
      case 'autosave':
        execute = async ({ args }) => {
          const requested = (args[0] || '').toLowerCase();
          const current = readStatusAutomationSettings(options.settingsFile);
          if (!requested || requested === 'status') {
            return { message: `💾 *Auto Status Saver*\nStatus: ${current.autoSave ? 'ON' : 'OFF'}\nScope: Everyone's WhatsApp statuses\nMedia: Photos and videos\nUsage: ${getPrefix()}autosave on|off` };
          }
          if (!['on', 'off'].includes(requested)) {
            return { message: `Usage: ${getPrefix()}autosave on|off` };
          }
          try {
            const updated = updateStatusAutomationSettings(options.settingsFile, { autoSave: requested === 'on' });
            return { message: `✅ Auto Status Saver is now ${updated.autoSave ? 'ON' : 'OFF'}.\n${updated.autoSave ? 'New photo and video statuses from everyone will be saved automatically.' : 'Automatic status saving has been paused.'}` };
          } catch (error) {
            return { message: error.message || 'Could not save Auto Status Saver settings.' };
          }
        };
        break;
      case 'statusmonitor':
        execute = async ({ args }) => {
          const requested = (args[0] || '').toLowerCase();
          const enabled = isStatusMonitorEnabled(options.settingsFile);
          if (!requested) {
            return { message: `📊 *Status Monitor*\\nStatus: ${enabled ? 'ON' : 'OFF'}\\nUsage: ${getPrefix()}statusmonitor on|off\\nWhen ON, NexaBot sends the owner a private viewer report shortly before each status expires.` };
          }
          if (!['on', 'off'].includes(requested)) {
            return { message: `Usage: ${getPrefix()}statusmonitor on|off` };
          }
          try {
            const updated = updateStatusMonitorEnabled(options.settingsFile, requested === 'on');
            return { message: `✅ Status Monitor is now ${updated ? 'ON' : 'OFF'}.${updated ? '\\nViewer reports will be sent to the configured owner's DM.' : '\\nStatus viewer reports are paused.'}` };
          } catch (error) {
            return { message: error.message || 'Could not save Status Monitor settings.' };
          }
        };
        break;
      case 'statuslist':
        execute = async () => {
          try {
            const files = await listSavedStatuses(options.settingsFile, 15);
            if (!files.length) return { message: '📂 No saved status photos or videos yet.' };
            return { message: '💾 *Recently Saved Statuses*\n' + files.map((file, index) =>
              `${index + 1}. ${file.name} (${(file.size / 1024 / 1024).toFixed(2)} MB)`
            ).join('\n') + '\n\nSaved files are stored in this NexaBot account’s Status Saver folder.' };
          } catch (error) {
            return { message: error.message || 'Could not read saved statuses.' };
          }
        };
        break;
      case 'statusclear':
        execute = async () => {
          try {
            const removed = await clearSavedStatuses(options.settingsFile);
            return { message: `🗑️ Deleted ${removed} saved status file${removed === 1 ? '' : 's'}.` };
          } catch (error) {
            return { message: error.message || 'Could not clear saved statuses.' };
          }
        };
        break;
      case 'vv':
        execute = async ({ message, downloadQuotedMedia }) => {
          if (typeof downloadQuotedMedia !== 'function') return { message: 'The media recovery service is unavailable right now.' };
          if (!message?.raw) return { message: 'Reply directly to an image or video, then send .vv.' };
          const result = await downloadQuotedMedia(message.raw);
          if (result?.protected) return { message: '🔒 This is WhatsApp View Once media. NexaBot will not bypass the sender\'s View Once privacy setting. Ask the sender to resend it as a normal photo or video, then reply .vv.' };
          if (result?.unsupported) return { message: 'Reply to a normal photo or video, then send .vv. Other media types are not supported yet.' };
          if (result?.tooLarge) return { message: 'This media is too large for safe re-sharing. Ask the sender to send a smaller file.' };
          if (!result?.sent) return { message: result?.message || 'NexaBot could not retrieve that media. Make sure it is still available and try again.' };
          return { message: '✅ Media re-shared successfully.' };
        };
        break;
      case 'menu':
        execute = async () => {
          const prefix = getPrefix();
          const available = plannedCommands
            .filter(([commandName]) => activeCommands.has(commandName))
            .map(([commandName]) => commandName === 'owner'
              ? `${prefix}${commandName} — Show configured owner information.`
              : `${prefix}${commandName}`);
          return { message: [
            '🤖 *NexaBot Command Menu*',
            '',
            ...available,
            '',
            `Use ${prefix}help <command> for command details.`
          ].join('\n') };
        };
        break;
      case 'help':
        execute = async ({ args }) => {
          const prefix = getPrefix();
          const requested = (args[0] || '').replace(prefix, '').toLowerCase();
          if (requested) {
            const item = plannedCommands.find(([commandName]) => commandName === requested);
            if (!item) return { message: `No help is available for "${requested}". Use ${prefix}menu to see commands.` };
            const status = activeCommands.has(item[0]) ? 'Available now' : 'In development';
            return { message: `*${prefix}${item[0]}*\n${item[1]}\nStatus: ${status}` };
          }
          return { message: `Send ${prefix}menu to view commands, or ${prefix}help <command> for details. Example: ${prefix}help ping` };
        };
        break;
      case 'ping':
        execute = async ({ startedAt: commandStartedAt }) => ({
          message: `🏓 Pong! NexaBot command engine is responding.${Number.isFinite(commandStartedAt) ? ` (handled in ${Math.max(0, Date.now() - commandStartedAt)} ms)` : ''}`
        });
        break;
      case 'alive':
        execute = async () => ({ message: '✅ NexaBot is online and receiving commands.' });
        break;
      case 'uptime':
        execute = async () => ({ message: `⏱️ NexaBot uptime: ${formatUptime(getUptime())}` });
        break;
      case 'bot':
        execute = async () => ({ message: '🤖 *NexaBot*\nWhatsApp automation platform. Core command engine is online.' });
        break;
      case 'mission':
        execute = async () => ({ message: '🎯 *NexaBot Mission*\nBuild reliable, accessible and responsible WhatsApp automation that helps individuals and communities manage everyday tasks more efficiently.' });
        break;
      case 'about':
        execute = async () => ({ message: [
          '🤖 *About NexaBot*',
          'NexaBot is a WhatsApp automation assistant developed and operated by Junior Dangote.',
          'It provides useful commands, account tools and group-management features.',
          'Use .menu to see available commands and .support for help.'
        ].join('\n') });
        break;
      case 'support':
        execute = async () => ({ message: [
          '🛟 *NexaBot Support*',
          'Email: herokujunior1@gmail.com',
          'WhatsApp: +233 55 427 9349',
          '',
          'To report a problem, use .report followed by a clear description. Never send passwords, WhatsApp verification codes, QR codes, pairing codes or session credentials.'
        ].join('\n') });
        break;
      case 'privacy':
        execute = async () => ({ message: [
          '🔒 *NexaBot Privacy Guidance*',
          'NexaBot processes messages and account information needed to execute commands and operate connected WhatsApp sessions. Some features may temporarily process message or group details.',
          'Data storage and retention depend on the deployed service configuration and enabled features. A submitted .report is forwarded privately to the owner with your WhatsApp sender ID, chat identifier, report text and submission time. Do not send passwords, payment details, verification codes or other sensitive information.',
          'For privacy questions or data-handling requests, contact herokujunior1@gmail.com.'
        ].join('\n') });
        break;
      case 'terms':
        execute = async () => ({ message: [
          '📋 *NexaBot Responsible Use*',
          'Use NexaBot lawfully and respectfully, and follow WhatsApp terms and group rules.',
          'Do not use automation to spam, harass, impersonate others or distribute harmful content.',
          'Use group-wide mentions responsibly and only when relevant to the group.',
          'The operator may restrict features to protect users and the service. For support, use .support.'
        ].join('\n') });
        break;

      case 'settings':
        execute = async () => ({ message: `⚙️ *NexaBot Settings*\nCommand prefix: ${getPrefix()}\nYour WhatsApp session is managed separately from other customer sessions.` });
        break;
      case 'owner':
        execute = async () => {
          const caption = [
            '👤 *NEXABOT OWNER & LEAD DEVELOPER*',
            '',
            '👨‍💻 *Junior Dangote*',
            'Role: Creator, Owner & Lead Developer',
            'Bot: NexaBot',
            'Platform: ByteHarbor',
            'Speciality: WhatsApp Automation',
            '',
            'Built and managed by Junior Dangote.',
            '🚀 *Powered by NexaBot | ByteHarbor*'
          ].join('\n');
          const imageFile = path.join(__dirname, '..', 'assets', 'junior-dangote-owner.webp.base64');
          if (!fs.existsSync(imageFile)) return { message: caption };
          const image = Buffer.from(fs.readFileSync(imageFile, 'utf8').trim(), 'base64');
          return { message: { image, caption } };
        };
        break;
      case 'ownerinfo':
        execute = async () => ({
          message: '📇 *NexaBot Official Contact*\n' + (options.ownerContact || 'Email: herokujunior1@gmail.com\nWhatsApp: +233 55 427 9349')
        });
        break;
      case 'groupinfo':
        execute = async ({ isGroup, groupMetadata }) => {
          if (!isGroup || !groupMetadata) {
            return { message: 'This command can only be used in a WhatsApp group.' };
          }
          const subject = groupMetadata.subject || 'Unnamed group';
          const description = groupMetadata.desc || 'No group description set.';
          const participants = Array.isArray(groupMetadata.participants) ? groupMetadata.participants : [];
          const owner = groupMetadata.owner || 'Not available';
          return { message: [
            '👥 *Group Information*',
            `Name: ${subject}`,
            `Description: ${description}`,
            `Members: ${participants.length || groupMetadata.size || 0}`,
            `Group owner: ${owner}`,
            `Created: ${groupMetadata.creation ? new Date(groupMetadata.creation * 1000).toLocaleString('en-GB', { timeZone: 'UTC' }) + ' UTC' : 'Not available'}`
          ].join('\n') };
        };
        break;
      case 'admins':
        execute = async ({ isGroup, groupMetadata }) => {
          if (!isGroup || !groupMetadata) {
            return { message: 'This command can only be used in a WhatsApp group.' };
          }
          const admins = (groupMetadata.participants || [])
            .filter(participant => participant.admin === 'admin' || participant.admin === 'superadmin');
          if (!admins.length) return { message: 'No group administrators were found.' };
          return { message: {
            text: `🛡️ *Group Administrators*\n${admins.map((participant, index) => {
              const jid = participant.id || participant.phoneNumber || 'Unknown';
              const number = jid.split('@')[0].split(':')[0];
              return `${index + 1}. @${number}`;
            }).join('\n')}`,
            mentions: admins.map(participant => participant.id || participant.phoneNumber).filter(Boolean)
          } };
        };
        break;
      case 'tagall':
        execute = async ({ args, isGroup, groupMetadata, getProfilePictureUrl, reply }) => {
          if (!isGroup || !groupMetadata) {
            return { message: 'This command can only be used in a WhatsApp group.' };
          }
          const participants = Array.isArray(groupMetadata.participants) ? groupMetadata.participants : [];
          if (!participants.length) return { message: 'Group member information is unavailable.' };
          if (participants.length > 100) {
            return { message: 'For safety, .tagall is limited to groups with 100 members or fewer.' };
          }
          const mentionable = participants.filter(participant =>
            typeof (participant.id || participant.phoneNumber || participant.lid) === 'string' &&
            (participant.id || participant.phoneNumber || participant.lid).includes('@')
          );
          if (!mentionable.length) return { message: 'No mentionable group members were found.' };
          if (typeof getProfilePictureUrl !== 'function' || typeof reply !== 'function') {
            return { message: 'Member profile delivery is unavailable right now.' };
          }

          const customText = args.join(' ').trim();
          const groupName = groupMetadata.subject || 'This group';
          for (let index = 0; index < mentionable.length; index++) {
            const participant = mentionable[index];
            const jid = participant.id || participant.phoneNumber || participant.lid;
            const phoneJid = [participant.phoneNumber, participant.id, participant.lid]
              .find(value => typeof value === 'string' && /@(s\.whatsapp\.net|c\.us)$/i.test(value));
            const number = phoneJid ? phoneJid.split('@')[0].split(':')[0] : 'Not available';
            const displayName = [participant.name, participant.notify, participant.verifiedName]
              .find(value => typeof value === 'string' && value.trim())?.trim() || 'Unknown member';
            const role = participant.admin === 'superadmin'
              ? 'Group owner / admin'
              : participant.admin === 'admin' ? 'Group admin' : 'Member';
            const mentionNumber = number === 'Not available'
              ? jid.split('@')[0].split(':')[0]
              : number;
            const caption = [
              index === 0 && customText ? customText : '',
              '👤 *Group member ' + (index + 1) + '/' + mentionable.length + '*',
              'Name: ' + displayName,
              'Number: ' + number,
              'Role: ' + role,
              'Group: ' + groupName,
              'WhatsApp: @' + mentionNumber
            ].filter(Boolean).join('\n');

            let photoBuffer = null;
            const lookupIds = [...new Set([participant.id, participant.phoneNumber, participant.lid]
              .filter(value => typeof value === 'string' && value.includes('@')))];
            for (const lookupId of lookupIds) {
              try {
                const photoUrl = await getProfilePictureUrl(lookupId);
                if (typeof photoUrl !== 'string' || !photoUrl.startsWith('https://')) continue;
                const response = await fetch(photoUrl, { signal: AbortSignal.timeout(8000) });
                if (!response.ok) continue;
                const contentType = response.headers.get('content-type') || '';
                if (!contentType.toLowerCase().startsWith('image/')) continue;
                const declaredSize = Number(response.headers.get('content-length') || 0);
                if (declaredSize > 4 * 1024 * 1024) continue;
                const buffer = Buffer.from(await response.arrayBuffer());
                if (buffer.length > 0 && buffer.length <= 4 * 1024 * 1024) {
                  photoBuffer = buffer;
                  break;
                }
              } catch {
                // Unavailable or private profile pictures use the fallback.
              }
            }

            if (photoBuffer) {
              await reply({ image: photoBuffer, caption, mentions: [jid] });
            } else {
              await reply({ text: caption + '\n😂 LOL 😂 NO PF', mentions: [jid] });
            }
          }
          return { handled: true };
        };
        break;
      case 'report':
        execute = async ({ args, senderId, chatId, isGroup, sendOwnerReport }) => {
          const reportText = args.join(' ').trim();
          if (!reportText) {
            return { message: [
              `Usage: ${getPrefix()}report <describe the problem>`,
              'Include the command used, what you expected, what happened, and the approximate time. A screenshot may help.',
              'Never include passwords, WhatsApp verification codes, QR or pairing codes, session credentials, or private keys.'
            ].join('\n') };
          }
          if (reportText.length > 1000) {
            return { message: 'Reports are limited to 1000 characters.' };
          }
          if (typeof sendOwnerReport !== 'function') {
            return { message: 'The owner report service is unavailable right now.' };
          }
          await sendOwnerReport({
            senderId,
            chatId,
            isGroup: Boolean(isGroup),
            report: reportText,
            submittedAt: new Date().toISOString()
          });
          return { message: '✅ Your report has been sent privately to the NexaBot owner.' };
        };
        break;
      case 'clear':
        execute = async ({ senderId, clearCooldownsFor }) => {
          if (typeof clearCooldownsFor !== 'function') {
            return { message: 'Temporary command data could not be cleared.' };
          }
          const cleared = clearCooldownsFor(senderId);
          return { message: `✅ Cleared ${cleared} temporary command cooldown entr${cleared === 1 ? 'y' : 'ies'} for your account. WhatsApp sessions and messages were not changed.` };
        };
        break;
      case 'block':
      case 'unblock':
        execute = async ({ args, blockContact, unblockContact }) => {
          const target = phoneNumberToJid(args[0]);
          if (!target) {
            return { message: `Usage: ${getPrefix()}${name} <international phone number>\nExample: ${getPrefix()}${name} 233241234567` };
          }
          const action = name === 'block' ? blockContact : unblockContact;
          if (typeof action !== 'function') {
            return { message: 'Contact blocking is unavailable because the WhatsApp connection does not support this action.' };
          }
          await action(target);
          return {
            message: name === 'block'
              ? `🚫 Contact +${target.split('@')[0]} has been blocked.`
              : `✅ Contact +${target.split('@')[0]} has been unblocked.`
          };
        };
        break;
      case 'setprefix':
        execute = async ({ args }) => {
          const nextPrefix = args[0];
          if (!validPrefix(nextPrefix)) {
            return { message: `Usage: ${getPrefix()}setprefix <symbol>\nChoose 1–3 non-letter, non-number characters, such as ! or #.` };
          }
          persistPrefix(options.settingsFile, nextPrefix);
          currentPrefix = nextPrefix;
          options.onPrefixChange?.(nextPrefix);
          return { message: `✅ Command prefix changed to: ${nextPrefix}\nThis setting is saved for this NexaBot account.` };
        };
        break;
      default:
        execute = async () => ({ message: `${name}: This feature is still in development.` });
    }
    return {
      name, description, permission, aliases: [],
      ...(name === 'block' || name === 'unblock' ? { cooldownMs: 3000 } : {}),
      execute
    };
  });
}

module.exports = {
  plannedCommands, activeCommands, createCommands, buildCommands: createCommands, formatUptime,
  validPrefix, phoneNumberToJid, persistPrefix
};
