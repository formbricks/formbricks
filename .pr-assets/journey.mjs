import { createRequire } from "node:module"; import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const { chromium } = createRequire(process.cwd()+"/package.json")("playwright");
// ENG-7995: runs one app survey under a strict host CSP against two builds of the renderer and compares them.
// From the repo root: node journey.mjs <main surveys.umd.cjs> <branch surveys.umd.cjs> <output dir>
const [MAIN,BRANCH,S]=process.argv.slice(2), PUB=process.cwd()+"/apps/web/public";
fs.mkdirSync(S+"/shots",{recursive:true});
const BUNDLES={main:MAIN,branch:BRANCH};
const t=(s)=>({default:s});
const field=(k,source,dataType,defaultValue=null)=>({field:{id:"f"+k,key:null,name:k,description:null,source,dataType,defaultValue,locked:false},link:{storageKey:k}});
const rule=(type,params)=>({validation:{logic:"and",rules:[{id:"r1",type,params}]}});
const survey={id:"clsurvey00000000000000001",name:"Zod-free renderer",type:"app",status:"inProgress",questions:[],
 welcomeCard:{enabled:false,timeToFinish:false,showResponseCount:false},variables:[],
 embeddedFields:[field("signup","ingested","date"),field("broken","ingested","date"),field("score","computed","number",0)],
 hiddenFields:{enabled:true,fieldIds:["signup","broken"]},
 blocks:[
  {id:"b1",name:"1",elements:[{id:"when",type:"date",headline:t("When did you visit us?"),subheader:t("Not in the future"),required:true,format:"d-M-y",...rule("isEarlierThan",{relative:{amount:0,unit:"calendarDays",direction:"before"}})}],logic:[]},
  {id:"b2",name:"2",elements:[{id:"mail",type:"openText",inputType:"text",headline:t("Where can we reach you?"),required:true,charLimit:{enabled:false},placeholder:t("you@example.com"),...rule("email",{})}],logic:[]},
  {id:"b3",name:"3",elements:[{id:"shot",type:"fileUpload",headline:t("Upload your receipt"),required:true,allowMultipleFiles:false,allowedFileExtensions:["png"]}],
   logic:[{id:"l1",conditions:{id:"g1",connector:"and",conditions:[{id:"c1",leftOperand:{type:"hiddenField",value:"signup"},operator:"isAfter",rightOperand:{type:"static",value:"2024-02-28"}}]},
    actions:[{id:"a1",objective:"calculate",variableId:"score",operator:"assign",value:{type:"expression",value:{type:"call",fn:"round",args:[{type:"call",fn:"multiply",args:[{type:"static",value:3.3},{type:"static",value:2}]},{type:"static",value:0}]}}},{id:"a2",objective:"jumpToBlock",target:"b5"}]}]},
  {id:"b4",name:"4",elements:[{id:"skipped",type:"openText",inputType:"text",headline:t("LOGIC DID NOT SKIP THIS"),required:false,charLimit:{enabled:false}}],logic:[]},
  {id:"b5",name:"5",elements:[{id:"rank",type:"ranking",headline:t("Rank up to two"),required:true,choices:["Price","Speed","Support"].map((l,i)=>({id:"ch"+i,label:t(l)})),...rule("maxRanked",{max:2})}],logic:[]}],
 endings:[{id:"clending0000000000000001",type:"endScreen",headline:t("Thank you!"),subheader:t("All done.")}],
 overlayAppearance:{color:"#7c3aed",opacity:35},styling:{overwriteThemeStyling:false},recontactDays:null,displayLimit:null,displayPercentage:null,languages:[],segment:null,workspaceOverwrites:null,triggers:[],displayOption:"displayOnce",showLanguageSwitch:false,isBackButtonHidden:false,isAutoProgressingEnabled:false,recaptcha:{enabled:false}};
async function run(which){
 const calls=[];
 const srv=http.createServer(async(q,r)=>{const u=new URL(q.url,"http://x");const o="http://"+q.headers.host;
  if(u.pathname==="/"){r.writeHead(200,{"content-type":"text/html","content-security-policy":`default-src 'none'; script-src 'nonce-n1' ${o}; style-src 'nonce-n1'; connect-src ${o}; img-src ${o} data:; font-src ${o}`});
   return r.end(`<!doctype html><html lang=en><head><title>Host</title><style nonce=n1>body{font:16px sans-serif;margin:40px;color:#334155}.c{height:90px;background:#e2e8f0;border-radius:8px;margin:16px 0}</style><script nonce=n1>window.v=[];document.addEventListener("securitypolicyviolation",e=>v.push(e.violatedDirective+" "+e.blockedURI))</script></head><body><h1>Customer page</h1><div class=c></div><div class=c></div><div class=c></div><script nonce=n1 src="/js/surveys.umd.cjs"></script></body></html>`)}
  if(u.pathname.startsWith("/api")||u.pathname==="/upload"){const b=[];for await(const c of q)b.push(c);const raw=Buffer.concat(b);
   calls.push({m:q.method,p:u.pathname,b:u.pathname==="/upload"?`<${raw.includes("PNG")?"png":"?"} multipart>`:raw.length?JSON.parse(raw):null});
   r.writeHead(200,{"content-type":"application/json"});
   return r.end(JSON.stringify({data:u.pathname.endsWith("/storage")?{signedUrl:o+"/upload",fileUrl:"/storage/ws/private/receipt.png",presignedFields:{k:"v"},signingData:null,updatedFileName:"receipt.png"}:{id:"clid0000000000000000001",quotaFull:false}}))}
  const f=u.pathname==="/js/surveys.umd.cjs"?BUNDLES[which]:path.join(PUB,u.pathname);
  if(!fs.existsSync(f)||!fs.statSync(f).isFile())return r.writeHead(404).end();
  r.writeHead(200,{"content-type":/js$/.test(f)?"text/javascript":"application/octet-stream"});fs.createReadStream(f).pipe(r)});
 await new Promise(r=>srv.listen(0,r));const origin="http://localhost:"+srv.address().port;
 const br=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});const page=await br.newPage({viewport:{width:1280,height:820},deviceScaleFactor:2});
 await page.clock.setFixedTime(new Date("2026-12-23T12:00:00Z"));
 page.setDefaultTimeout(8000);const errs=[];page.on("pageerror",e=>errs.push(String(e)));page.on("console",m=>m.type()==="error"&&errs.push(m.text()));
 await page.goto(origin);
 const shot=async n=>{await page.waitForTimeout(700);await page.screenshot({path:`${S}/shots/${n}-${which}.png`})};
 try{
 const bg=await page.evaluate(async([survey,appUrl])=>{formbricksSurveys.setNonce("n1");formbricksSurveys.renderSurvey({survey,styling:{},isBrandingEnabled:false,languageCode:"default",appUrl,workspaceId:"ws",mode:"modal",placement:"center",clickOutside:false,overlay:"dark",hiddenFieldsRecord:{signup:"2024-02-29",broken:"2023-02-29",country:"de",latitude:"52.52",longitude:"13.4"},onDisplay:async()=>{},onResponse(){},onClose(){},onFinished(){}});
   await new Promise(r=>setTimeout(r,1200));return [...document.querySelectorAll("#fbjs *")].map(e=>getComputedStyle(e).backgroundColor).filter(c=>c.includes("0.35"))},[survey,origin]);
 const next=()=>page.locator('[data-fb-part="button-primary"]:visible').last().click();
 const has=(x)=>page.getByText(x).last().waitFor();
 await has("When did you visit us?");await next();await page.waitForTimeout(300);await shot("1-date-required");
 const future=await page.locator('button[data-day], td button').evaluateAll(b=>b.map(e=>[e.getAttribute("aria-label")||e.textContent,e.disabled||e.getAttribute("aria-disabled")]));
 await page.locator('button:visible',{hasText:/^15$/}).first().click();await next();
 await has("Where can we reach you?");await page.locator('textarea:visible').last().fill("nope");await next();await page.waitForTimeout(300);await shot("2-email-invalid");
 await page.locator('textarea:visible').last().fill("ada@example.com");await next();
 await has("Upload your receipt");
 const inp=page.locator('input[type=file]').last();
 await inp.setInputFiles({name:"bad.exe",mimeType:"application/octet-stream",buffer:Buffer.from("MZ")});await shot("3-upload-refused");
 const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==","base64");
 await page.locator('input[type=file]').last().setInputFiles({name:"receipt.png",mimeType:"image/png",buffer:png});await has("receipt.png");await shot("4-upload-accepted");await next();
 await has("Rank up to two");const skipped=await page.getByText("LOGIC DID NOT SKIP").count();
 for(const l of ["Speed","Price","Support"]) await page.getByText(l,{exact:true}).last().click({timeout:1500}).catch(()=>{});
 await shot("5-logic-ranking");await next();await has("Thank you!");await page.waitForTimeout(1000);await shot("6-ending");
 const violations=await page.evaluate(()=>v);
 return {bg,future,skipped,violations,errs,calls};
 }catch(e){await page.screenshot({path:`${S}/shots/fail-${which}.png`});console.log(which,"FAILED",e.message.slice(0,600),errs.slice(0,5));process.exitCode=1;return {errs,calls}}
 finally{await br.close();srv.close()}
}
const norm=(x)=>JSON.stringify(x,(k,v)=>k==="ttc"?"<ttc>":typeof v==="string"?v.replace(/localhost:\d+/g,"host"):v,1);
const [a,b]=await Promise.all([run("main"),run("branch")]);
fs.writeFileSync(S+"/main.json",norm(a));fs.writeFileSync(S+"/branch.json",norm(b));
console.log("identical:",norm(a)===norm(b));console.log(norm({...b,future:b.future?.filter(x=>/2[2-6]/.test(x[0]))}).replace(/\n\s*/g," ").slice(0,5000));
