import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getConfiguredSpeechModel, getSpeechModelCatalog, SpeechModelDownloadService } from '@api/services/speech-model-download.service';

test('provider cloud identifies model without downloading or making any external request', async () => {
  const previous = {...process.env};
  const fetchBefore = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('unexpected network'); };
  try {
    process.env.SPEECH_PROVIDER='openai';delete process.env.SPEECH_MODEL;delete process.env.SPEECH_MODEL_REVISION;
    assert.equal(getConfiguredSpeechModel()?.id,'whisper-1');
    assert.equal(getConfiguredSpeechModel()?.revision,'cloud:openai:whisper-1');
    process.env.SPEECH_PROVIDER='google';
    assert.equal(getConfiguredSpeechModel()?.id,'latest_long');
    assert.equal(getSpeechModelCatalog().length,1);
    const service=new SpeechModelDownloadService();
    assert.equal((await service.status()).available,false);
    await assert.rejects(service.start('legacy-model'),/descontinuado/);
    process.env.SPEECH_PROVIDER='local';
    assert.equal(getConfiguredSpeechModel(),null);
  } finally {
    globalThis.fetch=fetchBefore;
    for (const key of ['SPEECH_PROVIDER','SPEECH_MODEL','SPEECH_MODEL_REVISION']) {
      if (previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];
    }
  }
});
