import {chromium} from 'playwright-core'
import {spawn} from 'node:child_process'
import {example} from '../public/phone.js'
import fs from 'node:fs'
const old=process.argv.includes('old')
const dir=fs.mkdtempSync(import.meta.dirname+'/batch-')
const draft={...example,messages:Array.from({length:126},(_,i)=>({...example.messages[i<122?i%2:i-122],id:'m'+i}))}
fs.rmSync(dir+'/draft-v2.json',{force:true})
fs.writeFileSync(dir+'/draft.json',JSON.stringify(draft))
const server=spawn(process.execPath,[old?'.qa/server.js':'server.js'],{env:{...process.env,CHAT_PORT:'35267',CHAT_DATA_DIR:dir,CHAT_OUTPUT_DIR:dir},stdio:'inherit'})
let b
try{
 b=await chromium.launch({channel:'chrome'})
 const p=await b.newPage({viewport:{width:1100,height:650}})
 p.on('pageerror',console.error)
 await p.goto('http://127.0.0.1:35267')
 if(!old) await p.click('#resume')
 await p.waitForSelector('.message-row',{timeout:3000})
 await p.waitForTimeout(400)
 const shot=path=>p.screenshot({path:dir+'/'+path+'.jpg'})
 await shot(old?'before':'after')
 if(!old) await (await import('./test.js')).run(p,shot)
}finally{await b?.close();server.kill()}
