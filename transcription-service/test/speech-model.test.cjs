'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { loadConfig } = require('../src/config');
const { createProvider, detectSpeechRegions, chunkRegions, mergeOverlappingText } = require('../src/provider');

test('serviço único mantém filas separadas e ignora a antiga seleção de worker', () => {
  const names = ['SPEECH_WORKER_MODE', 'SPEECH_DICTATION_QUEUE', 'TRANSCRIPTION_QUEUE'];
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  try {
    process.env.SPEECH_WORKER_MODE = 'dictation';
    process.env.SPEECH_DICTATION_QUEUE = 'speech.dictation';
    process.env.TRANSCRIPTION_QUEUE = 'legacy.long-audio';
    assert.equal(loadConfig().mode, 'pool');
    assert.deepEqual(loadConfig().modes, ['dictation', 'transcription']);
    assert.equal(loadConfig().queues.dictation, 'speech.dictation.v2');
    assert.equal(loadConfig().queues.transcription, 'legacy.long-audio.v2');
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
});

test('VAD descarta silêncio e o chunker aplica sobreposição configurada', () => {
  const samples = new Float32Array(16_000 * 2);
  samples.fill(0.1, 16_000 / 2, 16_000);
  const regions = detectSpeechRegions(samples, -45);
  assert.equal(regions.length, 1);
  assert.ok(regions[0].start > 0);
  assert.ok(regions[0].end < samples.length);
  const chunks = chunkRegions([{ start: 0, end: 16_000 * 70 }], 30, 5);
  assert.deepEqual(chunks.map(({ start, end }) => [start / 16_000, end / 16_000]), [[0, 30], [25, 55], [50, 70]]);
  assert.equal(mergeOverlappingText('preciso verificar o pedido', 'o pedido do cliente'), 'preciso verificar o pedido do cliente');
});

test('VAD não descarta gravação não vazia com fala abaixo do limiar de energia', async () => {
  const quietSamples = new Float32Array(16_000).fill(0.001);
  const calls = [];
  const provider = createProvider({
    provider: 'openai',
    vadThresholdDb: -45,
    chunkSeconds: 30,
    strideSeconds: 5,
    local: { model: 'Xenova/whisper-small' },
  }, {
    decodeAudio: async () => ({ samples: quietSamples, durationMs: 1000 }),
    createPipeline: async () => async (samples) => {
      calls.push(samples);
      return { text: 'fala em volume baixo' };
    },
  });

  const result = await provider.transcribe('quiet-audio.webm', { mode: 'dictation' });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].length, quietSamples.length);
  assert.equal(result.text, 'fala em volume baixo');
});

test('cloud identity rejects offline engine without model downloads', async () => {
  const {modelIdentity}=require('../src/provider');
  await assert.rejects(modelIdentity({provider:'local',local:{model:'old'}}),e=>e.code==='ENGINE_UNSUPPORTED');
  const result=await modelIdentity({provider:'openai',local:{model:'whisper-1'}});
  assert.equal(result.modelRevision,'cloud:openai:whisper-1');
});
