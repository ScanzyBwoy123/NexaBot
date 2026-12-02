'use strict';

const plannedCommands = [
  ['autoview', 'Automatically view eligible contact statuses.', 'deployer'],
  ['autolike', 'Automatically react to eligible statuses.', 'deployer'],
  ['autoreact', 'Automatically react to configured messages.', 'deployer'],
  ['vv', 'Handle eligible View Once media.', 'deployer'],
  ['antidelete', 'Preserve locally received messages where supported.', 'deployer'],
  ['abuse', 'Configure abusive-message filtering.', 'deployer'],
  ['block', 'Block a contact.', 'deployer'],
  ['unblock', 'Unblock a contact.', 'deployer'],
  ['bot', 'Show NexaBot information.', 'deployer'],
  ['pair', 'Pair a WhatsApp account.', 'deployer'],
  ['restart', 'Restart the bot service.', 'deployer'],
  ['settings', 'Show account settings.', 'deployer'],
  ['mission', 'Show the NexaBot mission.', 'deployer'],
  ['owner', 'Show owner information.', 'deployer'],
  ['menu', 'Display available commands.', 'deployer'],
  ['ping', 'Check command-engine responsiveness.', 'deployer'],
  ['alive', 'Check whether NexaBot is online.', 'deployer'],
  ['uptime', 'Show service uptime.', 'deployer'],
  ['help', 'Explain command usage.', 'deployer'],
  ['groupinfo', 'Show group information.', 'deployer'],
  ['admins', 'List group administrators.', 'deployer'],
  ['tagall', 'Mention group members.', 'deployer'],
  ['clear', 'Clear temporary command data.', 'deployer'],
  ['report', 'Submit a bot report.', 'deployer'],
  ['setprefix', 'Change the command prefix.', 'deployer'],
  ['ownerinfo', 'Show owner contact information.', 'deployer']
];

const activeCommands = new Set([
  'bot', 'settings', 'mission', 'menu', 'ping', 'alive', 'uptime', 'help'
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

function createCommands(options = {}) {
  const prefix = options.prefix || '.';
  const startedAt = Number.isFinite(options.startedAt) ? options.startedAt : Date.now();
  const getUptime = typeof options.getUptime === 'function'
    ? options.getUptime
    : () => process.uptime();

  const descriptions = new Map(
    plannedCommands.map(([name, description]) => [name, description])
  );

  return plannedCommands.map(([name, description, permission]) => {
    let execute;

    switch (name) {
      case 'menu':
        execute = async () => {
          const available = plannedCommands
            .filter(([commandName]) => activeCommands.has(commandName))
            .map(([commandName, commandDescription]) => `${prefix}${commandName} — ${commandDescription}`);
          const developing = plannedCommands
            .filter(([commandName]) => !activeCommands.has(commandName))
            .map(([commandName]) => `${prefix}${commandName}`);
          return {
            message: [
              '🤖 *NexaBot Command Menu*',
              '',
              '*Available now*',
              ...available,
              '',
              '*In development*',
              developing.join(', '),
              '',
              'Use .help <command> for command details.'
            ].join('\n')
          };
        };
        break;
      case 'help':
        execute = async ({ args }) => {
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
        execute = async () => ({
          message: '✅ NexaBot is online and receiving commands.'
        });
        break;
      case 'uptime':
        execute = async () => ({
          message: `⏱️ NexaBot uptime: ${formatUptime(getUptime())}`
        });
        break;
      case 'bot':
        execute = async () => ({
          message: '🤖 *NexaBot*\nWhatsApp automation platform. Core command engine is online.'
        });
        break;
      case 'mission':
        execute = async () => ({
          message: '🎯 *NexaBot Mission*\nProvide reliable, secure, account-isolated WhatsApp automation with useful tools for every connected customer.'
        });
        break;
      case 'settings':
        execute = async () => ({
          message: `⚙️ *NexaBot Settings*\nCommand prefix: ${prefix}\nYour WhatsApp session is managed separately from other customer sessions.`
        });
        break;
      default:
        execute = async () => ({
          message: `${name}: This feature is still in development.`
        });
    }

    return { name, description, permission, aliases: [], execute };
  });
}

module.exports = {
  plannedCommands,
  activeCommands,
  createCommands,
  buildCommands: createCommands,
  formatUptime
};
