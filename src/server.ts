import 'dotenv/config';
import { createApp } from './app.js';
import { logStructured } from './logger.js';

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '0.0.0.0';

const app = createApp();

if (!process.env.VERCEL) {
  app.listen(port, host, () => {
    logStructured({
      level: 'info',
      event: 'server_started',
      reason: 'listening_for_requests',
      details: {
        host,
        port,
        model: process.env.GEMINI_MODEL ?? 'gemini-2.5-flash',
        apiKeyConfigured: Boolean(process.env.GEMINI_API_KEY),
      },
    });
  });
}

export default app;
