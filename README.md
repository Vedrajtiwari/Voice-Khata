# Voice Khata (Gala AI)

Voice-first Kirana Billing, Live Pakki Parchi, Udhaar Bahi-Khata, and Godown Stock Assistant built with React, TypeScript, Tailwind CSS, and Express. Works out of the box with zero login wall and built-in offline Hinglish voice parsing, plus optional server-side Gemini AI enhancement.

## Key Features
- **Bolkar Likhein (Tab 1)**: Single-tap or walkie-talkie press-and-hold Hinglish/Hindi voice billing with mid-sentence self-correction detection (`"2L tel arre nahi 3L tel"`), instant Pakki Parchi math, dynamic UPI QR codes, PDF/Print, WhatsApp bill sharing, and Hindi audio read-back (`Grahak Ko Sunayein`).
- **Aaj Ka Hisaab (Tab 2)**: Live daily sales vs. market udhaar breakdown, hourly trend chart, spoken business Q&A (`Gala AI Se Poochein`), and Trade Audit Trail inspection.
- **Udhaar & Stock (Tab 3)**: Persistent customer Bahi-Khata saved in `localStorage`, Voice Jama repayment logging, WhatsApp udhaar reminders, and auto-deducted Godown inventory with voice restocking.
- **3 High-Legibility Themes**: Daylight Crisp Light, District Obsidian Dark, and High-Contrast Sunlight.

## Run Locally

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

### Optional Cloud AI Enhancement
Copy `.env.example` to `.env` and add `GEMINI_API_KEY` if you want server-side Gemini parsing alongside the built-in offline Hinglish engine:

```bash
cp .env.example .env
```

## Run with Docker

```bash
docker compose up --build
```

Then open [http://localhost:3000](http://localhost:3000).
