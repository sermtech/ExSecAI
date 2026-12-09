# Watch inbox for client emails

Status: Pending
Agent: email-specialist
Priority: High
Trigger: email
Trigger Account: owner@example.com
Trigger Match: from:(boss@work.com OR jane@client.com) is:unread
Trigger Poll: 2m

## Instructions

A matching email just arrived. Its details are injected above under
"## Trigger Event" (and saved at _input/event.json). The `messages` array holds
every new matching email since the last check.

For each message:
1. Read it and pull out the sender, the topic, and any dates or dollar amounts.
2. USING step 1: search Drive + past emails for related history; summarize it.
3. USING step 2: draft a context-aware reply and save it as draft-reply.md
   (do NOT send).
4. USING step 3: send me a Telegram message with a 2-line summary + the draft.

## Notes

- `Trigger Match` is a raw Gmail query (same syntax as the Gmail search box):
  from:, subject:, is:unread, newer_than:7d, label:..., or (a OR b).
- Each new email is deduped by message id, so the task fires once per arrival.
- Requires the google-all skill to be authorized for the account above.
