import { readFile } from 'fs';

const content = readFile('F:\True Diet APP DEVELOPMENT\server\src\routes\push.ts', 'utf8');
console.log('x-dietitian-key found:', content.includes('x-dietitian-key'));
console.log('DIETITIAN_API_KEY found:', content.includes('DIETITIAN_API_KEY'));
console.log('staff found:', content.includes('staff'));