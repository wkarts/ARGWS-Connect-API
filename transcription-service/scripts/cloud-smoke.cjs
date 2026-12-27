'use strict';
const assert=require('node:assert/strict');
const {generateKeyPairSync}=require('node:crypto');
const {createCloudPipeline}=require('../src/cloud-provider');
(async()=>{
 const results=[];
 for(const provider of ['openai','google']){
  let calls=0;
  const key=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs8'});
  const env={SPEECH_OPENAI_API_KEY:'fixture-only',SPEECH_GOOGLE_SERVICE_ACCOUNT_JSON:JSON.stringify({type:'service_account',client_email:'fixture@example.invalid',private_key:key})};
  const p=createCloudPipeline({provider,local:{model:provider==='openai'?'whisper-1':'latest_long'}},{env,fetchImpl:async(url,init)=>{
   calls++;
   if(provider==='openai'){assert.equal(url,'https://api.openai.com/v1/audio/transcriptions');assert.equal(init.body.get('model'),'whisper-1');return Response.json({text:'fixture'});}
   if(url==='https://oauth2.googleapis.com/token')return Response.json({access_token:'fixture-only',expires_in:3600});
   assert.equal(url,'https://speech.googleapis.com/v1/speech:recognize');assert.equal(JSON.parse(init.body).config.model,'latest_long');
   return Response.json({results:[{alternatives:[{transcript:'fixture'}]}]});
  }});
  await p.warmup();assert.equal(calls,0);
  assert.equal((await p(new Float32Array(160))).text,'fixture');
  assert.equal(calls,provider==='openai'?1:2);
  results.push({provider,calls,passed:true});
 }
 console.log(JSON.stringify({event:'cloud_transport_smoke',mocked:true,passed:true,architecture:process.arch,results}));
})().catch(error=>{console.error(error.message);process.exitCode=1;});
