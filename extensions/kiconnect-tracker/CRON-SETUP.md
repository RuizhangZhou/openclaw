# KiConnect Tracker Cron Setup

This document describes how to set up the scheduled tasks for the KiConnect GitLab Tracker.

## Prerequisites

1. Configure environment variables (copy `.env.example` to `.env` in your openclaw config directory)
2. Verify the plugin is loaded: `openclaw tools` should show `kiconnect-*` tools

## Cron Jobs

### 1. Daily Report (Weekdays at 7:00 AM Berlin time)

Generates a comprehensive daily report including:
- Issue status and forgotten issues
- MR status and those needing attention
- Pipeline health and recent failures
- AI-powered recommendations (if configured)

```bash
openclaw cron add \
  --name "kiconnect-daily-report" \
  --schedule '{"kind":"cron","expr":"0 7 * * 1-5","tz":"Europe/Berlin"}' \
  --session-target isolated \
  --payload '{"kind":"agentTurn","message":"Generate KiConnect daily report using kiconnect-daily-report tool. Save the report and summarize key findings."}'
```

### 2. Off-Hours Analysis (Every 2 hours during off-hours)

Deep analysis during non-work hours (20:00, 22:00, 00:00, 02:00, 04:00, 06:00):

```bash
openclaw cron add \
  --name "kiconnect-off-hours-analysis" \
  --schedule '{"kind":"cron","expr":"0 20,22,0,2,4,6 * * *","tz":"Europe/Berlin"}' \
  --session-target isolated \
  --payload '{"kind":"agentTurn","message":"Perform deep analysis of kiconnect project. Check for forgotten issues using kiconnect-issues with forgotten=true. Check pipeline health using kiconnect-pipelines. Check MRs needing attention using kiconnect-mrs with needsAttention=true. Report any critical findings."}'
```

### 3. Weekend Deep Analysis (Saturday at 9:00 AM)

Comprehensive weekly review:

```bash
openclaw cron add \
  --name "kiconnect-weekend-deep-analysis" \
  --schedule '{"kind":"cron","expr":"0 9 * * 6","tz":"Europe/Berlin"}' \
  --session-target isolated \
  --payload '{"kind":"agentTurn","message":"Perform comprehensive weekly analysis of kiconnect project: 1) Generate full daily report with AI analysis 2) List all forgotten issues and suggest actions 3) Review all stale MRs 4) Analyze pipeline trends 5) Generate prioritized action list for next week"}'
```

## Managing Cron Jobs

### List all jobs
```bash
openclaw cron list
```

### Run a job manually
```bash
openclaw cron run kiconnect-daily-report
```

### View run history
```bash
openclaw cron runs --id kiconnect-daily-report
```

### Remove a job
```bash
openclaw cron remove kiconnect-daily-report
```

### Edit a job
```bash
openclaw cron edit kiconnect-daily-report
```

## Report Location

Reports are saved to:
```
~/.openclaw/workspace/kiconnect-tracker/reports/YYYY-MM-DD.md
```

## Verification

1. Test the connection:
   ```bash
   openclaw invoke kiconnect-test
   ```

2. Test issue fetching:
   ```bash
   openclaw invoke kiconnect-issues
   ```

3. Generate a test report:
   ```bash
   openclaw invoke kiconnect-daily-report
   ```

4. Check the generated report:
   ```bash
   ls ~/.openclaw/workspace/kiconnect-tracker/reports/
   ```

## Troubleshooting

### "GitLab configuration incomplete" error
- Ensure all required environment variables are set
- Check that the access token has `read_api` scope

### "KiConnect API error"
- Verify KICONNECT_API_URL and KICONNECT_API_KEY
- The AI features are optional; core tracking works without them

### Reports not generating
- Check cron job status: `openclaw cron list`
- Verify timezone is correct
- Check run history for errors: `openclaw cron runs --id <job-name>`

## Security Notes

1. **Never commit `.env` files** - They contain sensitive tokens
2. **GitLab token is read-only** - Uses `read_api` scope only
3. **Local storage only** - Reports stored in `~/.openclaw/`, not uploaded anywhere
4. **No code modification** - All operations are read-only
