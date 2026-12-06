import 'dotenv/config';
import { runSeed } from './db/seed.js';

const force = process.argv.includes('--force');
runSeed(force);
console.log(`Seed ejecutado correctamente (force=${force}).`);
