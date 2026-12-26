'use strict';

const fs = require('node:fs');
const { CommandEngine } = require('./core/commandEngine');
const { buildCommands } = require('./commands');

function readSavedPrefix(settingsFile) {
  if (!settingsFile) return null;
  try {
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    return typeof settings?.prefix === 'string' ? settings.prefix : null;
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

function createNexaBot(options = {}) {
  const developerIds = options.developerIds ??
    (process.env.DEVELOPER_IDS ?? '').split(',').map(id => id.trim()).filter(Boolean);
  const deployerId = options.deployerId ?? process.env.DEPLOYER_ID ?? '';
  const ownerId = options.ownerId || deployerId || process.env.OWNER_ID || '233554279349';

  const savedPrefix = readSavedPrefix(options.settingsFile);
  const initialPrefix = options.prefix ?? savedPrefix ?? process.env.COMMAND_PREFIX ?? '.';
  let engine;

  const commands = buildCommands({
    prefix: initialPrefix,
    settingsFile: options.settingsFile,
    ownerName: options.ownerName ?? process.env.NEXABOT_OWNER_NAME ?? 'Junior Dangote',
    ownerContact: options.ownerContact ?? process.env.NEXABOT_OWNER_CONTACT ?? 'Email: herokujunior1@gmail.com\nWhatsApp: +233 55 427 9349',
    onPrefixChange: prefix => {
      if (engine) engine.prefix = prefix;
    }
  });

  engine = new CommandEngine({
    prefix: initialPrefix,
    ownerId,
    developerIds,
    deployerId,
    logger: options.logger,
    settingsFile: options.settingsFile,
    commands
  });

  return engine;
}

module.exports = { CommandEngine, createNexaBot, buildCommands, readSavedPrefix };
