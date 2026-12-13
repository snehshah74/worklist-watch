# Routing rules intake

For the deployment lead setting up worklist routing at a new radiology practice. The practice sends a roster and its coverage notes. The agent reads the notes; code turns them into:

- **Draft routing rules:** who can read each modality at each site, by hour and day type (CSV download).
- **A sign-off sheet:** the same rules in plain English for the practice to confirm.
- **A coverage gap report:** hours where the notes ask for a reader and nobody is credentialed and on shift, plus single-reader stretches.
- **Questions for the practice:** ambiguous notes, every gap, and any note line that did not become a rule.

## How the agent works
It has four tools: `get_roster`, `get_notes`, `check_draft` and `submit_draft`. It turns each note line into needs, reader limits and priorities, runs `check_draft` (code computes the gaps and rejects anything not on the roster), fixes its draft, then submits. The server rebuilds everything from the submission, so an invented site, person or note line never reaches the output.

## Try it
`demo/roster.csv` and `demo/coverage-notes.txt` are a made-up practice: 3 sites, 12 radiologists, no patient data. The page loads them by default.

```
npm test
npm start          # http://localhost:3000
```

With no model key the page still works: the sample shows a stored reading of its notes, and any other roster gets roster-only rules.

## Deploy on Cloudflare
```
npm run build
npx wrangler secret put GEMINI_API_KEY     # or GROQ_API_KEY; both have free tiers
npx wrangler secret put ACCESS_CODE        # optional, gates agent runs
npx wrangler deploy
```
Optional: `LLM_PROVIDER` and `LLM_MODEL` to pick a model, `ALLOWED_ORIGIN`, `RUNS_PER_HOUR`.

## Limits
- Hours are whole hours and the day types are weekday and weekend.
- It drafts rules for review. It does not configure a worklist or give clinical advice.
