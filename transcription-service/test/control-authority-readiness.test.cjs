'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { SpeechCoordinator } = require('../src/coordinator');

function fixture(errorSequence = []) {
  let controlAttempts = 0;
  let sockets = 0;
  let closes = 0;
  let consumers = 0;
  const channel = new EventEmitter();
  channel.assertExchange = async () => {};
  channel.assertQueue = async name => ({ queue: name || 'speech-broadcast-control' });
  channel.bindQueue = async () => {};
  channel.prefetch = async () => {};
  channel.consume = async () => { consumers++; return { consumerTag: 'consumer-' + consumers }; };
  channel.cancel = async () => {};
  channel.close = async () => { channel.emit('close'); };
  const connection = new EventEmitter();
  connection.createConfirmChannel = async () => channel;
  connection.createChannel = async () => channel;
  connection.close = async () => { closes++; connection.emit('close'); };
  const control = {
    connect: async () => {},
    request: async (action) => {
      if (action !== 'health') return { ok: true };
      const err = errorSequence[controlAttempts++];
      if (err) throw Object.assign(new Error(err), { code: err, retryable: true });
      return { ok: true };
    },
    close: async () => {},
  };
  const config = {
    enabled: true, mode: 'transcription', modes: ['transcription'],
    local: { modelPath: '' },
    rabbitmq: { uri: 'amqp://fixture', exchange: 'speech' },
    queues: { transcription: 'transcription.v2' },
    controlProbeIntervalMs: 250,
    modelIdleTtlSeconds: 3600,
  };
  const worker = new SpeechCoordinator(config, {
    control,
    connectBroker: async () => { sockets++; return connection; },
    verifyModel: async () => {},
  });
  worker.modelVerified = true;
  return { worker, control, channel, connection, stats: () => ({ controlAttempts, sockets, closes, consumers }) };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('CONTROL_UNROUTABLE during API startup keeps one broker connection and no job consumer', { timeout: 10000 }, async () => {
  const h = fixture(['CONTROL_UNROUTABLE','CONTROL_UNROUTABLE','CONTROL_TIMEOUT']);
  const connecting = h.worker.connect();
  try {
    await sleep(80);
    assert.equal(h.stats().sockets, 1);
    assert.equal(h.stats().consumers, 0, 'must not consume jobs until authority responds');
    assert.equal(h.stats().closes, 0);
    await connecting;
    assert.equal(h.stats().sockets, 1, 'must not reconnect whole AMQP session');
    assert.equal(h.stats().closes, 0);
    assert.equal(h.stats().consumers, 2, 'one cancellation and one job consumer');
    assert.ok(h.stats().controlAttempts >= 4);
    assert.equal(h.worker.consumerTags.length, 1);
  } finally {
    await h.worker.stop();
  }
});

test('fatal control error is never swallowed or retried as a not-yet-bound queue', { timeout: 10000 }, async () => {
  const h = fixture(['ACCESS_REFUSED']);
  try {
    await assert.rejects(h.worker.connect(), { code: 'ACCESS_REFUSED' });
    assert.equal(h.stats().controlAttempts, 1);
    assert.equal(h.stats().consumers, 0);
  } finally {
    await h.worker.stop();
  }
});

test('stopping during control startup stops waiting and never creates consumers', { timeout: 10000 }, async () => {
  const h = fixture(Array(60).fill('CONTROL_UNROUTABLE'));
  const connecting = h.worker.connect();
  const rejected = assert.rejects(connecting, { code: 'CONTROL_UNAVAILABLE' });
  await sleep(70);
  await h.worker.stop();
  await rejected;
  assert.equal(h.stats().sockets, 1);
  assert.equal(h.stats().consumers, 0);
  assert.ok(h.stats().closes >= 1);
});
