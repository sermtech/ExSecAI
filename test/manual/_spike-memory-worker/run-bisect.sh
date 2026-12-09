for v in host-close-first; do
  node -e "
const r=require('child_process').spawnSync('node',['--import','tsx/esm','$(dirname $0)/05b-terminate-bisect.mjs','$v'],{encoding:'utf8'});
const hex=r.status==null?'null':'0x'+(r.status>>>0).toString(16);
console.log('== $v -> exit',r.status,hex,'signal',r.signal);
console.log((r.stdout+r.stderr).split('\n').filter(l=>!/^\[Memory|dtype|Loading|ready/.test(l)).join('\n').trim());"
done
