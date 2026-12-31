const fs=require('fs');const assert=require('assert');
const app=JSON.parse(fs.readFileSync('app.json','utf8')).expo;
assert.ok(app.version.split('.').map(Number).join('.')>='0.6.4' || Number(app.version.split('.')[2])>=4);
assert.ok(app.android.versionCode>=64,'versionCode must increase');
assert.ok(fs.existsSync('signing/debug.keystore'),'fixed keystore in repo');
const wf=fs.readFileSync('.github/workflows/build.yml','utf8');
assert.ok(wf.includes('cp signing/debug.keystore android/app/debug.keystore'),'workflow uses fixed keystore');
console.log('v064 ok');
