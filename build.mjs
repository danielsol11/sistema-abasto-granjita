import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.dirname(fileURLToPath(import.meta.url));
const dist=path.join(root,'dist');
await fs.mkdir(dist,{recursive:true});
for(const file of ['index.html','styles.css','favicon.svg']) await fs.copyFile(path.join(root,file),path.join(dist,file));
for(const folder of ['src','vendor']) await fs.cp(path.join(root,folder),path.join(dist,folder),{recursive:true});
console.log('Build estático listo: '+dist);
