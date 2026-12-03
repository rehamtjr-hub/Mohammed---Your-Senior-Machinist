# Mohammed v2

Mohammed is an AI character: a senior aerospace machinist who answers shop-floor questions about machining, materials, heat treatment, tooling, workholding, inspection basics and shop safety.

His picture is AI-generated. He is not a real person. This is a personal learning project and is not connected to any employer.

## What's new in v2

- **Live chat for everyone.** Visitors can type or speak any machining question. The 60 ready answers are still there.
- **Answers first, then asks.** He gives a full answer with his assumptions stated, then asks what would make it more exact.
- **Honest.** When he doesn't know, he says so. He doesn't invent spec numbers or heat-treat values.
- **Safety knowledge** for every machine type (mills, 3- to 5-axis centers, lathes, grinders, saws), based on OSHA, NIOSH, HSE, ISO and ANSI.
- **Heat treatment and material specifications** for 69 alloys (AMS supply and process specs, temper codes, published nominal cycles).
- **Natural voice.** Ask with the microphone and he answers out loud in a short spoken reply (voice by ElevenLabs, 3 spoken replies per visitor per day).

## Files

| File | What it is |
|---|---|
| `index.html` | The public page |
| `config.js` | Settings: the Worker address and topic descriptions |
| `qa.js` | The 60 ready questions and answers |
| `photo.js` | Mohammed's picture |
| `mohammed-prompt.md` | His full prompt. You can paste it as the first message in any Claude chat. |
| `worker.js` | Cloudflare Worker that keeps the API keys secret and limits daily use |
| `wrangler.toml` | Worker settings; Cloudflare deploys the Worker from this repo automatically |

## Important

Every number he gives is a starting point. Check it against your tooling vendor's data, the drawing, the governing specification and your shop's approved process before cutting production parts. Do not share confidential part data or drawings.
