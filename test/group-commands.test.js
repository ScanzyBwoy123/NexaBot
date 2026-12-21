'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createNexaBot } = require('../src');

function createGroupEngine() {
  return createNexaBot({ prefix: '.', deployerId: '233240000001' });
}

const groupMetadata = {
  subject: 'NexaBot Test Group',
  desc: 'A test group for NexaBot commands.',
  size: 3,
  creation: 1764700000,
  owner: '233240000001@s.whatsapp.net',
  participants: [
    { id: '233240000001@s.whatsapp.net', admin: 'superadmin' },
    { id: '233240000002@s.whatsapp.net', admin: 'admin' },
    { id: '233240000003@s.whatsapp.net', admin: null }
  ]
};

test('.groupinfo returns real group metadata', async () => {
  const engine = createGroupEngine();
  let reply;
  const result = await engine.handle({
    text: '.groupinfo', senderId: '233240000001',
    chatId: '120363000000000001@g.us', isGroup: true, groupMetadata,
    reply: async message => { reply = message; }
  });
  assert.equal(result.ok, true);
  assert.match(reply, /NexaBot Test Group/);
  assert.match(reply, /Members: 3/);
  assert.match(reply, /test group for NexaBot/i);
});

test('.groupinfo refuses private chats or missing metadata', async () => {
  const engine = createGroupEngine();
  let reply;
  await engine.handle({
    text: '.groupinfo', senderId: '233240000001', isGroup: false,
    reply: async message => { reply = message; }
  });
  assert.match(reply, /only be used in a WhatsApp group/i);
});

test('.admins returns administrator mentions only', async () => {
  const engine = createGroupEngine();
  let reply;
  await engine.handle({
    text: '.admins', senderId: '233240000001', isGroup: true, groupMetadata,
    reply: async message => { reply = message; }
  });
  assert.equal(typeof reply, 'object');
  assert.deepEqual(reply.mentions, [
    '233240000001@s.whatsapp.net', '233240000002@s.whatsapp.net'
  ]);
  assert.match(reply.text, /@233240000002/);
});

test('.tagall requires explicit confirmation before mentioning members', async () => {
  const engine = createGroupEngine();
  let reply;
  await engine.handle({
    text: '.tagall', senderId: '233240000001', isGroup: true,
    isGroupAdmin: true, groupMetadata,
    reply: async message => { reply = message; }
  });
  assert.match(reply, /\.tagall confirm/);
});

test('.tagall sends one confirmed mention message for any deployed-bot user', async () => {
  const engine = createGroupEngine();
  let reply;
  const result = await engine.handle({
    text: '.tagall confirm Meeting starts now', senderId: '233240000001',
    isGroup: true, isGroupAdmin: true, groupMetadata,
    reply: async message => { reply = message; }
  });
  assert.equal(result.ok, true);
  assert.deepEqual(reply.mentions, groupMetadata.participants.map(item => item.id));
  assert.match(reply.text, /Meeting starts now/);
  assert.match(reply.text, /@233240000003/);
});

test('.tagall allows non-administrators after explicit confirmation', async () => {
  const engine = createGroupEngine();
  let reply;
  await engine.handle({
    text: '.tagall confirm', senderId: '233240000001', isGroup: true,
    isGroupAdmin: false, groupMetadata,
    reply: async message => { reply = message; }
  });
  assert.equal(typeof reply, 'object');
  assert.match(reply.text, /Attention everyone/);
});

test('.tagall refuses groups larger than 100 members', async () => {
  const engine = createGroupEngine();
  let reply;
  const largeGroup = {
    ...groupMetadata,
    participants: Array.from({ length: 101 }, (_, index) => ({
      id: `23324000${String(index).padStart(4, '0')}@s.whatsapp.net`,
      admin: null
    }))
  };
  await engine.handle({
    text: '.tagall confirm', senderId: '233240000001', isGroup: true,
    isGroupAdmin: true, groupMetadata: largeGroup,
    reply: async message => { reply = message; }
  });
  assert.match(reply, /limited to groups with 100 members or fewer/);
});

test('Baileys handler fetches group metadata and sends real mentions', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');
  const engine = createGroupEngine();
  const ev = new EventEmitter();
  let metadataRequestedFor;
  let sent;
  const client = {
    ev,
    user: { id: '233240000099@s.whatsapp.net' },
    groupMetadata: async groupId => {
      metadataRequestedFor = groupId;
      return groupMetadata;
    },
    sendMessage: async (...args) => {
      sent = args;
      return { key: { id: 'group-command-reply' } };
    }
  };
  registerMessageHandler(client, engine);
  ev.emit('messages.upsert', {
    type: 'notify',
    messages: [{
      key: {
        remoteJid: '120363000000000001@g.us',
        participant: '233240000001:4@s.whatsapp.net',
        participantPn: '233240000001@s.whatsapp.net',
        fromMe: false,
        id: 'group-command'
      },
      message: { conversation: '.tagall confirm Test notice' }
    }]
  });
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(metadataRequestedFor, '120363000000000001@g.us');
  assert.equal(sent[0], '120363000000000001@g.us');
  assert.deepEqual(sent[1].mentions, groupMetadata.participants.map(item => item.id));
  assert.match(sent[1].text, /Test notice/);
});

test('Baileys admin check recognises a sender phone number matching a participant LID', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');
  const engine = createGroupEngine();
  const ev = new EventEmitter();
  const mapping = {
    lid: '123456789012345@lid',
    pn: '233240000001@s.whatsapp.net'
  };
  let sent;
  const client = {
    ev,
    user: { id: '233240000099@s.whatsapp.net' },
    getContactLidAndPhone: async ids => ids[0] === mapping.lid || ids[0] === mapping.pn ||
      ids[0] === '233240000001@c.us' ? [mapping] : [],
    groupMetadata: async () => ({
      ...groupMetadata,
      participants: [
        { id: mapping.lid, admin: 'superadmin' },
        { id: '233240000003@s.whatsapp.net', admin: null }
      ]
    }),
    sendMessage: async (...args) => { sent = args; return { key: { id: 'tagall-lid-phone' } }; }
  };
  registerMessageHandler(client, engine);
  ev.emit('messages.upsert', {
    type: 'notify',
    messages: [{
      key: {
        remoteJid: '120363000000000001@g.us',
        participant: mapping.lid,
        participantPn: mapping.pn,
        fromMe: false,
        id: 'tagall-phone-sender'
      },
      message: { conversation: '.tagall confirm Identity check' }
    }]
  });
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent?.[0], '120363000000000001@g.us');
  assert.match(sent?.[1]?.text || '', /Identity check/);
});

test('Baileys admin check recognises a sender LID matching a participant phone number', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');
  const engine = createGroupEngine();
  const ev = new EventEmitter();
  const mapping = {
    lid: '123456789012345@lid',
    pn: '233240000001@s.whatsapp.net'
  };
  let sent;
  const client = {
    ev,
    user: { id: '233240000099@s.whatsapp.net' },
    getContactLidAndPhone: async ids => ids[0] === mapping.lid || ids[0] === mapping.pn ||
      ids[0] === '233240000001@c.us' ? [mapping] : [],
    groupMetadata: async () => ({
      ...groupMetadata,
      participants: [
        { id: mapping.pn, admin: 'superadmin' },
        { id: '233240000003@s.whatsapp.net', admin: null }
      ]
    }),
    sendMessage: async (...args) => { sent = args; return { key: { id: 'tagall-lid-phone-reverse' } }; }
  };
  registerMessageHandler(client, engine);
  ev.emit('messages.upsert', {
    type: 'notify',
    messages: [{
      key: {
        remoteJid: '120363000000000001@g.us',
        participant: mapping.lid,
        fromMe: false,
        id: 'tagall-lid-sender'
      },
      message: { conversation: '.tagall confirm Reverse identity check' }
    }]
  });
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent?.[0], '120363000000000001@g.us');
  assert.match(sent?.[1]?.text || '', /Reverse identity check/);
});

test('Baileys handler allows a mapped non-administrator to use confirmed tagall', async () => {
  const { EventEmitter } = require('node:events');
  const { registerMessageHandler } = require('../src/whatsapp');
  const engine = createGroupEngine();
  const ev = new EventEmitter();
  const mapping = {
    lid: '123456789012345@lid',
    pn: '233240000001@s.whatsapp.net'
  };
  let sent;
  const client = {
    ev,
    user: { id: '233240000099@s.whatsapp.net' },
    getContactLidAndPhone: async ids => ids[0] === mapping.lid || ids[0] === mapping.pn ||
      ids[0] === '233240000001@c.us' ? [mapping] : [],
    groupMetadata: async () => ({
      ...groupMetadata,
      participants: [
        { id: mapping.lid, admin: null },
        { id: '233240000002@s.whatsapp.net', admin: 'admin' }
      ]
    }),
    sendMessage: async (...args) => { sent = args; return { key: { id: 'tagall-non-admin' } }; }
  };
  registerMessageHandler(client, engine);
  ev.emit('messages.upsert', {
    type: 'notify',
    messages: [{
      key: {
        remoteJid: '120363000000000001@g.us',
        participant: mapping.lid,
        participantPn: mapping.pn,
        fromMe: false,
        id: 'tagall-non-admin-sender'
      },
      message: { conversation: '.tagall confirm Must stay blocked' }
    }]
  });
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(sent?.[1]?.text || '', /Must stay blocked/);
});


test('.owner and .ownerinfo publish Junior Dangote contact details', async () => {
  const engine = createGroupEngine();
  let ownerReply;
  let contactReply;
  await engine.handle({ text: '.owner', senderId: '233240000001', reply: async message => { ownerReply = message; } });
  await engine.handle({ text: '.ownerinfo', senderId: '233240000001', reply: async message => { contactReply = message; } });
  assert.equal(typeof ownerReply, 'object');
  assert.ok(Buffer.isBuffer(ownerReply.image));
  assert.match(ownerReply.caption, /Junior Dangote/);
  assert.match(contactReply, /herokujunior1@gmail\.com/);
  assert.match(contactReply, /\+233 55 427 9349/);
});

test('.about, .support, .privacy and .terms provide public bot guidance', async () => {
  const engine = createGroupEngine();
  const replies = {};
  for (const command of ['about', 'support', 'privacy', 'terms']) {
    await engine.handle({ text: '.' + command, senderId: '233240000001', reply: async message => { replies[command] = message; } });
  }
  assert.match(replies.about, /WhatsApp automation assistant/);
  assert.match(replies.support, /herokujunior1@gmail\.com/);
  assert.match(replies.privacy, /retention depend/);
  assert.match(replies.terms, /spam/);
});
