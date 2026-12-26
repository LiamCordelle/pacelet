// Synthetic verification only. No deployment or configuration changes.
// Call only after verifying the all-traffic Access policy on the pilot.
import {pathToFileURL} from 'node:url';
import phone from './phone.cjs';

const host = 'pacelet-auth-pilot.invalid';
const base = 'https://' + host;
const body = JSON.stringify({schema:2,metric:'distance',activity:'running',bins:{'5km':1}});

export async function checkEdge({accessId,accessSecret,reportKey}, request=fetch) {
  if (!accessId || !accessSecret || !/^[0-9a-f]{64}$/.test(reportKey)) {
    throw Error('Missing temporary test credentials');
  }
  const statuses = [];
  async function post(url,headers={},data=null) {
    if (![base+'/v2/challenge', base+'/v2/report'].includes(url)) throw Error('Unexpected pilot destination');
    const res = await request(url,{method:'POST',redirect:'manual',headers,body:data,
      signal:AbortSignal.timeout(10000)});
    statuses.push(res.status);
    return res;
  }
  // Distinguish Access denial from the Worker's empty 403 via a response marker.
  const denied=await post(base+'/v2/challenge');
  if (denied.status!==403 || denied.headers.has('X-Pacelet-Pilot')) {
    throw Error('Expected an Access denial before Worker execution. Stop and check the policy.');
  }

  let last;
  class RequestAdapter {
    headers={};
    open(method,url) {
      if (method!=='POST') throw Error('Unexpected method');
      this.url=url;
    }
    setRequestHeader(k,v) { this.headers[k]=v; }
    async send(data) {
      try {
        if (data) last={url:this.url, headers:this.headers, body:data};
        const response=await post(this.url,this.headers,data);
        if (response.headers.get('X-Pacelet-Pilot')!=='v2') throw Error('Missing pilot response');
        this.status=response.status;
        this.responseText=await response.text();
        this.onload();
      } catch { this.onerror(); }
    }
  }
  const send=phone.createTransport({host,accessId,accessSecret,reportKey,
    cohort:'synthetic-1',XMLHttpRequest:RequestAdapter});
  const code=await new Promise(resolve=>send(body,()=>true,resolve));
  if (code!==204 || !last) throw Error('Signed synthetic delivery failed, status '+code);
  if ((await post(last.url,last.headers,last.body)).status!==409) throw Error('Duplicate was not rejected');
  return statuses;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const {PILOT_ACCESS_ID:accessId,PILOT_ACCESS_SECRET:accessSecret,REPORT_KEY:reportKey}=process.env;
  console.log('Unauthenticated, challenge, report, replay',await checkEdge({accessId,accessSecret,reportKey}));
}
