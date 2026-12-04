'use strict';
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const page=fs.readFileSync(path.join(__dirname,'public','index.html'));
const port=Number(process.env.PORT||3000);
http.createServer((req,res)=>{
const url=new URL(req.url,'http://localhost');
res.setHeader('X-Content-Type-Options','nosniff');
res.setHeader('Referrer-Policy','no-referrer');
res.setHeader('X-Frame-Options','DENY');
res.setHeader('Cache-Control','no-store');
res.setHeader('X-Robots-Tag','noindex, nofollow');
if(!['GET','HEAD'].includes(req.method)){res.writeHead(405);return res.end();}
if(url.pathname==='/health'){res.writeHead(200,{'Content-Type':'application/json'});return res.end(req.method==='HEAD'?undefined:'{"status":"ok","mode":"demo"}');}
if(url.pathname!=='/'&&url.pathname!=='/index.html'){res.writeHead(404);return res.end('Not found');}
res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(req.method==='HEAD'?undefined:page);
}).listen(port,'0.0.0.0',()=>console.log('Millers ONE demo listening on '+port));
