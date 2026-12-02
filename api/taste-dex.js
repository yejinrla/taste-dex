import { createHandler } from '../server.mjs';
import { openPostgres } from '../lib/postgres-store.mjs';

let handler;
export default async function api(req,res) {
  if (!process.env.DATABASE_URL) {
    res.writeHead(503,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});
    res.end(JSON.stringify({error:'Vercel에 DATABASE_URL 설정이 필요해요.'}));
    return;
  }
  try {
    handler ??= createHandler(openPostgres(process.env.DATABASE_URL));
  } catch {
    res.writeHead(503,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});
    res.end(JSON.stringify({error:'Vercel의 DATABASE_URL 연결 주소를 확인해 주세요.'}));
    return;
  }
  const url = new URL(req.url,'http://localhost');
  const route = url.searchParams.get('route') ?? req.query?.route;
  if (typeof route === 'string' && url.pathname === '/api/taste-dex') req.url = '/api/'+route;
  return handler(req,res);
}
