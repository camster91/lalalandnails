// Run against Wrangler --local with an empty disposable D1 and local email capture.
import assert from 'node:assert/strict';
import {readdir,readFile,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright';

const origin = 'http://localhost:8789';
const inbox = process.env.LOCAL_EMAIL_TEXT_DIR;
if (!inbox) throw Error('Set LOCAL_EMAIL_TEXT_DIR to the local emulator email-text directory.');
const email = `pilot-${Date.now()}@example.test`;
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {});
async function signInMessage(started, challenge) {
  for(let retry=0;retry<40;retry++){
    for(const filename of await readdir(inbox)){
      const path=join(inbox,filename);
      if(!filename.endsWith('.txt') || (await stat(path)).mtimeMs < started-1000)continue;
      const text=await readFile(path,'utf8');
      if(text.includes('id='+challenge))return text;
    }
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw Error('The local email for this challenge did not arrive.');
}
try {
  for(const [width,mode] of [[390,'code'],[1440,'link']]){
    const context=await browser.newContext({viewport:{width,height:900}});
    const page=await context.newPage();
    await page.goto(origin+'/client');
    await page.getByLabel('Email address').fill(email);
    const started=Date.now();
    await page.getByText('Email my sign-in code').click();
    await page.getByText('Check your email',{exact:false}).waitFor();
    const id=await page.locator('[name=id]').inputValue();
    const message=await signInMessage(started,id);
    if(mode==='code'){
      await page.getByLabel('Sign-in code',{exact:true}).fill(message.match(/code is (\d{6})/)[1]);
      await page.getByLabel('Keep me signed in',{exact:false}).check();
    }else{
      // Mail clients can open a fragment link in a tab already displaying /client.
      await page.goto(message.match(/http:\/\/localhost:8789\/client#[^\s]+/)[0]);
    }
    await page.getByText('Confirm sign-in',{exact:true}).click();
    if(mode==='code'){
      await page.getByLabel('Full name').fill('Fictional Pilot');
      await page.getByRole('checkbox').check();
      await page.getByText('Sign and continue').click();
    }
    await page.getByText('Your signed waiver').waitFor();
    assert.equal(await page.getByText('Sign and continue').count(),0);
    await context.close();
  }
} finally {await browser.close();}
