const test=require('node:test');
const assert=require('node:assert/strict');
const {createCloudPipeline,wav}=require('../src/cloud-provider');
const {generateKeyPairSync}=require('node:crypto');
test('OpenAI bounded multipart and no warmup request',async()=>{
 const calls=[];const pipeline=createCloudPipeline({provider:'openai',local:{model:'whisper-1'}},{env:{SPEECH_OPENAI_API_KEY:'mock-only'},fetchImpl:async(url,init)=>{calls.push({url,init});return Response.json({text:'teste',segments:[{start:0,end:1,text:'teste'}]})}});
 await pipeline.warmup();assert.equal(calls.length,0);
 const result=await pipeline(new Float32Array(16000),{language:'pt-BR',return_timestamps:true});
 assert.equal(result.text,'teste');assert.deepEqual(result.chunks[0].timestamp,[0,1]);assert.equal(calls[0].url,'https://api.openai.com/v1/audio/transcriptions');
 assert.equal(calls[0].init.body.get('language'),'pt');assert.equal(calls[0].init.body.get('file').size,32044);
 assert.equal(wav(new Float32Array(160)).toString('ascii',8,12),'WAVE');
});
test('Google scoped OAuth and Speech REST; cache; startup is free',async()=>{
 const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
 const calls=[];const env={SPEECH_GOOGLE_SERVICE_ACCOUNT_JSON:JSON.stringify({type:'service_account',client_email:'test@example.invalid',private_key:privateKey.export({format:'pem',type:'pkcs8'})})};
 const p=createCloudPipeline({provider:'google',local:{model:'latest_long'}},{env,fetchImpl:async(url,init)=>{calls.push({url,init});return Response.json(url.includes('oauth2')?{access_token:'test-only',expires_in:3600}:{results:[{alternatives:[{transcript:'ok',words:[{startTime:'0s',endTime:'1s'}]}]}]})}});
 await p.warmup();assert.equal(calls.length,0);assert.equal((await p(new Float32Array(1000),{language:'pt',return_timestamps:true})).text,'ok');
 assert.equal(calls[0].url,'https://oauth2.googleapis.com/token');
 const body=JSON.parse(calls[1].init.body);assert.equal(body.config.languageCode,'pt-BR');assert.equal(body.config.sampleRateHertz,16000);
 await p(new Float32Array(1000));assert.equal(calls.filter(x=>x.url.includes('oauth2')).length,1);
});
test('provider response not echoed; status and retry preserved', async()=>{
 const p=createCloudPipeline({provider:'openai',local:{model:'whisper-1'}},{env:{SPEECH_OPENAI_API_KEY:'mock-only'},fetchImpl:async()=>Response.json({error:'secret text'},{status:429})});
 await assert.rejects(p(new Float32Array(100)),e=>e.retryable&&e.code==='CLOUD_HTTP_429'&&!e.message.includes('secret'));
});
