// LEGADO: entrada da função serverless da Vercel (hospedagem anterior). Em produção (Cloud Run) a entrada é server.ts.
import { createApp } from '../backend/app.js';
import { buildDeps } from '../backend/bootstrap.js';

export default createApp(buildDeps());
