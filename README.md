# Radiology worklist watch

Built for a reading room lead. It takes a worklist export and shows which open studies are past their target, who is carrying the reads, and where STAT has stopped meaning much.

## What it does
- Reads a CSV export. Needs an accession or study ID and an ordered or received time. Uses modality, priority, exam, read time (blank while unread), radiologist and location when present. Headers can be in your own words.
- The clock is the latest time in the file. Targets (STAT 60 min, urgent 4 h, routine 24 h) are editable assumptions, not a clinical standard.
- Shows turnaround by priority (median, 90th percentile, share within target), each radiologist's share of reads against an even split, the share of each location's studies marked STAT, and night against day.
- An AI agent reads the open studies with tools and orders the first 15. The server checks every id, keeps late studies ahead of on-time ones and STAT ahead of urgent ahead of routine, and assigns radiologists only from names in the file.

## Run it
```
npm test
npm start
```
The page works with no backend (rule-based). For the agent set `GROQ_API_KEY` (or the `LLM_*` variables) on the host as a secret. Optional: `ACCESS_CODE`, `ALLOWED_ORIGIN`, `RUNS_PER_HOUR`.

## Honest limits
- It does no clinical judgement and gives no clinical advice. It orders by waiting time against a target you set.
- Times are read as written, with no time zone conversion.
- It does not connect to a PACS or RIS. It reads an export.
