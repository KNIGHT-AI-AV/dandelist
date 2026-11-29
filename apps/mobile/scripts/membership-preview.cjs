// Local, headless-friendly fixture review. No packages, credentials, providers or production service are used.
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {spawnSync}=require('node:child_process');
const mobile=path.resolve(__dirname,'..'),root=path.resolve(mobile,'../..');
const output=path.join(root,'.mg0180/preview-web'),temp=path.join(root,'.mg0180/tmp');
fs.mkdirSync(temp,{recursive:true});
const result=spawnSync(process.execPath,[path.join(root,'node_modules/expo/bin/cli'),'export','--platform','web','--dev','--no-minify','--output-dir',output],{
  cwd:mobile,stdio:'inherit',env:{...process.env,DANDELIST_LOCAL_JUNCTIONS:'1',EXPO_OFFLINE:'1',EXPO_NO_TELEMETRY:'1',EXPO_NO_DOTENV:'1',CI:'1',NODE_ENV:'development',TEMP:temp,TMP:temp},
});
if(result.status!==0)process.exit(result.status||1);
const types={'.html':'text/html','.js':'text/javascript','.json':'application/json','.woff2':'font/woff2','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml','.css':'text/css'};
http.createServer((req,res)=>{
  let file;
  try{file=path.resolve(output,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));}catch{res.writeHead(400);res.end();return;}
  if(!file.startsWith(output+path.sep)){file=path.join(output,'index.html');}
  if(!fs.existsSync(file)||!fs.statSync(file).isFile())file=path.extname(file)?null:path.join(output,'index.html');
  if(!file){res.writeHead(404);res.end();return;}
  res.writeHead(200,{'Content-Type':types[path.extname(file)]||'application/octet-stream','Cache-Control':'no-store'});
  fs.createReadStream(file).pipe(res);
}).listen(8180,'127.0.0.1',()=>console.log('Preview: http://127.0.0.1:8180/dev/membership-preview'));
