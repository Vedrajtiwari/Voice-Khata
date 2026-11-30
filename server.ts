import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { GoogleGenAI, Type } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/gala/status', (_req, res) => {
    const ai = getGeminiClient();
    res.json({
      geminiAvailable: Boolean(ai),
      model: 'gemini-4-hydrogen',
    });
  });

  app.get('/api/tts', async (req, res) => {
    const rawQ = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!rawQ) {
      res.status(400).json({ error: 'EMPTY_QUERY' });
      return;
    }

    const q = rawQ.slice(0, 200);
    const ttsUrl = `https://translate.googleapis.com/translate_tts?client=gtx&ie=UTF-8&tl=hi&dt=t&q=${encodeURIComponent(q)}`;

    try {
      const upstream = await fetch(ttsUrl, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Accept: 'audio/mpeg, audio/*;q=0.9, */*;q=0.8',
          Referer: 'https://translate.google.com/',
        },
      });

      const contentType = upstream.headers.get('content-type') || '';
      if (!upstream.ok || !contentType.includes('audio')) {
        res.status(502).json({ error: 'UPSTREAM_TTS_FAILED', status: upstream.status });
        return;
      }

      const arrayBuf = await upstream.arrayBuffer();
      if (arrayBuf.byteLength < 100) {
        res.status(502).json({ error: 'UPSTREAM_TTS_EMPTY' });
        return;
      }

      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(Buffer.from(arrayBuf));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'TTS proxy error';
      res.status(502).json({ error: 'TTS_PROXY_ERROR', message });
    }
  });

  app.post('/api/gala/parse', async (req, res) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_NOT_CONFIGURED',
        message: 'Server-side Gemini API key is not configured; using built-in Hinglish parser.',
      });
      return;
    }

    const { transcript, inventory, customers, language } = req.body as {
      transcript?: string;
      inventory?: Array<{ id: string; name: string; hindi: string; unit: string; rate: number; qty: number; keywords: string[] }>;
      customers?: Array<{ id: string; name: string; balance: number }>;
      language?: string;
    };

    if (!transcript || !transcript.trim()) {
      res.status(400).json({ error: 'EMPTY_TRANSCRIPT', message: 'Transcript is required.' });
      return;
    }

    try {
      const catalogList = (inventory ?? [])
        .map((i) => `${i.id}: ${i.name} (${i.hindi}), ₹${i.rate}/${i.unit}, keywords: ${i.keywords.join(', ')}`)
        .join('\n');
      const customerList = (customers ?? [])
        .map((c) => `${c.name} (existing balance: ₹${c.balance})`)
        .join(', ');

      const prompt = `You are Gala AI for an Indian kirana store ("Voice Khata"). Parse this spoken order in ${language || 'Hinglish / Hindi'} into structured billing JSON.
Rules:
1. Handle mid-sentence self-corrections (e.g., "2 litre tel arre nahi 3 litre tel" -> wrongPhrase: "2 litre tel", correctedPhrase: "3 litre tel", final qty = 3).
2. Match items to the catalog below when possible, or create custom items if spoken with prices like "20 rupaye namkeen aur 30 rupaye doodh" (qty 1, rate 20/30).
3. If the user is only recording a cash/UPI repayment with no new items (e.g., "Harsh ne 20 rupaye jama kiye"), set isJamaEntry: true, items: [], and cashPaid: 20.
4. Extract customerName if mentioned (match known customers or extract a new customer name if spoken like "Mohit 20 rupaye..."). Return null if no customer is named.
5. Extract cashPaid in rupees (if "poora/full/UPI se pay" is mentioned, set fullPayment: true).
6. Detect isUdhaar: true if credit/udhaar/khate mein is implied or payment < subtotal.
7. Provide a short, friendly Hindi/Hinglish confirmation sentence in replyHindi.

Known Customers: ${customerList}
Catalog:
${catalogList}

Spoken Transcript: "${transcript}"`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              customerName: { type: Type.STRING, nullable: true },
              cashPaid: { type: Type.NUMBER },
              fullPayment: { type: Type.BOOLEAN },
              isUdhaar: { type: Type.BOOLEAN },
              isJamaEntry: { type: Type.BOOLEAN },
              wrongPhrase: { type: Type.STRING, nullable: true },
              correctedPhrase: { type: Type.STRING, nullable: true },
              replyHindi: { type: Type.STRING },
              items: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    id: { type: Type.STRING },
                    name: { type: Type.STRING },
                    hindi: { type: Type.STRING },
                    qty: { type: Type.NUMBER },
                    unit: { type: Type.STRING },
                    rate: { type: Type.NUMBER },
                    wasCorrected: { type: Type.BOOLEAN },
                  },
                  required: ['id', 'name', 'qty', 'unit', 'rate'],
                },
              },
            },
            required: ['cashPaid', 'fullPayment', 'isUdhaar', 'replyHindi', 'items'],
          },
        },
      });

      const rawJson = (response.text ?? '{}').trim();
      const parsed = JSON.parse(rawJson);
      res.json(parsed);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to parse with Gemini.';
      res.status(502).json({ error: 'GEMINI_UPSTREAM_ERROR', message });
    }
  });

  app.post('/api/gala/ask', async (req, res) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_NOT_CONFIGURED',
        message: 'Server-side Gemini API key is not configured; using built-in ledger intelligence.',
      });
      return;
    }

    const { question, summary } = req.body as {
      question?: string;
      summary?: unknown;
    };

    if (!question || !question.trim()) {
      res.status(400).json({ error: 'EMPTY_QUESTION', message: 'Question is required.' });
      return;
    }

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `You are Gala AI, a helpful Indian kirana shop accountant assistant. Answer the shopkeeper's question concisely in 1-2 natural Hinglish sentences using exact rupee numbers from this live ledger snapshot:\n${JSON.stringify(summary)}\n\nQuestion: "${question}"`,
      });

      res.json({
        answer: (response.text ?? '').trim(),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to query Gemini.';
      res.status(502).json({ error: 'GEMINI_UPSTREAM_ERROR', message });
    }
  });

  app.post('/api/gala/tts', async (req, res) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_NOT_CONFIGURED',
        message: 'Gemini TTS requires server-side GEMINI_API_KEY; falling back to natural Hindi browser speech.',
      });
      return;
    }

    const { text, voiceName } = req.body as { text?: string; voiceName?: string };
    if (!text || !text.trim()) {
      res.status(400).json({ error: 'EMPTY_TEXT', message: 'Speech text is required.' });
      return;
    }

    try {
      const safeVoice = voiceName === 'Puck' ? 'Puck' : 'Kore';
      const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash-preview-tts',
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: `Speak warmly, clearly, and politely like an Indian kirana shopkeeper in natural conversational Hindi: ${text}`,
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: safeVoice },
            },
          },
        },
      });

      const part = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      if (!part?.data) {
        res.status(502).json({ error: 'EMPTY_AUDIO', message: 'No audio returned from Gemini TTS.' });
        return;
      }

      res.json({
        audioBase64: part.data,
        mimeType: part.mimeType || 'audio/L16;rate=24000',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to synthesize Gemini TTS audio.';
      res.status(502).json({ error: 'GEMINI_TTS_ERROR', message });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Voice Khata server running on http://localhost:${PORT}`);
  });
}

startServer();
